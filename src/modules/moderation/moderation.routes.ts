import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient, ServerMessage } from "../../realtime/realtime.types.js";
import { isCallAuthority, resolveLiveSession } from "../classroom-call/classroom-call.access.js";
import { listPresence, markLeft, updatePresence } from "../classroom-call/classroom-call.service.js";
import { logStageEvent } from "./moderation.events.js";
import {
  getFrame,
  getModerationState,
  grantFloor,
  hasFloor,
  isMicLocked,
  lockMics,
  markKicked,
  revokeFloor,
  saveFrame,
  setHand,
  setMicRequest,
  unlockMics,
  updateStage,
} from "./moderation.store.js";
import { lastFrameAt, startScreenShare, stopScreenShare } from "./moderation.share.js";
import { removeFromMediaRoom, setMediaMicPermission } from "../media/media.service.js";
import { FrameSchema, MIN_FRAME_INTERVAL_MS, TargetSchema, WhiteboardSchema } from "./moderation.types.js";

/**
 * Módulo Aula - Moderación (responsable: Dani). Prefijo: /api/classrooms
 *   GET /:classroomId/moderation → 200 { data: ModerationState }  (recuperación por HTTP)
 *
 * AUTORIDAD = profesor de la sesión O admin (`isCallAuthority`). Solo la autoridad envía estos eventos;
 * nunca necesita levantar la mano ni pedir permiso y no puede ser moderada.
 *
 * Política de palabra: los alumnos entran con el micrófono BLOQUEADO (también en LiveKit). Levantan la mano
 * (`participant.update { handRaised: true }`) → la autoridad da la palabra → micrófono desbloqueado.
 *   moderation.floor.grant { userId }   da la palabra (alias: moderation.mic.unlock)
 *   moderation.floor.revoke { userId }  retira la palabra, silencia y bloquea (alias: moderation.mic.lock)
 *   moderation.mic.lock_all             retira la palabra a todos los alumnos
 *   moderation.mic.unlock_all           da la palabra a todos los alumnos conectados
 *   moderation.hand.lower { userId }    baja la mano de un alumno sin darle la palabra
 *   moderation.kick { userId }          expulsa y bloquea el reingreso a la sesión
 *   moderation.whiteboard.set { open }  abre o cierra la pizarra
 *   screenshare.start · screenshare.stop · screenshare.frame { data, width, height }
 * Servidor → clientes: moderation.state (estado completo: lockedMics, floor, handQueue…) · moderation.muted { userIds }
 *   · moderation.floor { userId, granted } · moderation.kicked { userId } · screenshare.frame · participant.updated
 * Cada bloqueo/desbloqueo se aplica también en el SFU (`setMediaMicPermission` → RoomService.updateParticipant).
 */
type Params = { classroomId: string };

function message(client: RealtimeClient, type: string, data: unknown): ServerMessage {
  return { type, data, senderId: client.user.id, senderRole: client.user.role, sentAt: Date.now() };
}

/** RN-MOD-001: solo la autoridad (profesor de la sesión o admin) modera. */
function requireTeacher(client: RealtimeClient): boolean {
  if (isCallAuthority(client.user, client.teacherId)) return true;
  classroomHub.sendError(client, "forbidden", "Solo el profesor de la clase o un administrador puede usar la moderación.");
  return false;
}

/** ¿El usuario es autoridad en esta sesión? (profesor de la sesión o presencia con rol admin). */
async function isAuthorityUser(client: RealtimeClient, userId: string): Promise<boolean> {
  if (userId === client.teacherId) return true;
  const present = (await listPresence(client.sessionId)).find((p) => p.id === userId);
  return present ? isCallAuthority(present, client.teacherId) : false;
}

/** No se modera a uno mismo, al profesor ni a un admin. */
async function validTarget(client: RealtimeClient, userId: string): Promise<boolean> {
  if (userId !== client.user.id && !(await isAuthorityUser(client, userId))) return true;
  classroomHub.sendError(client, "invalid_target", "No puedes aplicar esta acción al profesor ni a un administrador.");
  return false;
}

function invalid(client: RealtimeClient) {
  classroomHub.sendError(client, "validation", "Acción de moderación inválida.");
}

async function broadcastState(client: RealtimeClient) {
  const state = await getModerationState(client.sessionId);
  await classroomHub.broadcast(client.sessionId, message(client, "moderation.state", state));
}

/** Alumnos conectados (todo el que no es autoridad). */
async function students(client: RealtimeClient): Promise<string[]> {
  return (await listPresence(client.sessionId)).filter((p) => !isCallAuthority(p, client.teacherId)).map((p) => p.id);
}

