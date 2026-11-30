import { HttpError } from "../../lib/http-errors.js";
import { redis } from "../../lib/redis.js";
import type { HandRaise, ModerationState, ScreenFrame, ScreenShareState } from "./moderation.types.js";

/**
 * Estado temporal de moderación en Redis (caduca con la sesión abandonada).
 *   moderation:<sesión>:stage       JSON { whiteboardOpen, screenShare }
 *   moderation:<sesión>:mic-locked  SET de usuarios con micrófono bloqueado
 *   moderation:<sesión>:kicked      SET de usuarios expulsados de la sesión
 *   moderation:<sesión>:frame       JSON del último cuadro de pantalla compartida
 *   moderation:<sesión>:floor       SET de alumnos con la palabra (micrófono desbloqueado)
 *   moderation:<sesión>:hands       ZSET de manos levantadas (score = momento en ms; orden de la cola)
 *
 * Política del aula: los alumnos entran con el micrófono BLOQUEADO; solo hablan cuando la autoridad
 * (profesor de la sesión o admin) les da la palabra. Bloqueado = en `mic-locked`.
 */
const TTL_SECONDS = 12 * 60 * 60;

const stageKey = (sessionId: string) => `moderation:${sessionId}:stage`;
const lockedKey = (sessionId: string) => `moderation:${sessionId}:mic-locked`;
const kickedKey = (sessionId: string) => `moderation:${sessionId}:kicked`;
const frameKey = (sessionId: string) => `moderation:${sessionId}:frame`;
const floorKey = (sessionId: string) => `moderation:${sessionId}:floor`;
const handsKey = (sessionId: string) => `moderation:${sessionId}:hands`;
const micRequestsKey = (sessionId: string) => `moderation:${sessionId}:mic-requests`;

type Stage = Pick<ModerationState, "whiteboardOpen" | "screenShare">;

const NO_SHARE: ScreenShareState = { active: false, presenterId: null, presenterName: null, startedAt: null };
/** Al iniciar la sesión la pizarra está abierta y nadie comparte pantalla. */
const DEFAULT_STAGE: Stage = { whiteboardOpen: true, screenShare: NO_SHARE };

async function readStage(sessionId: string): Promise<Stage> {
  const raw = await redis.get(stageKey(sessionId));
  return raw ? { ...DEFAULT_STAGE, ...(JSON.parse(raw) as Partial<Stage>) } : DEFAULT_STAGE;
}

export async function getModerationState(sessionId: string): Promise<ModerationState> {
  const [stage, lockedMics, floor, hands, micRequests] = await Promise.all([
    readStage(sessionId),
    redis.smembers(lockedKey(sessionId)),
    redis.smembers(floorKey(sessionId)),
    redis.zrange(handsKey(sessionId), 0, -1, "WITHSCORES"),
    redis.zrange(micRequestsKey(sessionId), 0, -1),
  ]);
  const handQueue: HandRaise[] = [];
  for (let i = 0; i < hands.length; i += 2) handQueue.push({ userId: hands[i]!, raisedAt: new Date(Number(hands[i + 1])).toISOString() });
  return { ...stage, lockedMics, floor, handQueue, micRequests };
}

export async function setMicRequest(sessionId: string, userId: string, requested: boolean) {
  if (requested) {
    await redis.zadd(micRequestsKey(sessionId), "NX", Date.now(), userId);
    await redis.expire(micRequestsKey(sessionId), TTL_SECONDS);
  } else await redis.zrem(micRequestsKey(sessionId), userId);
}

export async function updateStage(sessionId: string, change: Partial<Stage>): Promise<void> {
  const next = { ...(await readStage(sessionId)), ...change };
  await redis.set(stageKey(sessionId), JSON.stringify(next), "EX", TTL_SECONDS);
}

export function shareBy(presenter: { id: string; name: string }, now = new Date()): ScreenShareState {
  return { active: true, presenterId: presenter.id, presenterName: presenter.name, startedAt: now.toISOString() };
}

export { NO_SHARE };

// ── Micrófonos bloqueados ──────────────────────────────────────────────────

