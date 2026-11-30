import type { FastifyBaseLogger } from "fastify";
import type { RealtimeUser } from "../../realtime/realtime.types.js";
import { startScreenShare, stopScreenShare } from "../moderation/moderation.share.js";
import { getModerationState } from "../moderation/moderation.store.js";
import type { ScreenShareState } from "../moderation/moderation.types.js";

/**
 * Compartir pantalla: fachada REST delgada sobre el estado de Aula - Moderación.
 * La única implementación en tiempo real son los eventos WS `screenshare.start/stop/frame`
 * (src/modules/moderation); el estado vive en `moderation:<sesión>:stage`.screenShare.
 * Aquí no hay claves de Redis ni eventos WS propios.
 */
export type { ScreenShareState };

export async function getShareState(sessionId: string): Promise<ScreenShareState> {
  try {
    return (await getModerationState(sessionId)).screenShare;
  } catch {
    return { active: false, presenterId: null, presenterName: null, startedAt: null };
  }
}

export const startShare = (log: FastifyBaseLogger, sessionId: string, user: RealtimeUser) => startScreenShare(log, sessionId, user);

export const stopShare = (log: FastifyBaseLogger, sessionId: string, user: RealtimeUser) => stopScreenShare(log, sessionId, user);
