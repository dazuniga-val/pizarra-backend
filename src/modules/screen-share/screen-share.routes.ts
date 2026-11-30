import type { FastifyInstance } from "fastify";
import { requireUser, type AuthUser } from "../../auth/session.js";
import { HttpError } from "../../lib/http-errors.js";
import { resolveLiveSession, type LiveSession } from "../classroom-call/classroom-call.access.js";
import { getShareState, startShare, stopShare } from "./screen-share.service.js";

/**
 * Compartir pantalla (REST, p. ej. app móvil). Prefijo: /api/classrooms
 * Fachada sobre el estado de Aula - Moderación: misma fuente de verdad que los eventos WS
 * `screenshare.start/stop/frame`. Start/stop difunden `moderation.state` a la sala.
 *   GET  /:classroomId/screen-share        → 200 { data: { screenShare } }   (cualquier participante)
 *   POST /:classroomId/screen-share/start  → 200 { data: { screenShare } }   (solo el profesor de la sesión)
 *   POST /:classroomId/screen-share/stop   → 200 { data: { screenShare } }   (solo el profesor de la sesión)
 *   POST /:classroomId/screen-share/token  → 501 (TODO: credencial del SFU cuando se elija proveedor)
 * screenShare = { active, presenterId, presenterName, startedAt }.
 * Los cuadros de imagen solo viajan por WebSocket (`screenshare.frame`).
 * Errores: 401 · 403 forbidden · 404 · 409 ended.
 */
type Params = { classroomId: string };

async function teacherSession(classroomId: string, user: AuthUser): Promise<LiveSession> {
  const session = await resolveLiveSession(classroomId, user);
  const teacherId = session.teacher?.id ?? null;
  if (teacherId === null || teacherId !== user.id) {
    throw new HttpError(403, "forbidden", "Solo el profesor de la clase puede compartir pantalla.");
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
   * TODO(SFU): emitir una credencial temporal del proveedor de video para publicar/suscribirse
   * a la pista de pantalla. El proveedor no está decidido; no se agregan SDKs hasta entonces.
   */
  app.post<{ Params: Params }>("/:classroomId/screen-share/token", { preHandler: requireUser() }, async (request) => {
    await resolveLiveSession(request.params.classroomId, request.user!);
    throw new HttpError(501, "not_implemented", "El transporte de video (SFU) aún no está disponible.");
  });
}
