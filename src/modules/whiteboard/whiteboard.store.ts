import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";
import { LIMITS, SHAPE_TOOLS, type Stroke, type StrokePoint } from "./whiteboard.schemas.js";

/**
 * Estado del pizarrón.
 * - Trazos TERMINADOS: Redis (estado temporal de alta frecuencia, compartido entre instancias).
 *     whiteboard:<sesión>:strokes  HASH  strokeId → JSON
 *     whiteboard:<sesión>:order    ZSET  strokeId (puntuación = orden de llegada)
 *     whiteboard:<sesión>:seq      contador del orden
 * - Trazos EN CURSO: memoria del proceso (el emisor está conectado a esta instancia).
 * - Tablero CONSERVADO: MySQL `tableros_guardados.contenido` al guardar (durable).
 */
const BOARD_TTL_SECONDS = 24 * 60 * 60;
const keys = (sessionId: string) => ({
  strokes: `whiteboard:${sessionId}:strokes`,
  order: `whiteboard:${sessionId}:order`,
  seq: `whiteboard:${sessionId}:seq`,
});

const activeStrokes = new Map<string, Map<string, Stroke>>();

function activeOf(sessionId: string) {
  let map = activeStrokes.get(sessionId);
  if (!map) {
    map = new Map();
    activeStrokes.set(sessionId, map);
  }
  return map;
}

export function beginStroke(sessionId: string, stroke: Stroke): boolean {
  const active = activeOf(sessionId);
  if (active.has(stroke.id)) return false;
  active.set(stroke.id, stroke);
  return true;
}

export function getActiveStroke(sessionId: string, strokeId: string): Stroke | undefined {
  return activeStrokes.get(sessionId)?.get(strokeId);
}

export function discardActiveStroke(sessionId: string, strokeId: string, userId: string): void {
  const active = activeStrokes.get(sessionId);
  if (active?.get(strokeId)?.authorId === userId) active.delete(strokeId);
  if (active?.size === 0) activeStrokes.delete(sessionId);
}

export function appendPoints(stroke: Stroke, points: StrokePoint[]) {
  if ((SHAPE_TOOLS as readonly string[]).includes(stroke.tool)) {
    stroke.points = [stroke.points[0] ?? points[0]!, points[points.length - 1]!];
    return;
  }
  const room = LIMITS.pointsPerStroke - stroke.points.length;
  if (room > 0) stroke.points.push(...points.slice(0, room));
}

/** Cierra un trazo en curso y lo guarda en Redis. */
export async function commitStroke(sessionId: string, strokeId: string): Promise<Stroke | null> {
  const active = activeStrokes.get(sessionId);
  const stroke = active?.get(strokeId);
  if (!stroke) return null;
  active!.delete(strokeId);
  if (active!.size === 0) activeStrokes.delete(sessionId);
  await putStroke(sessionId, stroke);
  return stroke;
}

/** Descarta los trazos en curso de un usuario que se desconectó (no quedan a medias). */
export function dropActiveStrokesOf(sessionId: string, userId: string): string[] {
  const active = activeStrokes.get(sessionId);
  if (!active) return [];
  const dropped: string[] = [];
  for (const [id, stroke] of active) {
    if (stroke.authorId === userId) {
      active.delete(id);
      dropped.push(id);
    }
  }
  return dropped;
}

export async function putStroke(sessionId: string, stroke: Stroke): Promise<boolean> {
  const k = keys(sessionId);
  if ((await redis.zcard(k.order)) >= LIMITS.strokes) return false;
  const position = await redis.incr(k.seq);
  await redis
    .multi()
    .hset(k.strokes, stroke.id, JSON.stringify(stroke))
    .zadd(k.order, position, stroke.id)
    .expire(k.strokes, BOARD_TTL_SECONDS)
    .expire(k.order, BOARD_TTL_SECONDS)
    .expire(k.seq, BOARD_TTL_SECONDS)
    .exec();
  return true;
}

export async function getStroke(sessionId: string, strokeId: string): Promise<Stroke | null> {
  const raw = await redis.hget(keys(sessionId).strokes, strokeId);
  return raw ? (JSON.parse(raw) as Stroke) : null;
}

export async function removeStroke(sessionId: string, strokeId: string): Promise<void> {
  const k = keys(sessionId);
  await redis.multi().hdel(k.strokes, strokeId).zrem(k.order, strokeId).exec();
}

export async function clearBoard(sessionId: string): Promise<void> {
  const k = keys(sessionId);
  activeStrokes.delete(sessionId);
  await redis.del(k.strokes, k.order, k.seq);
}

/** Trazos terminados en orden de dibujo. */
export async function listStrokes(sessionId: string): Promise<Stroke[]> {
  const k = keys(sessionId);
  const ids = await redis.zrange(k.order, 0, -1);
  if (ids.length === 0) return [];
  const raws = await redis.hmget(k.strokes, ...ids);
  return raws.filter((raw): raw is string => Boolean(raw)).map((raw) => JSON.parse(raw) as Stroke);
}

export async function saveBoard(params: {
  sessionId: string;
  title: string;
  createdById: string;
  board: { width: number; height: number };
}) {
  const session = await prisma.classSession.findUniqueOrThrow({ where: { id: params.sessionId }, select: { classId: true } });
  const strokes = await listStrokes(params.sessionId);
  return prisma.savedBoard.create({
    data: {
      classId: session.classId,
      sessionId: params.sessionId,
      title: params.title,
      createdById: params.createdById,
      content: { version: 1, board: params.board, strokes },
    },
    select: { id: true, title: true, createdAt: true },
  });
}
