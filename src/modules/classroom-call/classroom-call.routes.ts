import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireUser } from "../../auth/session.js";
import { env } from "../../config/env.js";
import { HttpError } from "../../lib/http-errors.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient } from "../../realtime/realtime.types.js";
import { assertNotKicked, getModerationState, isMicLocked, setHand } from "../moderation/moderation.store.js";
import {
  authorityConnected,
  cancelAutoEnd,
  endLiveSession,
  endIfLastAuthorityLeaves,
  pendingAutoEnd,
  scheduleAutoEnd,
  startAutoEndSweeper,
  stopAutoEndSweeper,
} from "../classes/classes.session-end.js";
import { isCallAuthority, resolveLiveSession, type LiveSession } from "./classroom-call.access.js";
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
 *   POST /:classroomId/end     → 204  (profesor de la sesión o admin: "Finalizar clase para todos" → `class.closed`)
 *   GET  /:classroomId/ws      → WebSocket de la sala (tiempo real compartido)
 * Errores: 401 · 403 forbidden · 404 not_found · 409 ended | full.
 *
 * Tiempo real (servidor → cliente): participants.snapshot · participant.joined · participant.left · participant.updated
 *   · class.ending { endsAt, graceSeconds } (no queda profesor/admin: cierre automático tras la gracia)
 *   · class.ending_cancelled (volvió una autoridad) · class.closed { reason }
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
  startAutoEndSweeper(app.log);
  app.addHook("onClose", async () => {
    stopAutoEndSweeper();
    await classroomHub.stop();
  });

  classroomHub.onJoin(async (client) => {
    const { participant, first } = await connectPresence(client.sessionId, client.user);
    classroomHub.send(client, { type: "participants.snapshot", data: { participants: await listPresence(client.sessionId) }, sentAt: Date.now() });
    // Continuidad: si entra una autoridad, se cancela el cierre automático; si entra otro, se le avisa del conteo.
    if (client.user.role === "admin" || client.user.role === "profesor") {
      await cancelAutoEnd(client.sessionId, client.user);
    } else {
      const endsAt = await pendingAutoEnd(client.sessionId);
      if (endsAt) classroomHub.send(client, { type: "class.ending", data: { sessionId: client.sessionId, endsAt }, sentAt: Date.now() });
    }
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
    await setHand(client.sessionId, client.user.id, false).catch(() => undefined);
    // Continuidad: salió la última conexión de una autoridad y no queda otra → cierre automático con gracia.
    if ((client.user.role === "admin" || client.user.role === "profesor") && !(await authorityConnected(client.sessionId, client.teacherId))) {
      await scheduleAutoEnd(client.sessionId, client.user);
    }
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
    const authority = isCallAuthority(client.user, client.teacherId);
    // Aula - Moderación (RN-MOD-002): con el micrófono bloqueado (sin la palabra) no se puede activar.
    if (state.micOn && !authority && (await isMicLocked(client.sessionId, client.user.id))) {
      state.micOn = false;
      classroomHub.sendError(client, "mic_locked", "Necesitas que el profesor te dé la palabra para hablar.");
    }
    // La autoridad nunca levanta la mano: ya controla la llamada.
    if (authority) delete state.handRaised;
    const participant = await updatePresence(client.sessionId, client.user.id, state);
    if (!participant) return;
    await classroomHub.broadcast(
      client.sessionId,
      { type: "participant.updated", data: { participant }, senderId: client.user.id, senderRole: client.user.role, sentAt: Date.now() },
      client.connectionId,
    );
    // Cola de manos levantadas (visible para profesor/admin en `moderation.state.handQueue`).
    if (state.handRaised !== undefined) {
      await setHand(client.sessionId, client.user.id, state.handRaised);
      const moderation = await getModerationState(client.sessionId);
      await classroomHub.broadcast(client.sessionId, {
        type: "moderation.state",
        data: moderation,
        senderId: client.user.id,
        senderRole: client.user.role,
        sentAt: Date.now(),
      });
    }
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
    const user = request.user!;
    const session = await resolveLiveSession(request.params.classroomId, user);
    await endIfLastAuthorityLeaves(app.log, session.id, { id: user.id, name: user.name, role: user.role });
    await markLeft(session.id, user.id);
    return reply.status(204).send();
  });

  // "Finalizar clase para todos": solo la autoridad (profesor de la sesión o admin).
  app.post<{ Params: Params }>("/:classroomId/end", { preHandler: requireUser() }, async (request, reply) => {
    const user = request.user!;
    const session = await resolveLiveSession(request.params.classroomId, user);
    if (!isCallAuthority(user, session.teacher?.id ?? null)) {
      throw new HttpError(403, "forbidden", "Solo el profesor de la clase o un administrador puede finalizarla.");
    }
    await endLiveSession(app.log, session.id, { id: user.id, name: user.name, role: user.role }, "closed_by_host");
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
