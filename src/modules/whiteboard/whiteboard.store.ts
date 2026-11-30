import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";
import { BOARD_SIZE, LIMITS, SHAPE_TOOLS, type Stroke, type StrokePoint } from "./whiteboard.schemas.js";

/**
 * Estado del pizarrón (multipágina).
 * - Páginas: Redis `whiteboard:<sesión>:pages` → JSON `{ pages: [{ id, title }], currentPageId }`.
 *   Ausente = una sola página `p1` ("Página 1").
 * - Trazos TERMINADOS por página: Redis (estado temporal de alta frecuencia, compartido entre instancias).
 *     whiteboard:<sesión>:p:<página>:strokes  HASH  strokeId → JSON
 *     whiteboard:<sesión>:p:<página>:order    ZSET  strokeId (puntuación = orden de llegada)
 *     whiteboard:<sesión>:seq                 contador del orden (compartido por las páginas)
 *     whiteboard:<sesión>:dirty               marca "hubo cambios desde la última versión" (autoguardado)
 * - Trazos EN CURSO: memoria del proceso (el emisor está conectado a esta instancia).
 * - Tablero CONSERVADO: MySQL `tableros_guardados.contenido` al guardar (manual) y
 *   `versiones_tablero.contenido` (automático, ver whiteboard.versions.ts).
 */
const BOARD_TTL_SECONDS = 24 * 60 * 60;
export const DEFAULT_PAGE_ID = "p1";

export type BoardPage = { id: string; title: string };
export type PagesState = { pages: BoardPage[]; currentPageId: string };
export type BoardContent = {
  version: 2;
  board: { width: number; height: number };
  currentPageId: string;
  pages: (BoardPage & { strokes: Stroke[] })[];
  /** Compatibilidad con lectores de `version: 1`: trazos de la página actual (o de la única guardada). */
  strokes: Stroke[];
};

const sessionKeys = (sessionId: string) => ({
  pages: `whiteboard:${sessionId}:pages`,
  seq: `whiteboard:${sessionId}:seq`,
  dirty: `whiteboard:${sessionId}:dirty`,
});
const pageKeys = (sessionId: string, pageId: string) => ({
  strokes: `whiteboard:${sessionId}:p:${pageId}:strokes`,
  order: `whiteboard:${sessionId}:p:${pageId}:order`,
});

const defaultPages = (): PagesState => ({ pages: [{ id: DEFAULT_PAGE_ID, title: "Página 1" }], currentPageId: DEFAULT_PAGE_ID });

// ── Marca de cambios (autoguardado) ──────────────────────────────────────────

export async function markDirty(sessionId: string) {
  await redis.set(sessionKeys(sessionId).dirty, "1", "EX", BOARD_TTL_SECONDS);
}

/** Toma la marca de forma atómica (GETDEL): solo una instancia escribe la versión. */
export async function claimDirty(sessionId: string): Promise<boolean> {
  return (await redis.getdel(sessionKeys(sessionId).dirty)) !== null;
}

// ── Páginas ──────────────────────────────────────────────────────────────────

export async function getPages(sessionId: string): Promise<PagesState> {
  // Conserva los trazos del formato anterior al actualizar una sesi?n activa.
  const legacy = `whiteboard:${sessionId}`;
  const target = pageKeys(sessionId, DEFAULT_PAGE_ID);
  await redis.eval(`
    if redis.call('EXISTS', KEYS[1]) == 1 and redis.call('EXISTS', KEYS[2]) == 0 then redis.call('RENAME', KEYS[1], KEYS[2]) end
    if redis.call('EXISTS', KEYS[3]) == 1 and redis.call('EXISTS', KEYS[4]) == 0 then redis.call('RENAME', KEYS[3], KEYS[4]) end
    return 1
  `, 4, `${legacy}:strokes`, target.strokes, `${legacy}:order`, target.order);
  const raw = await redis.get(sessionKeys(sessionId).pages);
  if (!raw) return defaultPages();
  try {
    const value = JSON.parse(raw) as PagesState;
    if (Array.isArray(value.pages) && value.pages.length > 0 && value.pages.some((p) => p.id === value.currentPageId)) return value;
  } catch {
    // Valor corrupto: se usa el predeterminado.
  }
  return defaultPages();
}

