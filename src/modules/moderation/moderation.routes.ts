import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient, ServerMessage } from "../../realtime/realtime.types.js";
import { resolveLiveSession } from "../classroom-call/classroom-call.access.js";
import { listPresence, markLeft, updatePresence } from "../classroom-call/classroom-call.service.js";
import { logStageEvent } from "./moderation.events.js";
import {
  NO_SHARE,
  clearFrame,
  getFrame,
  getModerationState,
  lockMics,
  markKicked,
  saveFrame,
  shareBy,
  unlockMics,
  updateStage,
} from "./moderation.store.js";
import { FrameSchema, MIN_FRAME_INTERVAL_MS, TargetSchema, WhiteboardSchema } from "./moderation.types.js";

/**
 * Módulo Aula - Moderación (responsable: Dani). Prefijo: /api/classrooms
 *   GET /:classroomId/moderation → 200 { data: ModerationState }  (recuperación por HTTP)
 *
 * Tiempo real (WebSocket de la sala). Solo el PROFESOR DE LA SESIÓN puede enviar (RN-MOD-001):
 *   moderation.mic.lock { userId }    silencia y bloquea el micrófono      moderation.mic.lock_all
 *   moderation.mic.unlock { userId }  permite volver a activarlo           moderation.mic.unlock_all
 *   moderation.kick { userId }        expulsa y bloquea el reingreso a la sesión
 *   moderation.whiteboard.set { open } abre o cierra la pizarra
 *   screenshare.start · screenshare.stop · screenshare.frame { data, width, height }
 * Servidor → clientes: moderation.state (estado completo) · moderation.muted { userIds }
 *   · moderation.kicked { userId } · screenshare.frame · participant.updated · participants.snapshot
 */
type Params = { classroomId: string };

const lastFrameAt = new Map<string, number>();

function message(client: RealtimeClient, type: string, data: unknown): ServerMessage {
  return { type, data, senderId: client.user.id, senderRole: client.user.role, sentAt: Date.now() };
}

/** RN-MOD-001: solo el profesor responsable de la sesión modera. */
function requireTeacher(client: RealtimeClient): boolean {
  if (client.teacherId && client.user.id === client.teacherId) return true;
  classroomHub.sendError(client, "forbidden", "Solo el profesor de la clase puede usar la moderación.");
  return false;
}

/** El profesor no puede moderarse a sí mismo. */
function validTarget(client: RealtimeClient, userId: string): boolean {
  if (userId !== client.user.id && userId !== client.teacherId) return true;
  classroomHub.sendError(client, "invalid_target", "No puedes aplicar esta acción al profesor.");
  return false;
}

function invalid(client: RealtimeClient) {
  classroomHub.sendError(client, "validation", "Acción de moderación inválida.");
}

async function broadcastState(client: RealtimeClient) {
  const state = await getModerationState(client.sessionId);
  await classroomHub.broadcast(client.sessionId, message(client, "moderation.state", state));
}

async function muteAndLock(client: RealtimeClient, userIds: string[]) {
  if (userIds.length === 0) return;
  await lockMics(client.sessionId, userIds);
  for (const userId of userIds) {
    const participant = await updatePresence(client.sessionId, userId, { micOn: false });
    if (participant) await classroomHub.broadcast(client.sessionId, message(client, "participant.updated", { participant }));
  }
  await classroomHub.broadcast(client.sessionId, message(client, "moderation.muted", { userIds }));
  await broadcastState(client);
}

async function stopShare(client: RealtimeClient) {
  await updateStage(client.sessionId, { screenShare: NO_SHARE });
  await clearFrame(client.sessionId);
  lastFrameAt.delete(client.sessionId);
}

