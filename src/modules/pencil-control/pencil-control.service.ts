import type { UserRole } from "../../generated/prisma/enums.js";
import { redis } from "../../lib/redis.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import { listPresence } from "../classroom-call/classroom-call.service.js";
import { getPencil, type PencilState } from "../whiteboard/whiteboard.pencil.js";
import { PENCIL_SWEEP_MS, type PencilErrorCode, type PencilQueueEntry } from "./pencil-control.schemas.js";
import * as store from "./pencil-control.store.js";

/**
 * Reglas del lápiz (compartidas por WebSocket y REST; ambos difunden en la sala):
 *   - Un solo poseedor por sesión. Tomar solo si está LIBRE (atómico, Lua). Soltar/renovar solo el dueño.
 *   - Profesor de la sesión (o admin): asigna, retira, toma (incondicional) y descarta solicitudes.
 *   - Posesión de 60 s que el cliente renueva cada ~20 s. Al caducar o al retirarlo vuelve al profesor.
 *   - El profesor de la sesión y los admins DIBUJAN SIEMPRE (whiteboard.pencil.ts); el lápiz habilita a UN alumno.
 *   - Los alumnos no toman el lápiz: lo solicitan (cola) y el profesor/admin lo asigna (403 pencil_forbidden si está libre).
 *   - Al soltarlo queda LIBRE (ningún alumno dibuja) hasta que el profesor lo asigne.
 */
export type PencilActor = { id: string; name: string; role: UserRole };
export type PencilContext = { sessionId: string; teacherId: string | null };

export class PencilError extends Error {
  constructor(
    public readonly code: PencilErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const busy = () => new PencilError("pencil_busy", "El lápiz lo tiene otra persona.");
const notHolder = () => new PencilError("pencil_not_holder", "No tienes el lápiz.");
const forbiddenError = () => new PencilError("pencil_forbidden", "Solo el profesor de la clase puede hacer esto.");

export function isSessionTeacher(ctx: PencilContext, actor: PencilActor) {
  return actor.role === "admin" || (actor.role === "profesor" && ctx.teacherId === actor.id);
}

function assertTeacher(ctx: PencilContext, actor: PencilActor) {
  if (!isSessionTeacher(ctx, actor)) throw forbiddenError();
}

// ── Detección de caducidad (estado local por instancia) ─────────────────────

const watched = new Map<string, PencilContext & { expiresAt: number | null }>();
let sweeper: NodeJS.Timeout | null = null;

function remember(ctx: PencilContext, expiresAt: number | null | undefined) {
  watched.set(ctx.sessionId, { ...ctx, expiresAt: expiresAt ?? null });
}

/** Revisa las sesiones observadas cuya posesión ya debió caducar y difunde el cambio. */
async function sweep() {
  const now = Date.now();
  for (const entry of watched.values()) {
    if (entry.expiresAt === null || entry.expiresAt > now) continue;
    try {
      await currentState(entry); // currentState difunde si detecta la caducidad
    } catch {
      // Redis caído: se reintenta en el siguiente barrido.
    }
  }
}

export function startPencilSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => void sweep(), PENCIL_SWEEP_MS);
  sweeper.unref();
}

export function stopPencilSweeper() {
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
  watched.clear();
}

export function forgetSession(sessionId: string) {
  watched.delete(sessionId);
}

// ── Difusión ────────────────────────────────────────────────────────────────

async function broadcastPencil(ctx: PencilContext, state: PencilState, actor?: PencilActor) {
  remember(ctx, state.expiresAt);
  await classroomHub.broadcast(ctx.sessionId, {
    type: "pencil.changed",
    data: { holderId: state.holderId, holderName: state.holderName, expiresAt: state.expiresAt ?? null },
    senderId: actor?.id,
    senderRole: actor?.role,
    sentAt: Date.now(),
  });
}

async function broadcastQueue(ctx: PencilContext, actor?: PencilActor) {
  const queue = await store.listQueue(redis, ctx.sessionId);
  await classroomHub.broadcast(ctx.sessionId, {
    type: "pencil.queue.changed",
    data: { queue },
    senderId: actor?.id,
    senderRole: actor?.role,
    sentAt: Date.now(),
  });
  return queue;
}

/** Estado vigente. Si lo recordado tenía poseedor con caducidad y la clave ya no existe, difunde la vuelta al profesor. */
export async function currentState(ctx: PencilContext): Promise<PencilState> {
  const stored = await store.readPencil(redis, ctx.sessionId);
  if (stored) {
    if (!watched.has(ctx.sessionId)) remember(ctx, stored.expiresAt);
    return stored;
  }
  const state: PencilState = { ...(await getPencil(ctx.sessionId, ctx.teacherId)), expiresAt: null };
  const previous = watched.get(ctx.sessionId);
  if (previous && previous.expiresAt !== null) await broadcastPencil(ctx, state);
  else remember(ctx, null);
  return state;
}

