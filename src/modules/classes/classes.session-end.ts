import type { FastifyBaseLogger } from "fastify";
import { env } from "../../config/env.js";
import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeUser } from "../../realtime/realtime.types.js";
import { listPresence, hasOtherClassAuthority } from "../classroom-call/classroom-call.service.js";
import { deleteMediaRoom } from "../media/media.service.js";
import { clearModeration } from "../moderation/moderation.store.js";

/**
 * Fin de una sesión en vivo y continuidad de la llamada (responsable: Uriel / Aula).
 *
 * `endLiveSession` es la ÚNICA lógica de cierre: la usan POST /api/classes/:id/close, el botón
 * "Finalizar clase para todos" (POST /api/classrooms/:aulaId/end) y el cierre automático.
 * Pone `finalizada_en`, cierra la clase si no le quedan sesiones abiertas, difunde `class.closed`,
 * elimina la sala de LiveKit (desconecta a todos) y limpia el estado de moderación.
 *
 * Continuidad (cierre automático):
 *  - Cuando la última conexión de una AUTORIDAD (profesor de la sesión o admin) sale y no queda otra
 *    autoridad conectada, se agenda el cierre en el ZSET global `classroom:auto-end`
 *    (miembro = sesión, score = momento límite en ms) y se difunde `class.ending { endsAt, graceSeconds }`.
 *  - Si una autoridad entra (o reconecta) antes del límite, se quita del ZSET y se difunde `class.ending_cancelled`.
 *  - Cada instancia de la API revisa el ZSET cada 2 s; el `ZREM` es atómico, así que solo UNA instancia
 *    reclama cada sesión vencida (funciona con varias instancias y sobrevive a la caída de la que agendó).
 *    Antes de cerrar se vuelve a comprobar la presencia por si alguien volvió.
 */
export type EndReason = "closed_by_host" | "no_authority";

const AUTO_END_KEY = "classroom:auto-end";
const SWEEP_INTERVAL_MS = 2_000;

function event(type: string, data: unknown, actor: RealtimeUser | null) {
  return { type, data, senderId: actor?.id, senderRole: actor?.role, sentAt: Date.now() };
}

/** Finaliza una sesión en vivo. Devuelve `false` si ya estaba finalizada (idempotente). */
export async function endLiveSession(
  log: FastifyBaseLogger | null,
  sessionId: string,
  actor: RealtimeUser | null,
  reason: EndReason,
): Promise<boolean> {
  const session = await prisma.classSession.findUnique({ where: { id: sessionId }, select: { classId: true, endedAt: true } });
  if (!session || session.endedAt) return false;

  const now = new Date();
  const didEnd = await prisma.$transaction(async (tx) => {
    const ended = await tx.classSession.updateMany({ where: { id: sessionId, endedAt: null }, data: { endedAt: now } });
    if (ended.count === 0) return false;
    await tx.sessionParticipant.updateMany({ where: { sessionId, leftAt: null }, data: { leftAt: now } });
    const stillOpen = await tx.classSession.count({ where: { classId: session.classId, endedAt: null } });
    if (stillOpen === 0) await tx.scheduledClass.updateMany({ where: { id: session.classId, status: "open" }, data: { status: "closed" } });
    return true;
  });
  if (!didEnd) return false;

  await redis.zrem(AUTO_END_KEY, sessionId).catch(() => 0);
  await classroomHub.broadcast(
    sessionId,
    event("class.closed", { classId: session.classId, sessionId, endedAt: now.toISOString(), reason }, actor),
  );
  await deleteMediaRoom(log, sessionId);
  await clearModeration(sessionId).catch(() => undefined);
  return true;
}

/** Profesor responsable de la sesión (mismo criterio que `resolveLiveSession`). */
async function teacherOf(sessionId: string): Promise<string | null> {
  const row = await prisma.classSession.findUnique({
    where: { id: sessionId },
    select: { startedById: true, classroom: { select: { group: { select: { teacherId: true } } } } },
  });
  return row?.classroom?.group?.teacherId ?? row?.startedById ?? null;
}

/** ¿Queda alguna autoridad conectada (presencia global en Redis)? */
export async function authorityConnected(sessionId: string, teacherId: string | null): Promise<boolean> {
  void teacherId;
  const present = await listPresence(sessionId, true);
  return present.some((p) => p.role === "profesor" || p.role === "admin");
}

/** Una salida deliberada cierra la clase si no queda otro docente o administrador conectado. */
export async function endIfLastAuthorityLeaves(log: FastifyBaseLogger | null, sessionId: string, actor: RealtimeUser): Promise<boolean> {
  if (actor.role !== "admin" && actor.role !== "profesor") return false;
  if (await hasOtherClassAuthority(sessionId, actor.id)) return false;
  return endLiveSession(log, sessionId, actor, "no_authority");
}

/** Agenda el cierre automático (si no estaba agendado) y avisa a la sala. */
export async function scheduleAutoEnd(sessionId: string, actor: RealtimeUser | null, graceSeconds = env.CLASS_AUTO_END_GRACE_SECONDS) {
  const endsAt = Date.now() + graceSeconds * 1000;
  const added = await redis.zadd(AUTO_END_KEY, "NX", endsAt, sessionId);
  if (Number(added) === 0) return;
  await classroomHub.broadcast(sessionId, event("class.ending", { sessionId, endsAt: new Date(endsAt).toISOString(), graceSeconds }, actor));
}

/** Cancela el cierre automático (volvió una autoridad). */
export async function cancelAutoEnd(sessionId: string, actor: RealtimeUser | null) {
  const removed = await redis.zrem(AUTO_END_KEY, sessionId);
  if (removed === 0) return;
  await classroomHub.broadcast(sessionId, event("class.ending_cancelled", { sessionId }, actor));
}

/** Momento límite agendado (o null). Lo usa el gancho de entrada para avisar a quien llega tarde. */
export async function pendingAutoEnd(sessionId: string): Promise<string | null> {
  const score = await redis.zscore(AUTO_END_KEY, sessionId).catch(() => null);
  return score ? new Date(Number(score)).toISOString() : null;
}

/** Procesa los cierres vencidos. Exportada para pruebas. */
export async function sweepAutoEnd(log: FastifyBaseLogger | null, now = Date.now()): Promise<string[]> {
  const due = await redis.zrangebyscore(AUTO_END_KEY, 0, now);
  const closed: string[] = [];
  for (const sessionId of due) {
    if ((await redis.zrem(AUTO_END_KEY, sessionId)) === 0) continue; // Otra instancia la reclamó.
    try {
      if (await authorityConnected(sessionId, await teacherOf(sessionId))) continue;
      if (await endLiveSession(log, sessionId, null, "no_authority")) {
        closed.push(sessionId);
        log?.info({ sessionId }, "Clase finalizada automáticamente: no quedó profesor ni admin conectado.");
      }
    } catch (error) {
      await redis.zadd(AUTO_END_KEY, "NX", now + SWEEP_INTERVAL_MS, sessionId);
      log?.warn({ err: error, sessionId }, "No se pudo finalizar la clase; se volverá a intentar.");
    }
  }
  return closed;
}

let sweeper: NodeJS.Timeout | null = null;

export function startAutoEndSweeper(log: FastifyBaseLogger) {
  if (sweeper) return;
  sweeper = setInterval(() => {
    sweepAutoEnd(log).catch((error) => log.debug({ err: error }, "Revisión de cierre automático fallida."));
  }, SWEEP_INTERVAL_MS);
  sweeper.unref();
}

export function stopAutoEndSweeper() {
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
}
