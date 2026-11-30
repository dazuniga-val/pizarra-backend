import type { FastifyBaseLogger } from "fastify";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeUser } from "../../realtime/realtime.types.js";
import { logStageEvent } from "./moderation.events.js";
import { NO_SHARE, clearFrame, getModerationState, shareBy, updateStage } from "./moderation.store.js";
import type { ScreenShareState } from "./moderation.types.js";

/**
 * Pantalla compartida: ÚNICA fuente de verdad (`moderation:<sesión>:stage`.screenShare).
 * La usan los eventos WS `screenshare.start/stop` (moderation.routes) y la fachada REST
 * `/screen-share` (módulo screen-share). Ambos difunden `moderation.state` a la sala.
 */

/** Último cuadro aceptado por sesión (limita la frecuencia de `screenshare.frame`). */
export const lastFrameAt = new Map<string, number>();

async function broadcastState(sessionId: string, actor: RealtimeUser) {
  const state = await getModerationState(sessionId);
  await classroomHub.broadcast(sessionId, {
    type: "moderation.state",
    data: state,
    senderId: actor.id,
    senderRole: actor.role,
    sentAt: Date.now(),
  });
}

/** Inicia la pantalla compartida (idempotente) y difunde el estado. */
export async function startScreenShare(log: FastifyBaseLogger, sessionId: string, actor: RealtimeUser): Promise<ScreenShareState> {
  const current = await getModerationState(sessionId);
  let share = current.screenShare;
  if (!share.active) {
    await clearFrame(sessionId);
    share = shareBy(actor);
    await updateStage(sessionId, { screenShare: share });
    await logStageEvent(log, sessionId, "screen_share_started", actor.id);
  }
  await broadcastState(sessionId, actor);
  return share;
}

/** Detiene la pantalla compartida (idempotente) y difunde el estado. */
export async function stopScreenShare(log: FastifyBaseLogger, sessionId: string, actor: RealtimeUser): Promise<ScreenShareState> {
  const current = await getModerationState(sessionId);
  if (current.screenShare.active) {
    await updateStage(sessionId, { screenShare: NO_SHARE });
    await clearFrame(sessionId);
    lastFrameAt.delete(sessionId);
    await logStageEvent(log, sessionId, "screen_share_stopped", actor.id);
  }
  await broadcastState(sessionId, actor);
  return NO_SHARE;
}