export async function lockMics(sessionId: string, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  await redis.sadd(lockedKey(sessionId), ...userIds);
  await redis.expire(lockedKey(sessionId), TTL_SECONDS);
}

export async function unlockMics(sessionId: string, userIds: string[] | "all"): Promise<void> {
  if (userIds === "all") await redis.del(lockedKey(sessionId));
  else if (userIds.length > 0) await redis.srem(lockedKey(sessionId), ...userIds);
}

/** Lo consulta Aula - Llamada antes de aceptar `micOn: true`. Sin Redis no bloquea. */
export async function isMicLocked(sessionId: string, userId: string): Promise<boolean> {
  try {
    return (await redis.sismember(lockedKey(sessionId), userId)) === 1;
  } catch {
    return false;
  }
}

// ── Expulsiones ────────────────────────────────────────────────────────────

export async function markKicked(sessionId: string, userId: string): Promise<void> {
  await redis.sadd(kickedKey(sessionId), userId);
  await redis.expire(kickedKey(sessionId), TTL_SECONDS);
}

/** RN-MOD-003: quien fue expulsado no vuelve a entrar a la misma sesión. Lo llama Aula - Llamada. */
export async function assertNotKicked(sessionId: string, userId: string): Promise<void> {
  let kicked = false;
  try {
    kicked = (await redis.sismember(kickedKey(sessionId), userId)) === 1;
  } catch {
    // Sin Redis no se puede comprobar; no se bloquea la entrada.
  }
  if (kicked) throw new HttpError(403, "kicked", "El profesor te retiró de esta clase.");
}

// ── Último cuadro de pantalla compartida (para quien entra tarde) ──────────

export async function saveFrame(sessionId: string, frame: ScreenFrame): Promise<void> {
  await redis.set(frameKey(sessionId), JSON.stringify(frame), "EX", TTL_SECONDS);
}

export async function getFrame(sessionId: string): Promise<ScreenFrame | null> {
  const raw = await redis.get(frameKey(sessionId));
  return raw ? (JSON.parse(raw) as ScreenFrame) : null;
}

export async function clearFrame(sessionId: string): Promise<void> {
  await redis.del(frameKey(sessionId));
}

// ── Palabra (floor) y cola de manos levantadas ─────────────────────────────

/** Da la palabra: desbloquea el micrófono, lo registra en `floor` y baja la mano. */
export async function grantFloor(sessionId: string, userIds: string[]): Promise<void> {
  if (userIds.length) await redis.zrem(micRequestsKey(sessionId), ...userIds);
  if (userIds.length === 0) return;
  await redis.srem(lockedKey(sessionId), ...userIds);
  await redis.sadd(floorKey(sessionId), ...userIds);
  await redis.expire(floorKey(sessionId), TTL_SECONDS);
  await redis.zrem(handsKey(sessionId), ...userIds);
}

/** Retira la palabra: bloquea el micrófono y lo quita de `floor`. */
export async function revokeFloor(sessionId: string, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  await lockMics(sessionId, userIds);
  await redis.srem(floorKey(sessionId), ...userIds);
}

export async function hasFloor(sessionId: string, userId: string): Promise<boolean> {
  return (await redis.sismember(floorKey(sessionId), userId)) === 1;
}

/** Levanta (NX: conserva el lugar en la cola) o baja la mano. */
export async function setHand(sessionId: string, userId: string, raised: boolean, now = Date.now()): Promise<void> {
  if (raised) {
    await redis.zadd(handsKey(sessionId), "NX", now, userId);
    await redis.expire(handsKey(sessionId), TTL_SECONDS);
  } else {
    await redis.zrem(handsKey(sessionId), userId);
  }
}

/** Borra todo el estado de moderación de la sesión (al finalizar la clase). */
export async function clearModeration(sessionId: string): Promise<void> {
  await redis.del(stageKey(sessionId), lockedKey(sessionId), kickedKey(sessionId), frameKey(sessionId), floorKey(sessionId), handsKey(sessionId), micRequestsKey(sessionId));
}
