import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeUser } from "../../realtime/realtime.types.js";

/**
 * Compartir pantalla (responsable: Uriel). Estado actual en Redis `screen:<sessionId>`
 * y bitácora durable en `eventos_sesion` (pantalla_compartida_iniciada / detenida).
 * El transporte real del video (SFU) NO está decidido: aquí solo viaja la señalización.
 */
export type ScreenShareState = {
  active: boolean;
  sharerId: string | null;
  sharerName: string | null;
  /** Etiqueta opcional de lo que se comparte (p. ej. "Ventana: Presentación"). */
  label: string | null;
  startedAt: string | null;
};

export const StartShareSchema = z.object({ label: z.string().trim().max(120).nullish() }).strict();

const TTL_SECONDS = 12 * 60 * 60;
const key = (sessionId: string) => `screen:${sessionId}`;
const IDLE: ScreenShareState = { active: false, sharerId: null, sharerName: null, label: null, startedAt: null };

export async function getShareState(sessionId: string): Promise<ScreenShareState> {
  try {
    const raw = await redis.get(key(sessionId));
    return raw ? (JSON.parse(raw) as ScreenShareState) : IDLE;
  } catch {
    return IDLE;
  }
}

async function recordEvent(sessionId: string, actorId: string, type: "screen_share_started" | "screen_share_stopped", label?: string | null) {
  await prisma.sessionEvent.create({
    data: { sessionId, actorId, type, occurredAt: new Date(), payload: label ? { label } : undefined },
  });
}

/** Inicia la transmisión y la difunde a la sala (`screen.share.started`). */
export async function startShare(sessionId: string, user: RealtimeUser, label?: string | null): Promise<ScreenShareState> {
  const state: ScreenShareState = {
    active: true,
    sharerId: user.id,
    sharerName: user.name,
    label: label ?? null,
    startedAt: new Date().toISOString(),
  };
  await redis.set(key(sessionId), JSON.stringify(state), "EX", TTL_SECONDS);
  await recordEvent(sessionId, user.id, "screen_share_started", label);
  await classroomHub.broadcast(sessionId, {
    type: "screen.share.started",
    data: state,
    senderId: user.id,
    senderRole: user.role,
    sentAt: Date.now(),
  });
  return state;
}

/** Detiene la transmisión (si había) y la difunde (`screen.share.stopped`). Idempotente. */
export async function stopShare(sessionId: string, user: RealtimeUser): Promise<ScreenShareState> {
  const current = await getShareState(sessionId);
  if (!current.active) return IDLE;
  await redis.del(key(sessionId));
  await recordEvent(sessionId, user.id, "screen_share_stopped");
  await classroomHub.broadcast(sessionId, {
    type: "screen.share.stopped",
    data: IDLE,
    senderId: user.id,
    senderRole: user.role,
    sentAt: Date.now(),
  });
  return IDLE;
}