async function setPages(sessionId: string, state: PagesState) {
  await redis.set(sessionKeys(sessionId).pages, JSON.stringify(state), "EX", BOARD_TTL_SECONDS);
}

function newPageId(): string {
  return `p${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** Agrega una página al final y la vuelve la actual. `null` si se alcanzó el límite. */
export async function addPage(sessionId: string, title?: string): Promise<{ page: BoardPage; state: PagesState } | null> {
  const state = await getPages(sessionId);
  if (state.pages.length >= LIMITS.pages) return null;
  const page = { id: newPageId(), title: title ?? `Página ${state.pages.length + 1}` };
  const next = { pages: [...state.pages, page], currentPageId: page.id };
  await setPages(sessionId, next);
  dropActivePage(sessionId, state.currentPageId);
  return { page, state: next };
}

export async function switchPage(sessionId: string, pageId: string): Promise<PagesState | null> {
  const state = await getPages(sessionId);
  if (!state.pages.some((p) => p.id === pageId)) return null;
  if (state.currentPageId === pageId) return state;
  const next = { ...state, currentPageId: pageId };
  await setPages(sessionId, next);
  dropActivePage(sessionId, state.currentPageId);
  return next;
}

/** Borra una página y sus trazos. No se puede borrar la última. Si era la actual, pasa a la vecina. */
export async function removePage(sessionId: string, pageId: string): Promise<PagesState | "last" | null> {
  const state = await getPages(sessionId);
  const index = state.pages.findIndex((p) => p.id === pageId);
  if (index < 0) return null;
  if (state.pages.length === 1) return "last";
  const pages = state.pages.filter((p) => p.id !== pageId);
  const currentPageId = state.currentPageId === pageId ? pages[Math.max(0, index - 1)]!.id : state.currentPageId;
  const next = { pages, currentPageId };
  const k = pageKeys(sessionId, pageId);
  await redis.del(k.strokes, k.order);
  await setPages(sessionId, next);
  dropActivePage(sessionId, pageId);
  return next;
}

// ── Trazos en curso (memoria) ────────────────────────────────────────────────

type ActiveStroke = { stroke: Stroke; pageId: string };
const activeStrokes = new Map<string, Map<string, ActiveStroke>>();

export function beginStroke(sessionId: string, pageId: string, stroke: Stroke): boolean {
  let map = activeStrokes.get(sessionId);
  if (!map) {
    map = new Map();
    activeStrokes.set(sessionId, map);
  }
  if (map.has(stroke.id)) return false;
  map.set(stroke.id, { stroke, pageId });
  return true;
}

export function getActiveStroke(sessionId: string, strokeId: string): ActiveStroke | undefined {
  return activeStrokes.get(sessionId)?.get(strokeId);
}

export function discardActiveStroke(sessionId: string, strokeId: string, userId: string): void {
  const active = activeStrokes.get(sessionId);
  if (active?.get(strokeId)?.stroke.authorId === userId) active.delete(strokeId);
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

/** Cierra un trazo en curso y lo guarda en Redis en su página. */
export async function commitStroke(sessionId: string, strokeId: string): Promise<ActiveStroke | null> {
  const active = activeStrokes.get(sessionId);
  const entry = active?.get(strokeId);
  if (!entry) return null;
  active!.delete(strokeId);
  if (active!.size === 0) activeStrokes.delete(sessionId);
  await putStroke(sessionId, entry.pageId, entry.stroke);
  return entry;
}

/** Descarta los trazos en curso de un usuario que se desconectó (no quedan a medias). */
export function dropActiveStrokesOf(sessionId: string, userId: string): string[] {
  const active = activeStrokes.get(sessionId);
  if (!active) return [];
  const dropped: string[] = [];
  for (const [id, entry] of active) {
    if (entry.stroke.authorId === userId) {
      active.delete(id);
      dropped.push(id);
    }
  }
  return dropped;
}

/** Al cambiar o borrar una página, los trazos en curso en ella se descartan. */
function dropActivePage(sessionId: string, pageId: string) {
  const active = activeStrokes.get(sessionId);
  if (!active) return;
  for (const [id, entry] of active) if (entry.pageId === pageId) active.delete(id);
}

// ── Trazos terminados (Redis) ────────────────────────────────────────────────

export async function putStroke(sessionId: string, pageId: string, stroke: Stroke): Promise<boolean> {
  const k = pageKeys(sessionId, pageId);
  const { seq } = sessionKeys(sessionId);
  if ((await redis.zcard(k.order)) >= LIMITS.strokes) return false;
  const position = await redis.incr(seq);
  await redis
    .multi()
    .hset(k.strokes, stroke.id, JSON.stringify(stroke))
    .zadd(k.order, position, stroke.id)
    .expire(k.strokes, BOARD_TTL_SECONDS)
    .expire(k.order, BOARD_TTL_SECONDS)
    .expire(seq, BOARD_TTL_SECONDS)
    .exec();
  return true;
}

export async function getStroke(sessionId: string, pageId: string, strokeId: string): Promise<Stroke | null> {
  const raw = await redis.hget(pageKeys(sessionId, pageId).strokes, strokeId);
  return raw ? (JSON.parse(raw) as Stroke) : null;
}

/** Actualiza un elemento sin alterar su posición en el orden de dibujo. */
export async function updateStroke(sessionId: string, pageId: string, stroke: Stroke): Promise<boolean> {
  const k = pageKeys(sessionId, pageId);
  const updated = await redis.eval(`
    if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
    redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
    redis.call('EXPIRE', KEYS[1], ARGV[3])
    redis.call('EXPIRE', KEYS[2], ARGV[3])
    return 1
  `, 2, k.strokes, k.order, stroke.id, JSON.stringify(stroke), BOARD_TTL_SECONDS);
  return updated === 1;
}

export async function removeStroke(sessionId: string, pageId: string, strokeId: string): Promise<void> {
  const k = pageKeys(sessionId, pageId);
  await redis.multi().hdel(k.strokes, strokeId).zrem(k.order, strokeId).exec();
}

export async function clearPage(sessionId: string, pageId: string): Promise<void> {
  const k = pageKeys(sessionId, pageId);
  dropActivePage(sessionId, pageId);
  await redis.del(k.strokes, k.order);
}

/** Trazos terminados de una página en orden de dibujo. */
export async function listStrokes(sessionId: string, pageId: string): Promise<Stroke[]> {
  const k = pageKeys(sessionId, pageId);
  const ids = await redis.zrange(k.order, 0, -1);
  if (ids.length === 0) return [];
  const raws = await redis.hmget(k.strokes, ...ids);
  return raws.filter((raw): raw is string => Boolean(raw)).map((raw) => JSON.parse(raw) as Stroke);
}

/** Estado vivo: páginas + trazos de la página actual (lo que recibe un participante al entrar). */
export async function liveState(sessionId: string) {
  const pages = await getPages(sessionId);
  return { ...pages, strokes: await listStrokes(sessionId, pages.currentPageId) };
}

/** Contenido completo (todas las páginas, o solo `onlyPageId`) en el formato guardado en MySQL. */
export async function boardContent(sessionId: string, onlyPageId?: string): Promise<BoardContent> {
  const state = await getPages(sessionId);
  const selected = onlyPageId ? state.pages.filter((p) => p.id === onlyPageId) : state.pages;
  const pages = await Promise.all(selected.map(async (p) => ({ ...p, strokes: await listStrokes(sessionId, p.id) })));
  const main = pages.find((p) => p.id === state.currentPageId) ?? pages[0];
  return { version: 2, board: { ...BOARD_SIZE }, currentPageId: main?.id ?? state.currentPageId, pages, strokes: main?.strokes ?? [] };
}

export async function saveBoard(params: { sessionId: string; title: string; createdById: string; pageId?: string }) {
  const session = await prisma.classSession.findUniqueOrThrow({ where: { id: params.sessionId }, select: { classId: true } });
  const content = await boardContent(params.sessionId, params.pageId);
  const board = await prisma.savedBoard.create({
    data: { classId: session.classId, sessionId: params.sessionId, title: params.title, createdById: params.createdById, content },
    select: { id: true, title: true, createdAt: true },
  });
  return { ...board, pages: content.pages.map((p) => ({ id: p.id, title: p.title, strokes: p.strokes.length })) };
}