// ── Comandos ────────────────────────────────────────────────────────────────

export async function getSnapshot(ctx: PencilContext, actor: PencilActor) {
  const pencil = await currentState(ctx);
  // La cola completa es visible para el profesor; el alumno solo ve si él mismo está formado.
  const queue = await store.listQueue(redis, ctx.sessionId);
  return { pencil, queue: isSessionTeacher(ctx, actor) ? queue : queue.filter((entry) => entry.userId === actor.id) };
}

export async function requestPencil(ctx: PencilContext, actor: PencilActor): Promise<PencilQueueEntry[]> {
  const state = await currentState(ctx);
  if (state.holderId === actor.id) return store.listQueue(redis, ctx.sessionId);
  const added = await store.enqueue(redis, ctx.sessionId, actor);
  return added ? broadcastQueue(ctx, actor) : store.listQueue(redis, ctx.sessionId);
}

export async function takePencil(ctx: PencilContext, actor: PencilActor): Promise<PencilState> {
  const current = await currentState(ctx); // detecta caducidades pendientes antes de intentar
  const teacher = isSessionTeacher(ctx, actor);
  if (!teacher) {
    // Los alumnos no toman el lápiz por su cuenta: lo solicitan y el profesor (o admin) lo asigna.
    if (current.holderId === actor.id) return current;
    if (current.holderId !== null) throw busy();
    throw new PencilError("pencil_forbidden", "Solicita el lápiz; el profesor decide a quién se lo da.");
  }
  // El profesor lo toma siempre (equivale a asignárselo). Nota: profesor y admin dibujan aunque no lo tengan.
  const state = await store.grantPencil(redis, ctx.sessionId, actor);
  await broadcastPencil(ctx, state, actor);
  if (await store.dequeue(redis, ctx.sessionId, actor.id)) await broadcastQueue(ctx, actor);
  return state;
}

export async function renewPencil(ctx: PencilContext, actor: PencilActor): Promise<PencilState> {
  const state = await store.renewPencil(redis, ctx.sessionId, ctx.teacherId, actor);
  if (!state) {
    await currentState(ctx); // si caducó, avisa a la sala
    throw notHolder();
  }
  remember(ctx, state.expiresAt);
  // Renovar no cambia el poseedor: no se difunde (evita ruido cada 20 s).
  return state;
}

export async function releasePencil(ctx: PencilContext, actor: PencilActor): Promise<PencilState> {
  const state = await store.releasePencil(redis, ctx.sessionId, ctx.teacherId, actor.id);
  if (!state) throw notHolder();
  await broadcastPencil(ctx, state, actor);
  return state;
}

export async function grantPencil(ctx: PencilContext, actor: PencilActor, userId: string): Promise<PencilState> {
  assertTeacher(ctx, actor);
  const participant = (await listPresence(ctx.sessionId)).find((p) => p.id === userId);
  if (!participant) throw new PencilError("pencil_invalid", "El usuario no está conectado a la clase.");
  const state = await store.grantPencil(redis, ctx.sessionId, { id: participant.id, name: participant.name });
  await broadcastPencil(ctx, state, actor);
  if (await store.dequeue(redis, ctx.sessionId, userId)) await broadcastQueue(ctx, actor);
  return state;
}

export async function revokePencil(ctx: PencilContext, actor: PencilActor): Promise<PencilState> {
  assertTeacher(ctx, actor);
  await store.revokePencil(redis, ctx.sessionId);
  const state: PencilState = { ...(await getPencil(ctx.sessionId, ctx.teacherId)), expiresAt: null };
  await broadcastPencil(ctx, state, actor);
  return state;
}

export async function dismissRequest(ctx: PencilContext, actor: PencilActor, userId: string): Promise<PencilQueueEntry[]> {
  // El alumno puede retirar su propia solicitud; las ajenas solo el profesor.
  if (userId !== actor.id) assertTeacher(ctx, actor);
  const removed = await store.dequeue(redis, ctx.sessionId, userId);
  return removed ? broadcastQueue(ctx, actor) : store.listQueue(redis, ctx.sessionId);
}

/** Desconexión del poseedor (sin más conexiones locales): suelta solo si es el dueño explícito. */
export async function releaseOnDisconnect(ctx: PencilContext, actor: PencilActor) {
  const state = await store.releasePencil(redis, ctx.sessionId, ctx.teacherId, actor.id, false);
  if (state) await broadcastPencil(ctx, state, actor);
  if (await store.dequeue(redis, ctx.sessionId, actor.id)) await broadcastQueue(ctx, actor);
}
