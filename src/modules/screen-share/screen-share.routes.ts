import type { FastifyInstance } from "fastify";
import { requireUser, type AuthUser } from "../../auth/session.js";
import { HttpError } from "../../lib/http-errors.js";
import { isCallAuthority, resolveLiveSession, type LiveSession } from "../classroom-call/classroom-call.access.js";
import { getShareState, startShare, stopShare } from "./screen-share.service.js";
import { assertNotKicked, isMicLocked } from "../moderation/moderation.store.js";
import { createMediaToken } from "../media/media.service.js";

/**
 * Compartir pantalla (REST, p. ej. app móvil). Prefijo: /api/classrooms
 * Fachada sobre el estado de Aula - Moderación: misma fuente de verdad que los eventos WS
 * `screenshare.start/stop/frame`. Start/stop difunden `moderation.state` a la sala.
 *   GET  /:classroomId/screen-share        → 200 { data: { screenShare } }   (cualquier participante)
 *   POST /:classroomId/screen-share/start  → 200 { data: { screenShare } }   (solo el profesor de la sesión)
 *   POST /:classroomId/screen-share/stop   → 200 { data: { screenShare } }   (solo el profesor de la sesión)
 *   POST /:classroomId/screen-share/token  → 200 { data: { url, token, room, micLocked } } (delega en media/token: mismo token LiveKit)
 * screenShare = { active, presenterId, presenterName, startedAt }.
 * Los cuadros de imagen solo viajan por WebSocket (`screenshare.frame`).
 * Errores: 401 · 403 forbidden · 404 · 409 ended.
 */
type Params = { classroomId: string };

async function teacherSession(classroomId: string, user: AuthUser): Promise<LiveSession> {
  const session = await resolveLiveSession(classroomId, user);
  if (!isCallAuthority(user, session.teacher?.id ?? null)) {
    throw new HttpError(403, "forbidden", "Solo el profesor de la clase o un administrador puede compartir pantalla.");
  }
  return session;
}

export async function screenShareRoutes(app: FastifyInstance) {
  app.get<{ Params: Params }>("/:classroomId/screen-share", { preHandler: requireUser() }, async (request) => {
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    return { data: { screenShare: await getShareState(session.id) } };
  });

  app.post<{ Params: Params }>("/:classroomId/screen-share/start", { preHandler: requireUser() }, async (request) => {
    const session = await teacherSession(request.params.classroomId, request.user!);
    return { data: { screenShare: await startShare(request.log, session.id, request.user!) } };
  });

  app.post<{ Params: Params }>("/:classroomId/screen-share/stop", { preHandler: requireUser() }, async (request) => {
    const session = await teacherSession(request.params.classroomId, request.user!);
    return { data: { screenShare: await stopShare(request.log, session.id, request.user!) } };
  });

  /**
   * Credencial de LiveKit: el mismo token que POST /:classroomId/media/token (módulo media).
   * Solo el profesor de la sesión recibe el permiso de publicar la fuente `screen_share`.
   */
  app.post<{ Params: Params }>("/:classroomId/screen-share/token", { preHandler: requireUser() }, async (request) => {
    const user = request.user!;
    const session = await resolveLiveSession(request.params.classroomId, user);
    await assertNotKicked(session.id, user.id);
    return { data: await createMediaToken(session, user, await isMicLocked(session.id, user.id)) };
  });
}
