import { mobileWhiteboardRoutes } from "./whiteboard.mobile.js";
import { discardActiveStroke } from "./whiteboard.store.js";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { HttpError, validationError } from "../../lib/http-errors.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient, ServerMessage } from "../../realtime/realtime.types.js";
import { resolveLiveSession } from "../classroom-call/classroom-call.access.js";
import { getPencil, holdsPencil } from "./whiteboard.pencil.js";
import {
  BOARD_SIZE,
  SaveBoardSchema,
  StrokeAppendedSchema,
  StrokeRefSchema,
  StrokeStartedSchema,
} from "./whiteboard.schemas.js";
import {
  appendPoints,
  beginStroke,
  clearBoard,
  commitStroke,
  dropActiveStrokesOf,
  getActiveStroke,
  getStroke,
  listStrokes,
  putStroke,
  removeStroke,
  saveBoard,
} from "./whiteboard.store.js";

/**
 * Módulo Aula - Pizarra (responsable: Leo). Prefijo: /api/classrooms
 *   GET  /:classroomId/whiteboard       → 200 { data: { strokes, pencil } }   (recuperación por HTTP)
 *   POST /:classroomId/whiteboard/save  → 201 { data: { board } }             (solo el profesor de la sesión o admin)
 *
 * Tiempo real (por el WebSocket de la sala, `classroom-call`):
 *   cliente → servidor: whiteboard.stroke.started | appended | ended | removed | restored · whiteboard.cleared
 *   servidor → cliente: los mismos eventos con emisor autenticado · whiteboard.state { strokes, pencil } al entrar
 * Reglas validadas en servidor: solo dibuja quien tiene el lápiz (RN-WB-001); cada quien deshace lo suyo
 * (RN-WB-002); solo el profesor limpia (RN-WB-003); límites de tamaño y formato (Zod).
 */
type Params = { classroomId: string };

function message(client: RealtimeClient, type: string, data: unknown): ServerMessage {
  return { type, data, senderId: client.user.id, senderRole: client.user.role, sentAt: Date.now() };
}

async function requirePencil(client: RealtimeClient): Promise<boolean> {
  if (await holdsPencil(client.sessionId, client.teacherId, client.user.id)) return true;
  classroomHub.sendError(client, "pencil_required", "No tienes el lápiz.");
  return false;
}

function invalid(client: RealtimeClient) {
  classroomHub.sendError(client, "validation", "Evento de pizarrón inválido.");
}

export async function whiteboardRoutes(app: FastifyInstance) {
  await mobileWhiteboardRoutes(app);
  // El hub puede entregar mensajes consecutivos mientras el anterior espera Redis.
  // Serializar por conexión evita perder puntos/end que adelanten a started.
  const pending = new WeakMap<RealtimeClient, Promise<void>>();
  function onBoard(type: string, handler: (client: RealtimeClient, data: unknown) => Promise<void>) {
    classroomHub.on(type, (client, data) => {
      const next = (pending.get(client) ?? Promise.resolve()).then(() => handler(client, data));
      pending.set(client, next.catch(() => {}));
      return next;
    });
  }

  classroomHub.onJoin(async (client) => {
    const [strokes, pencil] = await Promise.all([listStrokes(client.sessionId), getPencil(client.sessionId, client.teacherId)]);
    classroomHub.send(client, { type: "whiteboard.state", data: { strokes, pencil }, sentAt: Date.now() });
  });

  // Si el autor se desconecta a mitad de un trazo, los demás lo descartan.
  classroomHub.onLeave(async (client) => {
    if (classroomHub.localConnectionsOf(client.sessionId, client.user.id) > 0) return;
    for (const strokeId of dropActiveStrokesOf(client.sessionId, client.user.id)) {
      if (await getStroke(client.sessionId, strokeId)) continue;
      await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.removed", { strokeId }));
    }
  });

  onBoard("whiteboard.stroke.started", async (client, data) => {
    const parsed = StrokeStartedSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!(await requirePencil(client))) return;
    // El autor lo determina la sesión, no el cliente.
    const stroke = { ...parsed.data.stroke, authorId: client.user.id };
    if (await getStroke(client.sessionId, stroke.id)) return;
    if (!beginStroke(client.sessionId, stroke)) return;
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.started", { stroke }), client.connectionId);
  });

  onBoard("whiteboard.stroke.appended", async (client, data) => {
    const parsed = StrokeAppendedSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (await getStroke(client.sessionId, parsed.data.strokeId)) return;
    const stroke = getActiveStroke(client.sessionId, parsed.data.strokeId);
    if (!stroke || stroke.authorId !== client.user.id) return;
    if (!(await requirePencil(client))) return;
    appendPoints(stroke, parsed.data.points);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.appended", parsed.data), client.connectionId);
  });

  onBoard("whiteboard.stroke.ended", async (client, data) => {
    const parsed = StrokeRefSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (await getStroke(client.sessionId, parsed.data.strokeId)) {
      discardActiveStroke(client.sessionId, parsed.data.strokeId, client.user.id); return;
    }
    const active = getActiveStroke(client.sessionId, parsed.data.strokeId);
    if (!active || active.authorId !== client.user.id) return;
    await commitStroke(client.sessionId, parsed.data.strokeId);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.ended", parsed.data), client.connectionId);
  });

  onBoard("whiteboard.stroke.removed", async (client, data) => {
    const parsed = StrokeRefSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const stroke = await getStroke(client.sessionId, parsed.data.strokeId);
    if (!stroke || stroke.authorId !== client.user.id) return;
    if (!(await requirePencil(client))) return;
    await removeStroke(client.sessionId, stroke.id);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.removed", parsed.data), client.connectionId);
  });

  onBoard("whiteboard.stroke.restored", async (client, data) => {
    const parsed = StrokeStartedSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (parsed.data.stroke.authorId !== client.user.id) return;
    if (!(await requirePencil(client))) return;
    if (!(await putStroke(client.sessionId, parsed.data.stroke))) return;
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.restored", parsed.data), client.connectionId);
  });

  onBoard("whiteboard.cleared", async (client) => {
    if (client.user.role !== "profesor") {
      return classroomHub.sendError(client, "forbidden", "Solo el profesor puede limpiar el pizarrón.");
    }
    await clearBoard(client.sessionId);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.cleared", {}), client.connectionId);
  });

  app.get<{ Params: Params }>("/:classroomId/whiteboard", { preHandler: requireUser() }, async (request) => {
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    const [strokes, pencil] = await Promise.all([listStrokes(session.id), getPencil(session.id, session.teacher?.id ?? null)]);
    return { data: { strokes, pencil } };
  });

  app.post<{ Params: Params }>("/:classroomId/whiteboard/save", { preHandler: requireUser("profesor", "admin") }, async (request, reply) => {
    const user = request.user!;
    const session = await resolveLiveSession(request.params.classroomId, user);
    if (user.role !== "admin" && session.teacher?.id !== user.id) {
      throw new HttpError(403, "forbidden", "Solo el profesor de la clase puede guardar el pizarrón.");
    }
    const parsed = SaveBoardSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError({ title: ["Título inválido (1 a 150 caracteres)."] });

    const title = parsed.data.title ?? `${session.title} — ${new Date().toISOString().slice(0, 10)}`;
    const board = await saveBoard({ sessionId: session.id, title, createdById: user.id, board: BOARD_SIZE });
    return reply.status(201).send({ data: { board } });
  });
}