export async function moderationRoutes(app: FastifyInstance) {
  // Al entrar (o reconectar) se envía el estado completo y, si hay pantalla compartida, el último cuadro.
  classroomHub.onJoin(async (client) => {
    const state = await getModerationState(client.sessionId);
    classroomHub.send(client, { type: "moderation.state", data: state, sentAt: Date.now() });
    if (!state.screenShare.active) return;
    const frame = await getFrame(client.sessionId);
    if (frame) classroomHub.send(client, { type: "screenshare.frame", data: frame, sentAt: Date.now() });
  });

  // Si el profesor sale mientras comparte, la pantalla compartida termina para todos.
  classroomHub.onLeave(async (client) => {
    if (client.user.id !== client.teacherId) return;
    if (classroomHub.localConnectionsOf(client.sessionId, client.user.id) > 0) return;
    const state = await getModerationState(client.sessionId);
    if (!state.screenShare.active || state.screenShare.presenterId !== client.user.id) return;
    await stopShare(client);
    await logStageEvent(app.log, client.sessionId, "screen_share_stopped", client.user.id);
    await broadcastState(client);
  });

  // ── Micrófonos ──
  classroomHub.on("moderation.mic.lock", async (client, data) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!validTarget(client, parsed.data.userId)) return;
    await muteAndLock(client, [parsed.data.userId]);
  });

  classroomHub.on("moderation.mic.lock_all", async (client) => {
    if (!requireTeacher(client)) return;
    const students = (await listPresence(client.sessionId)).filter((p) => p.id !== client.teacherId).map((p) => p.id);
    await muteAndLock(client, students);
  });

  classroomHub.on("moderation.mic.unlock", async (client, data) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    await unlockMics(client.sessionId, [parsed.data.userId]);
    await broadcastState(client);
  });

  classroomHub.on("moderation.mic.unlock_all", async (client) => {
    if (!requireTeacher(client)) return;
    await unlockMics(client.sessionId, "all");
    await broadcastState(client);
  });

  // ── Expulsión ──
  classroomHub.on("moderation.kick", async (client, data) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const { userId } = parsed.data;
    if (!validTarget(client, userId)) return;

    await markKicked(client.sessionId, userId);
    await unlockMics(client.sessionId, [userId]);
    await markLeft(client.sessionId, userId);
    const kicked = message(client, "moderation.kicked", { userId });
    // Primero se avisa al expulsado por su propia conexión y luego se cierra (1008: sin reintento).
    classroomHub.closeUser(client.sessionId, userId, 1008, "Expulsado por el profesor", kicked);
    await classroomHub.broadcast(client.sessionId, kicked);
  });

  // ── Pizarra ──
  classroomHub.on("moderation.whiteboard.set", async (client, data) => {
    if (!requireTeacher(client)) return;
    const parsed = WhiteboardSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const current = await getModerationState(client.sessionId);
    if (current.whiteboardOpen === parsed.data.open) return broadcastState(client);
    await updateStage(client.sessionId, { whiteboardOpen: parsed.data.open });
    await logStageEvent(app.log, client.sessionId, parsed.data.open ? "whiteboard_opened" : "whiteboard_closed", client.user.id);
    await broadcastState(client);
  });

  // ── Pantalla compartida (cuadros por WebSocket) ──
  classroomHub.on("screenshare.start", async (client) => {
    if (!requireTeacher(client)) return;
    const current = await getModerationState(client.sessionId);
    if (!current.screenShare.active) {
      await clearFrame(client.sessionId);
      await updateStage(client.sessionId, { screenShare: shareBy(client.user) });
      await logStageEvent(app.log, client.sessionId, "screen_share_started", client.user.id);
    }
    await broadcastState(client);
  });

  classroomHub.on("screenshare.stop", async (client) => {
    if (!requireTeacher(client)) return;
    const current = await getModerationState(client.sessionId);
    if (current.screenShare.active) {
      await stopShare(client);
      await logStageEvent(app.log, client.sessionId, "screen_share_stopped", client.user.id);
    }
    await broadcastState(client);
  });

  classroomHub.on("screenshare.frame", async (client, data) => {
    if (!requireTeacher(client)) return;
    const now = Date.now();
    if (now - (lastFrameAt.get(client.sessionId) ?? 0) < MIN_FRAME_INTERVAL_MS) return;
    const parsed = FrameSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const state = await getModerationState(client.sessionId);
    if (!state.screenShare.active || state.screenShare.presenterId !== client.user.id) {
      return classroomHub.sendError(client, "not_sharing", "Inicia la pantalla compartida antes de enviar cuadros.");
    }
    lastFrameAt.set(client.sessionId, now);
    const frame = { ...parsed.data, capturedAt: now };
    await saveFrame(client.sessionId, frame);
    await classroomHub.broadcast(client.sessionId, message(client, "screenshare.frame", frame), client.connectionId);
  });

  app.get<{ Params: Params }>("/:classroomId/moderation", { preHandler: requireUser() }, async (request) => {
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    return { data: await getModerationState(session.id) };
  });
}
