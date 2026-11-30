import type { FastifyBaseLogger } from "fastify";
import type { AuthUser } from "../../auth/session.js";
import { Prisma } from "../../generated/prisma/client.js";
import { HttpError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { boardContent, claimDirty, markDirty } from "./whiteboard.store.js";

/**
 * Versiones automáticas del pizarrón (tabla `versiones_tablero`) para reconstruir lo que pasó en la sesión.
 *
 * Por qué una tabla propia y no `tableros_guardados` con una bandera:
 *   - `tableros_guardados` es la lista que ve el usuario (GET /api/classes/:id/boards); llenarla con
 *     autoguardados cada 30 s la volvería inútil y obligaría a filtrar en todos sus lectores.
 *   - La retención (últimas N por sesión) borra filas sin riesgo de tocar un guardado manual.
 *   - Es una tabla de alto volumen: BIGINT autoincremental y consecutivo por sesión (como `eventos_sesion`).
 *
 * Cuándo se escribe (solo si hubo cambios: marca `whiteboard:<sesión>:dirty`, tomada con GETDEL):
 *   - periodic: cada WHITEBOARD_AUTOSAVE_MS (30 s por defecto; 0 = desactivado) mientras la sesión está en vivo.
 *   - leave:    cuando sale el último participante conectado a esta instancia.
 *   - end:      cuando el barrido detecta que la sesión terminó (`finalizada_en`), y se deja de vigilar.
 *   - shutdown: al detener el servidor.
 */
export const AUTOSAVE_MS = Number(process.env.WHITEBOARD_AUTOSAVE_MS ?? 30_000);
export const VERSIONS_RETAINED = Number(process.env.WHITEBOARD_VERSIONS_RETAINED ?? 100);

export type VersionReason = "periodic" | "leave" | "end" | "shutdown";

/** Escribe una versión si hubo cambios (o si `force`). Devuelve la secuencia escrita o `null`. */
export async function snapshotIfDirty(sessionId: string, reason: VersionReason, force = false): Promise<number | null> {
  if (!(await claimDirty(sessionId)) && !force) return null;
  try {
  const content = await boardContent(sessionId);
  const strokeCount = content.pages.reduce((sum, p) => sum + p.strokes.length, 0);

  for (let attempt = 0; attempt < 3; attempt++) {
    const last = await prisma.boardVersion.aggregate({ where: { sessionId }, _max: { sequence: true } });
    const sequence = (last._max.sequence ?? 0) + 1;
    try {
      await prisma.boardVersion.create({
        data: { sessionId, sequence, reason, pageCount: content.pages.length, strokeCount, content: content as unknown as Prisma.InputJsonValue },
      });
      // Retención: conserva solo las últimas N versiones de la sesión.
      if (sequence > VERSIONS_RETAINED) {
        await prisma.boardVersion.deleteMany({ where: { sessionId, sequence: { lte: sequence - VERSIONS_RETAINED } } });
      }
      return sequence;
    } catch (error) {
      // Otra instancia escribió la misma secuencia: se reintenta con la siguiente.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") continue;
      throw error;
    }
  }
  await markDirty(sessionId);
  return null;
  } catch (error) {
    await markDirty(sessionId);
    throw error;
  }
}

// ── Autoguardado ─────────────────────────────────────────────────────────────

/** Sesiones vigiladas por esta instancia (se agregan al entrar alguien o al haber cambios). */
const tracked = new Set<string>();
/** Conexiones abiertas por sesión en esta instancia (para detectar "salió el último"). */
const connections = new Map<string, number>();
let timer: NodeJS.Timeout | null = null;

export function trackSession(sessionId: string) {
  tracked.add(sessionId);
}

export function connectionOpened(sessionId: string) {
  tracked.add(sessionId);
  connections.set(sessionId, (connections.get(sessionId) ?? 0) + 1);
}

/** Devuelve `true` si era la última conexión de la sesión en esta instancia. */
export function connectionClosed(sessionId: string): boolean {
  const left = (connections.get(sessionId) ?? 1) - 1;
  if (left > 0) {
    connections.set(sessionId, left);
    return false;
  }
  connections.delete(sessionId);
  return true;
}

async function tick(log: FastifyBaseLogger) {
  if (tracked.size === 0) return;
  const ids = [...tracked];
  const ended = new Set(
    (await prisma.classSession.findMany({ where: { id: { in: ids }, endedAt: { not: null } }, select: { id: true } })).map((s) => s.id),
  );
  for (const sessionId of ids) {
    try {
      if (ended.has(sessionId)) {
        await snapshotIfDirty(sessionId, "end");
        tracked.delete(sessionId);
      } else {
        await snapshotIfDirty(sessionId, "periodic");
        // Sin nadie conectado aquí y sin cambios pendientes: se deja de vigilar.
        if (!connections.has(sessionId)) tracked.delete(sessionId);
      }
    } catch (error) {
      log.warn({ err: error, sessionId }, "No se pudo guardar la versión del pizarrón");
    }
  }
}

export function startAutosave(log: FastifyBaseLogger) {
  if (timer || !(AUTOSAVE_MS > 0)) return;
  let running = false;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    void tick(log)
      .catch((error) => log.warn({ err: error }, "Autoguardado del pizarrón falló"))
      .finally(() => (running = false));
  }, AUTOSAVE_MS);
  timer.unref();
}

