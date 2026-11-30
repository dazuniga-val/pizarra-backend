import type { FastifyInstance } from "fastify";
import { requireUser, type AuthUser } from "../../auth/session.js";
import { HttpError, validationError } from "../../lib/http-errors.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient } from "../../realtime/realtime.types.js";
import { resolveLiveSession, type LiveSession } from "../classroom-call/classroom-call.access.js";
import { getShareState, StartShareSchema, startShare, stopShare } from "./screen-share.service.js";

/**
 * Módulo Compartir pantalla (responsable: Uriel). Prefijo: /api/classrooms
 *   GET  /:classroomId/screen-share        → 200 { data: { screenShare } }   (cualquier participante)
 *   POST /:classroomId/screen-share/start  { label? } → 200 { data: { screenShare } }  (solo el profesor de la sesión)
 *   POST /:classroomId/screen-share/stop   → 200 { data: { screenShare } }  (solo el profesor de la sesión)
 *   POST /:classroomId/screen-share/token  → 501 (TODO: credencial del SFU cuando se elija proveedor)
 *
 * Tiempo real (WebSocket de la sala):
 *   cliente → servidor: screen.share.started { label? } · screen.share.stopped
 *   servidor → cliente: screen.share.started { active, sharerId, sharerName, label, startedAt } · screen.share.stopped
 *                       · screen.share.state (al entrar a la sala, estado actual)
 * Errores: 401 · 403 forbidden · 404 · 409 ended · 422 validation.
 */
type Params = { classroomId: string };

const isSessionTeacher = (teacherId: string | null, userId: string) => teacherId !== null && teacherId === userId;

async function teacherSession(classroomId: string, user: AuthUser): Promise<LiveSession> {
  const session = await resolveLiveSession(classroomId, user);
  if (!isSessionTeacher(session.teacher?.id ?? null, user.id)) {
    throw new HttpError(403, "forbidden", "Solo el profesor de la clase puede compartir pantalla.");
  }
  return session;
}

function denyIfNotTeacher(client: RealtimeClient): boolean {
  if (isSessionTeacher(client.teacherId, client.user.id)) return false;
  classroomHub.sendError(client, "forbidden", "Solo el profesor de la clase puede compartir pantalla.");
  return true;
}

export async function screenShareRoutes(app: FastifyInstance) {
  // Al entrar a la sala, el cliente recibe el estado actual (p. ej. reconexión a mitad de la transmisión).
  classroomHub.onJoin(async (client) => {
    const state = await getShareState(client.sessionId);
    classroomHub.send(client, { type: "screen.share.state", data: state, sentAt: Date.now() });
  });

  // Si el profesor sale por completo de la sala (esta instancia), la transmisión se detiene.
  classroomHub.onLeave(async (client) => {
    if (!isSessionTeacher(client.teacherId, client.user.id)) return;
    if (classroomHub.localConnectionsOf(client.sessionId, client.user.id) > 0) return;
    const state = await getShareState(client.sessionId);
    if (state.active && state.sharerId === client.user.id) await stopShare(client.sessionId, client.user);
  });

  classroomHub.on("screen.share.started", async (client, data) => {
    if (denyIfNotTeacher(client)) return;
    const parsed = StartShareSchema.safeParse(data ?? {});
    if (!parsed.success) return classroomHub.sendError(client, "validation", "Datos de pantalla compartida inválidos.");
    await startShare(client.sessionId, client.user, parsed.data.label);
  });

  classroomHub.on("screen.share.stopped", async (client) => {
    if (denyIfNotTeacher(client)) return;
    await stopShare(client.sessionId, client.user);
  });

  app.get<{ Params: Params }>("/:classroomId/screen-share", { preHandler: requireUser() }, async (request) => {
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    return { data: { screenShare: await getShareState(session.id) } };
  });

  app.post<{ Params: Params }>("/:classroomId/screen-share/start", { preHandler: requireUser() }, async (request) => {
    const session = await teacherSession(request.params.classroomId, request.user!);
    const parsed = StartShareSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError({ label: ["La etiqueta no es válida (máx. 120 caracteres)."] });
    return { data: { screenShare: await startShare(session.id, request.user!, parsed.data.label) } };
  });

  app.post<{ Params: Params }>("/:classroomId/screen-share/stop", { preHandler: requireUser() }, async (request) => {
    const session = await teacherSession(request.params.classroomId, request.user!);
    return { data: { screenShare: await stopShare(session.id, request.user!) } };
  });

  /**
   * TODO(SFU): emitir una credencial temporal del proveedor de video (LiveKit, mediasoup, Daily…)
   * para publicar (profesor) o suscribirse (alumnos) a la pista de pantalla. El proveedor no está
   * decidido; no se agregan SDKs hasta entonces.
   */
  app.post<{ Params: Params }>("/:classroomId/screen-share/token", { preHandler: requireUser() }, async (request) => {
    await resolveLiveSession(request.params.classroomId, request.user!);
    throw new HttpError(501, "not_implemented", "El transporte de video (SFU) aún no está disponible.");
  });
}
