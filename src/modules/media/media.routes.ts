import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { isCallAuthority, resolveLiveSession } from "../classroom-call/classroom-call.access.js";
import { assertNotKicked, hasFloor } from "../moderation/moderation.store.js";
import { createMediaToken } from "./media.service.js";

/**
 * Audio/video del aula (LiveKit). Prefijo: /api/classrooms
 *   POST /:classroomId/media/token → 200 { data: { url, token, room, micLocked } }
 * Cualquier participante con acceso a la sesión en vivo (web con cookie o móvil con Bearer).
 * Permisos del token: suscribirse a todo; cámara; micrófono solo si no está bloqueado (alumnos entran bloqueados
 * hasta que se les da la palabra); pantalla solo la autoridad (profesor de la sesión o admin).
 * `micLocked` = micrófono bloqueado (el SFU rechaza publicarlo); el cliente lo mantiene silenciado.
 * Errores: 401 · 403 forbidden/kicked · 404 · 409 ended.
 */
type Params = { classroomId: string };

export async function mediaRoutes(app: FastifyInstance) {
  app.post<{ Params: Params }>("/:classroomId/media/token", { preHandler: requireUser() }, async (request) => {
    const user = request.user!;
    const session = await resolveLiveSession(request.params.classroomId, user);
    await assertNotKicked(session.id, user.id);
    const micLocked = !isCallAuthority(user, session.teacher?.id ?? null) && !(await hasFloor(session.id, user.id));
    return { data: await createMediaToken(session, user, micLocked) };
  });
}