export async function stopAutosave(log: FastifyBaseLogger) {
  if (timer) clearInterval(timer);
  timer = null;
  for (const sessionId of tracked) {
    await snapshotIfDirty(sessionId, "shutdown").catch((error) => log.warn({ err: error, sessionId }, "Versión final no guardada"));
  }
  tracked.clear();
  connections.clear();
}

// ── Consulta (historial) ─────────────────────────────────────────────────────

/**
 * Sesión del aula cuyo historial se consulta: `sessionId` si pertenece al aula, o la más reciente
 * (en vivo o terminada). Solo admin, el profesor del grupo o quien inició la sesión.
 */
export async function resolveHistorySession(classroomId: string, user: AuthUser, sessionId?: string) {
  const classroom = await prisma.classroom.findUnique({
    where: { id: classroomId },
    select: { id: true, group: { select: { teacherId: true } } },
  }).catch(() => null);
  if (!classroom) throw new HttpError(404, "not_found", "El aula no existe.");

  const session = await prisma.classSession.findFirst({
    where: { classroomId, ...(sessionId ? { id: sessionId } : {}) },
    orderBy: { startedAt: "desc" },
    select: { id: true, startedAt: true, endedAt: true, startedById: true, scheduledClass: { select: { title: true } } },
  });
  if (!session) throw new HttpError(404, "not_found", "El aula no tiene sesiones.");

  const allowed = user.role === "admin" || classroom.group?.teacherId === user.id || session.startedById === user.id;
  if (!allowed) throw new HttpError(403, "forbidden", "Solo el profesor de la clase o un administrador pueden ver el historial.");
  return session;
}

export async function listVersions(sessionId: string) {
  const rows = await prisma.boardVersion.findMany({
    where: { sessionId },
    orderBy: { sequence: "asc" },
    select: { id: true, sequence: true, reason: true, pageCount: true, strokeCount: true, createdAt: true },
  });
  return rows.map((r) => ({ ...r, id: r.id.toString(), createdAt: r.createdAt.toISOString() }));
}

export async function getVersion(versionId: string) {
  const row = await prisma.boardVersion.findFirst({
    where: { id: BigInt(versionId) },
    select: { id: true, sessionId: true, sequence: true, reason: true, pageCount: true, strokeCount: true, createdAt: true, content: true },
  });
  if (!row) throw new HttpError(404, "not_found", "La versión no existe.");
  return { ...row, id: row.id.toString(), createdAt: row.createdAt.toISOString() };
}