export async function moderationRoutes(app: FastifyInstance) {
  async function revoke(client: RealtimeClient, userIds: string[]) {
    if (userIds.length === 0) return broadcastState(client);
    await revokeFloor(client.sessionId, userIds);
    for (const userId of userIds) {
      const participant = await updatePresence(client.sessionId, userId, { micOn: false });
      if (participant) await classroomHub.broadcast(client.sessionId, message(client, "participant.updated", { participant }));
      await setMediaMicPermission(app.log, client.sessionId, userId, false);
      await classroomHub.broadcast(client.sessionId, message(client, "moderation.floor", { userId, granted: false }));
    }
    await classroomHub.broadcast(client.sessionId, message(client, "moderation.muted", { userIds }));
    await broadcastState(client);
  }

  async function grant(client: RealtimeClient, userIds: string[]) {
    if (userIds.length === 0) return broadcastState(client);
    await grantFloor(client.sessionId, userIds);
    for (const userId of userIds) {
      const participant = await updatePresence(client.sessionId, userId, { handRaised: false });
      if (participant) await classroomHub.broadcast(client.sessionId, message(client, "participant.updated", { participant }));
      await setMediaMicPermission(app.log, client.sessionId, userId, true);
      await classroomHub.broadcast(client.sessionId, message(client, "moderation.floor", { userId, granted: true }));
    }
    await broadcastState(client);
  }

  // Al entrar (o reconectar): los alumnos sin la palabra quedan bloqueados; se envía el estado completo
  // y, si hay pantalla compartida, el último cuadro.
  classroomHub.onJoin(async (client) => {
    if (isCallAuthority(client.user, client.teacherId)) {
      await unlockMics(client.sessionId, [client.user.id]);
    } else if (!(await hasFloor(client.sessionId, client.user.id)) && !(await isMicLocked(client.sessionId, client.user.id))) {
      await lockMics(client.sessionId, [client.user.id]);
      await broadcastState(client);
    }
    const state = await getModerationState(client.sessionId);
    classroomHub.send(client, { type: "moderation.state", data: state, sentAt: Date.now() });
    if (!state.screenShare.active) return;
    const frame = await getFrame(client.sessionId);
    if (frame) classroomHub.send(client, { type: "screenshare.frame", data: frame, sentAt: Date.now() });
  });

  // Si quien presenta sale (última conexión), la pantalla compartida termina para todos.
  classroomHub.onLeave(async (client) => {
    if (classroomHub.localConnectionsOf(client.sessionId, client.user.id) > 0) return;
    await setMicRequest(client.sessionId, client.user.id, false);
    await broadcastState(client);
    const state = await getModerationState(client.sessionId);
    if (!state.screenShare.active || state.screenShare.presenterId !== client.user.id) return;
    await stopScreenShare(app.log, client.sessionId, client.user);
  });

  // ── Palabra y micrófonos ──
  classroomHub.on("moderation.mic.request", async (client, data) => {
    const requested = (data as { requested?: unknown } | null)?.requested;
    if (typeof requested !== "boolean" || isCallAuthority(client.user, client.teacherId)) return invalid(client);
    if (requested && await hasFloor(client.sessionId, client.user.id)) return;
    await setMicRequest(client.sessionId, client.user.id, requested);
    await broadcastState(client);
  });
  classroomHub.on("moderation.mic.dismiss", async (client, data) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    await setMicRequest(client.sessionId, parsed.data.userId, false);
    await broadcastState(client);
  });
  const onRevoke = async (client: RealtimeClient, data: unknown) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!(await validTarget(client, parsed.data.userId))) return;
    await revoke(client, [parsed.data.userId]);
  };
  const onGrant = async (client: RealtimeClient, data: unknown) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!(await validTarget(client, parsed.data.userId))) return;
    await grant(client, [parsed.data.userId]);
  };
  classroomHub.on("moderation.floor.revoke", onRevoke);
  classroomHub.on("moderation.mic.lock", onRevoke);
  classroomHub.on("moderation.floor.grant", onGrant);
  classroomHub.on("moderation.mic.unlock", onGrant);

  classroomHub.on("moderation.mic.lock_all", async (client) => {
    if (!requireTeacher(client)) return;
    await revoke(client, await students(client));
  });

  classroomHub.on("moderation.mic.unlock_all", async (client) => {
    if (!requireTeacher(client)) return;
    await grant(client, await students(client));
  });

  classroomHub.on("moderation.hand.lower", async (client, data) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    await setHand(client.sessionId, parsed.data.userId, false);
    const participant = await updatePresence(client.sessionId, parsed.data.userId, { handRaised: false });
    if (participant) await classroomHub.broadcast(client.sessionId, message(client, "participant.updated", { participant }));
    await broadcastState(client);
  });

  // ── Expulsión ──
  classroomHub.on("moderation.kick", async (client, data) => {
    if (!requireTeacher(client)) return;
    const parsed = TargetSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const { userId } = parsed.data;
    if (!(await validTarget(client, userId))) return;

    await markKicked(client.sessionId, userId);
    await revokeFloor(client.sessionId, [userId]);
    await setHand(client.sessionId, userId, false);
    await markLeft(client.sessionId, userId);
    const kicked = message(client, "moderation.kicked", { userId });
    // Primero se avisa al expulsado por su propia conexión y luego se cierra (1008: sin reintento).
    classroomHub.closeUser(client.sessionId, userId, 1008, "Expulsado por el profesor", kicked);
    await classroomHub.broadcast(client.sessionId, kicked);
    // También se le retira de la sala de audio/video (LiveKit); su token no se renueva por assertNotKicked.
    void removeFromMediaRoom(app.log, client.sessionId, userId);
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
    await startScreenShare(app.log, client.sessionId, client.user);
  });

  classroomHub.on("screenshare.stop", async (client) => {
    if (!requireTeacher(client)) return;
    await stopScreenShare(app.log, client.sessionId, client.user);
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
