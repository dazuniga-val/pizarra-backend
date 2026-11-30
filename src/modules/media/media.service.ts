import type { FastifyBaseLogger } from "fastify";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import type { AuthUser } from "../../auth/session.js";
import { env } from "../../config/env.js";
import { isCallAuthority, type LiveSession } from "../classroom-call/classroom-call.access.js";

/**
 * Audio/video del aula con LiveKit (SFU autoalojado, servicio `livekit` de docker-compose).
 * Sala de LiveKit = id de la sesión en vivo; identidad = id del usuario (coincide con la presencia del aula).
 *
 * El bloqueo de micrófono se aplica EN EL SFU, no solo en la interfaz:
 *  - el token de un usuario bloqueado no incluye la fuente `microphone`;
 *  - al bloquear/desbloquear en vivo se llama a `RoomService.updateParticipant` con las nuevas
 *    `canPublishSources` (LiveKit despublica el micrófono si deja de estar permitido).
 */
export type MediaToken = { url: string; token: string; room: string; micLocked: boolean };

/** Duración del token: cubre una clase; al vencer, el cliente pide otro. */
export const MEDIA_TOKEN_TTL_SECONDS = 2 * 60 * 60;

/** Fuentes que puede publicar un participante según su autoridad y el bloqueo de micrófono. */
export function publishSources(authority: boolean, micLocked: boolean): TrackSource[] {
  const sources = [TrackSource.CAMERA];
  if (authority || !micLocked) sources.push(TrackSource.MICROPHONE);
  // Solo la autoridad (profesor de la sesión o admin) comparte pantalla (misma regla que /screen-share/start).
  if (authority) sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  return sources;
}

export async function createMediaToken(session: LiveSession, user: AuthUser, micLocked: boolean): Promise<MediaToken> {
  const isTeacher = session.teacher?.id === user.id;
  const authority = isCallAuthority(user, session.teacher?.id ?? null);
  const locked = authority ? false : micLocked;
  const token = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    identity: user.id,
    name: user.name,
    ttl: MEDIA_TOKEN_TTL_SECONDS,
    metadata: JSON.stringify({ role: user.role, isTeacher, isAuthority: authority }),
  });
  token.addGrant({
    room: session.id,
    roomJoin: true,
    canSubscribe: true,
    canPublish: true,
    canPublishData: false,
    canPublishSources: publishSources(authority, locked),
  });
  return { url: env.LIVEKIT_URL, token: await token.toJwt(), room: session.id, micLocked: locked };
}

let roomService: RoomServiceClient | null = null;

function getRoomService(): RoomServiceClient {
  // La API habla con LiveKit por HTTP: ws:// → http://, wss:// → https://.
  const host = env.LIVEKIT_API_URL || env.LIVEKIT_URL.replace(/^ws/, "http");
  roomService ??= new RoomServiceClient(host, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
  return roomService;
}

/** Saca a un usuario de la sala de LiveKit (expulsión). Best-effort: si no está conectado o LiveKit no responde, solo se registra. */
export async function removeFromMediaRoom(log: FastifyBaseLogger, sessionId: string, userId: string): Promise<void> {
  try {
    await getRoomService().removeParticipant(sessionId, userId);
  } catch (error) {
    log.debug({ err: error, sessionId }, "No se pudo retirar al participante de LiveKit (puede no estar conectado).");
  }
}

/**
 * Aplica en el SFU el permiso de micrófono de un alumno (bloqueo/palabra). Best-effort: si aún no
 * entró a LiveKit, su próximo token ya refleja el bloqueo.
 */
export async function setMediaMicPermission(log: FastifyBaseLogger, sessionId: string, userId: string, allowed: boolean): Promise<void> {
  try {
    await getRoomService().updateParticipant(sessionId, userId, undefined, {
      canSubscribe: true,
      canPublish: true,
      canPublishData: false,
      canPublishSources: publishSources(false, !allowed),
    });
  } catch (error) {
    log.debug({ err: error, sessionId }, "No se pudo actualizar el permiso de micrófono en LiveKit (puede no estar conectado).");
  }
}

/** Cierra la sala de LiveKit al finalizar la clase (desconecta a todos). Best-effort. */
export async function deleteMediaRoom(log: FastifyBaseLogger | null, sessionId: string): Promise<void> {
  try {
    await getRoomService().deleteRoom(sessionId);
  } catch (error) {
    log?.debug({ err: error, sessionId }, "No se pudo eliminar la sala de LiveKit (puede no existir).");
  }
}
