import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireUser } from "../../auth/session.js";
import { env } from "../../config/env.js";
import { HttpError } from "../../lib/http-errors.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient } from "../../realtime/realtime.types.js";
import { assertNotKicked, isMicLocked } from "../moderation/moderation.store.js";
import { resolveLiveSession, type LiveSession } from "./classroom-call.access.js";
import {
  connectPresence,
  countStudents,
  disconnectPresence,
  joinSession,
  listPresence,
  markLeft,
  toSessionDto,
  updatePresence,
} from "./classroom-call.service.js";
import { ParticipantStateSchema } from "./classroom-call.types.js";

/**
 * Módulo Aula - Llamada (responsable: Leo). Prefijo: /api/classrooms
 *   GET  /:classroomId/session → 200 { data: { session } }
 *   POST /:classroomId/join    → 200 { data: { session, participants } }  (registra asistencia, valida cupo)
 *   POST /:classroomId/leave   → 204
 *   GET  /:classroomId/ws      → WebSocket de la sala (tiempo real compartido)
 * Errores: 401 · 403 forbidden · 404 not_found · 409 ended | full.
 *
 * Tiempo real (servidor → cliente): participants.snapshot · participant.joined · participant.left · participant.updated
 * Tiempo real (cliente → servidor): participant.update { micOn?, camOn?, handRaised? }
 */
type Params = { classroomId: string };

const liveSessions = new WeakMap<FastifyRequest, LiveSession>();

/**
 * Protección CSWSH: el WebSocket solo se acepta desde los orígenes del frontend.
 * Las apps móviles se autentican con `Authorization: Bearer` (no con cookie) y no envían Origin:
 * el CSWSH no aplica porque el navegador nunca adjunta ese encabezado por sí solo.
 */
function assertAllowedOrigin(request: FastifyRequest) {
  if (request.headers.authorization?.startsWith("Bearer ")) return;
  const origin = request.headers.origin;
  if (origin ? !env.CORS_ORIGIN.includes(origin) : env.NODE_ENV === "production") {
    throw new HttpError(403, "forbidden", "Origen no permitido.");
  }
}

export async function classroomCallRoutes(app: FastifyInstance) {
  await classroomHub.start(app.log);
  app.addHook("onClose", async () => classroomHub.stop());

  classroomHub.onJoin(async (client) => {
    const { participant, first } = await connectPresence(client.sessionId, client.user);
    classroomHub.send(client, { type: "participants.snapshot", data: { participants: await listPresence(client.sessionId) }, sentAt: Date.now() });
    if (first) {
      await classroomHub.broadcast(
        client.sessionId,
        { type: "participant.joined", data: { participant }, senderId: client.user.id, senderRole: client.user.role, sentAt: Date.now() },
        client.connectionId,
      );
    }
  });

  classroomHub.onLeave(async (client) => {
    const last = await disconnectPresence(client.sessionId, client.user.id);
    if (!last) return;
    await markLeft(client.sessionId, client.user.id);
    await classroomHub.broadcast(client.sessionId, {
      type: "participant.left",
      data: { userId: client.user.id },
      senderId: client.user.id,
      senderRole: client.user.role,
      sentAt: Date.now(),
    });
  });

  classroomHub.on("participant.update", async (client: RealtimeClient, data) => {
    const parsed = ParticipantStateSchema.safeParse(data);
    if (!parsed.success) return classroomHub.sendError(client, "validation", "Estado de participante inválido.");
    const state = { ...parsed.data };
    // Aula - Moderación (RN-MOD-002): con el micrófono bloqueado por el profesor no se puede activar.
    if (state.micOn && (await isMicLocked(client.sessionId, client.user.id))) {
      state.micOn = false;
      classroomHub.sendError(client, "mic_locked", "El profesor bloqueó tu micrófono.");
    }
    const participant = await updatePresence(client.sessionId, client.user.id, state);
    if (!participant) return;
    await classroomHub.broadcast(
      client.sessionId,
      { type: "participant.updated", data: { participant }, senderId: client.user.id, senderRole: client.user.role, sentAt: Date.now() },
      client.connectionId,
    );
  });

  app.get<{ Params: Params }>("/:classroomId/session", { preHandler: requireUser() }, async (request) => {
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    const participants = await listPresence(session.id);
    return { data: { session: toSessionDto(session, countStudents(participants)) } };
  });

  app.post<{ Params: Params }>("/:classroomId/join", { preHandler: requireUser() }, async (request) => {
    const user = request.user!;
    const session = await resolveLiveSession(request.params.classroomId, user);
    await assertNotKicked(session.id, user.id); // Aula - Moderación (RN-MOD-003)
    await joinSession(session, user);
    const participants = await listPresence(session.id);
    return { data: { session: toSessionDto(session, countStudents(participants)), participants } };
  });

  app.post<{ Params: Params }>("/:classroomId/leave", { preHandler: requireUser() }, async (request, reply) => {
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    await markLeft(session.id, request.user!.id);
    return reply.status(204).send();
  });

  app.get<{ Params: Params }>(
    "/:classroomId/ws",
    {
      websocket: true,
      preHandler: [
        requireUser(),
        async (request: FastifyRequest<{ Params: Params }>) => {
          assertAllowedOrigin(request);
          const session = await resolveLiveSession(request.params.classroomId, request.user!);
          await assertNotKicked(session.id, request.user!.id); // Aula - Moderación (RN-MOD-003)
          // Reactiva la asistencia (p. ej. reconexión tras cerrar la pestaña) y valida el cupo.
          await joinSession(session, request.user!);
          liveSessions.set(request, session);
        },
      ],
    },
    (socket, request) => {
      const session = liveSessions.get(request)!;
      const user = request.user!;
      void classroomHub.attach(socket, {
        user: { id: user.id, name: user.name, role: user.role },
        sessionId: session.id,
        classroomId: session.classroomId,
        teacherId: session.teacher?.id ?? null,
      });
    },
  );
}
