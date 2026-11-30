import type { Redis } from "ioredis";
import { PENCIL_IDLE_TTL_SECONDS, PENCIL_TTL_MS, type PencilQueueEntry } from "./pencil-control.schemas.js";

/**
 * Operaciones atómicas del lápiz sobre Redis (Lua). No depende de Fastify, Prisma ni del hub:
 * recibe el cliente Redis para poder probarse aislado (scripts/pencil-concurrency.ts).
 *
 * Clave `pencil:<sesión>` (contrato con whiteboard.pencil.ts de Leo):
 *   - AUSENTE                         → lo tiene el profesor de la sesión (regla por defecto). También tras caducar.
 *   - { holderId:<id>, expiresAt }    → lo tiene <id>, con TTL PX (60 s) que se renueva.
 *   - { holderId:null, expiresAt:null } → LIBRE: cualquiera en la sala puede tomarlo. TTL largo (12 h).
 * Cola `pencilq:<sesión>` (ZSET userId → epoch ms) + `pencilq:<sesión>:names` (HASH userId → nombre).
 */
export const pencilKey = (sessionId: string) => `pencil:${sessionId}`;
export const queueKey = (sessionId: string) => `pencilq:${sessionId}`;
export const queueNamesKey = (sessionId: string) => `pencilq:${sessionId}:names`;

export type StoredPencil = { holderId: string | null; holderName: string | null; expiresAt: number | null };

/** Poseedor efectivo: la clave, o el profesor (ARGV teacher) si no existe. '' = ninguno. */
const EFFECTIVE_HOLDER = `
local raw = redis.call('GET', KEYS[1])
local holder = ''
if raw then
  local ok, obj = pcall(cjson.decode, raw)
  if ok and type(obj) == 'table' and type(obj.holderId) == 'string' then holder = obj.holderId end
else
  holder = ARGV[2]
end
`;

/** Tomar: solo si está libre o ya es suyo. ARGV: userId, teacherId, payload, ttlMs. → 1 | 0 */
const TAKE_LUA = `${EFFECTIVE_HOLDER}
if holder == '' or holder == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4])
  return 1
end
return 0`;

/** Renovar: solo el poseedor. ARGV: userId, teacherId, payload, ttlMs. → 1 renovado | 2 implícito (profesor por defecto) | 0 */
const RENEW_LUA = `${EFFECTIVE_HOLDER}
if holder ~= ARGV[1] then return 0 end
if not raw then return 2 end
redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4])
return 1`;

/** Soltar: solo el poseedor; queda LIBRE. ARGV: userId, teacherId ('' = no aplicar regla por defecto), freePayload, idleTtlSec. → 1 | 0 */
const RELEASE_LUA = `${EFFECTIVE_HOLDER}
if holder == '' or holder ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
return 1`;

const FREE: StoredPencil = { holderId: null, holderName: null, expiresAt: null };

function parse(raw: string | null): StoredPencil | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredPencil>;
    return { holderId: value.holderId ?? null, holderName: value.holderName ?? null, expiresAt: value.expiresAt ?? null };
  } catch {
    return null;
  }
}

function held(user: { id: string; name: string }): StoredPencil {
  return { holderId: user.id, holderName: user.name, expiresAt: Date.now() + PENCIL_TTL_MS };
}

/** `null` = clave ausente (regla por defecto: profesor). */
export async function readPencil(redis: Redis, sessionId: string): Promise<StoredPencil | null> {
  return parse(await redis.get(pencilKey(sessionId)));
}

export async function takePencil(redis: Redis, sessionId: string, teacherId: string | null, user: { id: string; name: string }) {
  const state = held(user);
  const ok = await redis.eval(TAKE_LUA, 1, pencilKey(sessionId), user.id, teacherId ?? "", JSON.stringify(state), PENCIL_TTL_MS);
  return ok === 1 ? state : null;
}

export async function renewPencil(redis: Redis, sessionId: string, teacherId: string | null, user: { id: string; name: string }) {
  const state = held(user);
  const ok = await redis.eval(RENEW_LUA, 1, pencilKey(sessionId), user.id, teacherId ?? "", JSON.stringify(state), PENCIL_TTL_MS);
  if (ok === 1) return state;
  if (ok === 2) return { holderId: user.id, holderName: user.name, expiresAt: null } satisfies StoredPencil;
  return null;
}

/** `applyDefault=false` (desconexión): no libera la posesión implícita del profesor. */
export async function releasePencil(redis: Redis, sessionId: string, teacherId: string | null, userId: string, applyDefault = true) {
  const ok = await redis.eval(
    RELEASE_LUA,
    1,
    pencilKey(sessionId),
    userId,
    applyDefault ? (teacherId ?? "") : "",
    JSON.stringify(FREE),
    PENCIL_IDLE_TTL_SECONDS,
  );
  return ok === 1 ? FREE : null;
}

/** Asignación incondicional (profesor). */
export async function grantPencil(redis: Redis, sessionId: string, user: { id: string; name: string }) {
  const state = held(user);
  await redis.set(pencilKey(sessionId), JSON.stringify(state), "PX", PENCIL_TTL_MS);
  return state;
}

/** Retiro incondicional: vuelve al profesor (borra la clave). */
export async function revokePencil(redis: Redis, sessionId: string) {
  await redis.del(pencilKey(sessionId));
}

// ── Cola de solicitudes ─────────────────────────────────────────────────────

export async function enqueue(redis: Redis, sessionId: string, user: { id: string; name: string }) {
  const added = await redis
    .multi()
    .zadd(queueKey(sessionId), "NX", Date.now(), user.id)
    .hset(queueNamesKey(sessionId), user.id, user.name)
    .expire(queueKey(sessionId), PENCIL_IDLE_TTL_SECONDS)
    .expire(queueNamesKey(sessionId), PENCIL_IDLE_TTL_SECONDS)
    .exec();
  return Number(added?.[0]?.[1] ?? 0) === 1;
}

export async function dequeue(redis: Redis, sessionId: string, userId: string) {
  const result = await redis.multi().zrem(queueKey(sessionId), userId).hdel(queueNamesKey(sessionId), userId).exec();
  return Number(result?.[0]?.[1] ?? 0) === 1;
}

export async function listQueue(redis: Redis, sessionId: string): Promise<PencilQueueEntry[]> {
  const [entries, names] = await Promise.all([
    redis.zrange(queueKey(sessionId), 0, -1, "WITHSCORES"),
    redis.hgetall(queueNamesKey(sessionId)),
  ]);
  const queue: PencilQueueEntry[] = [];
  for (let i = 0; i < entries.length; i += 2) {
    const userId = entries[i]!;
    queue.push({ userId, userName: names[userId] ?? "", requestedAt: Number(entries[i + 1]) });
  }
  return queue;
}
