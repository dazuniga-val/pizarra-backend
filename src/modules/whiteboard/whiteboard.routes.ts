import { mobileWhiteboardRoutes } from "./whiteboard.mobile.js";
import { redis } from "../../lib/redis.js";
import { z } from "zod";
import { discardActiveStroke } from "./whiteboard.store.js";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { HttpError, validationError } from "../../lib/http-errors.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient, ServerMessage } from "../../realtime/realtime.types.js";
import { resolveLiveSession } from "../classroom-call/classroom-call.access.js";
import { getPencil, holdsPencil, isBoardModerator } from "./whiteboard.pencil.js";
import {
  ClearSchema,
  PageAddSchema,
  PageRefSchema,
  SaveBoardSchema,
  StrokeAppendedSchema,
  StrokeRefSchema,
  StrokeMoveSchema,
  StrokeSchema,
  StrokeStartedSchema,
  VersionParamsSchema,
  VersionsQuerySchema,
} from "./whiteboard.schemas.js";
import {
  addPage,
  appendPoints,
  beginStroke,
  clearPage,
  commitStroke,
  dropActiveStrokesOf,
  getActiveStroke,
  getPages,
  getStroke,
  listStrokes,
  liveState,
  markDirty,
  putStroke,
  removePage,
  removeStroke,
  saveBoard,
  switchPage,
  updateStroke,
} from "./whiteboard.store.js";
import {
  connectionClosed,
  connectionOpened,
  getVersion,
  listVersions,
  resolveHistorySession,
  snapshotIfDirty,
  startAutosave,
  stopAutosave,
  trackSession,
} from "./whiteboard.versions.js";

/**
 * Módulo Aula - Pizarra (responsable: Leo). Prefijo: /api/classrooms
 *   GET  /:classroomId/whiteboard                       → 200 { data: { strokes, pages, currentPageId, pencil, teacherId } }
 *   POST /:classroomId/whiteboard/save { title?, scope?, pageId? } → 201 { data: { board } } (profesor de la sesión o admin)
 *   GET  /:classroomId/whiteboard/versions?sessionId=   → 200 { data: { session, versions } } (profesor del grupo o admin)
 *   GET  /:classroomId/whiteboard/versions/:versionId   → 200 { data: { version } } (con `content` para reconstruir)
 *
 * Tiempo real (por el WebSocket de la sala, `classroom-call`):
 *   cliente → servidor: whiteboard.stroke.started | appended | ended | removed | restored · whiteboard.cleared
 *                       whiteboard.page.add { title? } | page.switch { pageId } | page.remove { pageId }
 *   servidor → cliente: los mismos eventos de trazo con emisor autenticado y `pageId`
 *                       whiteboard.page.added | page.switched | page.removed { pages, currentPageId, strokes, … }
 *                       whiteboard.state { strokes, pages, currentPageId, pencil, teacherId } al entrar
 * Reglas validadas en servidor: dibuja únicamente quien tenga el lápiz, también profesor/admin (RN-WB-001);
 * cada operación va a la página actual (`page_mismatch` si no); cada quien deshace lo suyo (RN-WB-002);
 * solo profesor/admin limpia (RN-WB-003) y gestiona páginas; límites de tamaño y formato (Zod).
 */
type Params = { classroomId: string };

function message(client: RealtimeClient, type: string, data: unknown): ServerMessage {
  return { type, data, senderId: client.user.id, senderRole: client.user.role, sentAt: Date.now() };
}

async function requirePencil(client: RealtimeClient): Promise<boolean> {
  if (await holdsPencil(client.sessionId, client.teacherId, client.user.id, client.user.role)) return true;
  classroomHub.sendError(client, "pencil_required", "No tienes el lápiz.");
  return false;
}

function requireModerator(client: RealtimeClient, action: string): boolean {
  if (isBoardModerator(client.teacherId, client.user)) return true;
  classroomHub.sendError(client, "forbidden", `Solo el profesor de la clase puede ${action}.`);
  return false;
}

/** Página actual; si el cliente indicó otra, se rechaza (llegó tarde a un cambio de página). */
async function requireCurrentPage(client: RealtimeClient, pageId: string | undefined): Promise<string | null> {
  const { currentPageId } = await getPages(client.sessionId);
  if (pageId && pageId !== currentPageId) {
    classroomHub.sendError(client, "page_mismatch", "La página cambió; el tablero se actualizó.");
    return null;
  }
  return currentPageId;
}

async function changed(sessionId: string) {
  trackSession(sessionId);
  await markDirty(sessionId);
}

function invalid(client: RealtimeClient) {
  classroomHub.sendError(client, "validation", "Evento de pizarrón inválido.");
}

export async function whiteboardRoutes(app: FastifyInstance) {
  await mobileWhiteboardRoutes(app);
  // Conserva el orden de inicio/puntos/final aun mientras Redis responde.
  const pending = new WeakMap<RealtimeClient, Promise<void>>();
  function onBoard(type: string, handler: (client: RealtimeClient, data: unknown) => Promise<void>) {
    classroomHub.on(type, (client, data) => {
      const next = (pending.get(client) ?? Promise.resolve()).then(() => handler(client, data));
      pending.set(client, next.catch(() => {}));
      return next;
    });
  }

  startAutosave(app.log);
  app.addHook("onClose", async () => stopAutosave(app.log));

  classroomHub.onJoin(async (client) => {
    connectionOpened(client.sessionId);
    const [state, pencil] = await Promise.all([liveState(client.sessionId), getPencil(client.sessionId, client.teacherId)]);
    classroomHub.send(client, {
      type: "whiteboard.state",
      data: { ...state, pencil, teacherId: client.teacherId },
      sentAt: Date.now(),
    });
    const style = await redis.get(`whiteboard:${client.sessionId}:style`);
    classroomHub.send(client, { type: "whiteboard.style", data: { style: style ?? "white" }, sentAt: Date.now() });
  });

  onBoard("whiteboard.style.set", async (client, data) => {
    if (!requireModerator(client, "cambiar el estilo del pizarrón")) return;
    const parsed = z.object({ style: z.enum(["white", "chalk", "black", "cream"]) }).strict().safeParse(data);
    if (!parsed.success) return invalid(client);
    await redis.set(`whiteboard:${client.sessionId}:style`, parsed.data.style, "EX", 86400);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.style", parsed.data));
  });
  onBoard("whiteboard.style.get", async (client) => {
    const style = await redis.get(`whiteboard:${client.sessionId}:style`);
    classroomHub.send(client, { type: "whiteboard.style", data: { style: style ?? "white" }, sentAt: Date.now() });
  });

  // Si el autor se desconecta a mitad de un trazo, los demás lo descartan. Si era el último, se guarda una versión.
  classroomHub.onLeave(async (client) => {
    const last = connectionClosed(client.sessionId);
    if (classroomHub.localConnectionsOf(client.sessionId, client.user.id) === 0) {
      for (const strokeId of dropActiveStrokesOf(client.sessionId, client.user.id)) {
        await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.removed", { strokeId }));
      }
    }
    if (last) await snapshotIfDirty(client.sessionId, "leave");
  });

  onBoard("whiteboard.stroke.started", async (client, data) => {
    const parsed = StrokeStartedSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!(await requirePencil(client))) return;
    const pageId = await requireCurrentPage(client, parsed.data.pageId);
    if (!pageId) return;
    // El autor lo determina la sesión, no el cliente.
    const stroke = { ...parsed.data.stroke, authorId: client.user.id };
    if (await getStroke(client.sessionId, pageId, stroke.id)) return;
    if (!beginStroke(client.sessionId, pageId, stroke)) return;
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.started", { stroke, pageId }), client.connectionId);
  });

  onBoard("whiteboard.stroke.appended", async (client, data) => {
    const parsed = StrokeAppendedSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const active = getActiveStroke(client.sessionId, parsed.data.strokeId);
    if (!active || active.stroke.authorId !== client.user.id) return;
    if (await getStroke(client.sessionId, active.pageId, parsed.data.strokeId)) {
      discardActiveStroke(client.sessionId, parsed.data.strokeId, client.user.id); return;
    }
    if (parsed.data.pageId && parsed.data.pageId !== active.pageId) return;
    if (!(await requirePencil(client))) return;
    appendPoints(active.stroke, parsed.data.points);
    const { strokeId, points } = parsed.data;
    await classroomHub.broadcast(
      client.sessionId,
      message(client, "whiteboard.stroke.appended", { strokeId, points, pageId: active.pageId }),
      client.connectionId,
    );
  });

  onBoard("whiteboard.stroke.ended", async (client, data) => {
    const parsed = StrokeRefSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const active = getActiveStroke(client.sessionId, parsed.data.strokeId);
    if (!active || active.stroke.authorId !== client.user.id) return;
    if (await getStroke(client.sessionId, active.pageId, parsed.data.strokeId)) {
      discardActiveStroke(client.sessionId, parsed.data.strokeId, client.user.id); return;
    }
    if (!(await requirePencil(client))) {
      discardActiveStroke(client.sessionId, parsed.data.strokeId, client.user.id);
      await classroomHub.broadcast(client.sessionId, message(client,"whiteboard.stroke.removed",{strokeId:parsed.data.strokeId,pageId:active.pageId}));
      return;
    }
    await commitStroke(client.sessionId, parsed.data.strokeId);
    await changed(client.sessionId);
    await classroomHub.broadcast(
      client.sessionId,
      message(client, "whiteboard.stroke.ended", { strokeId: parsed.data.strokeId, pageId: active.pageId }),
      client.connectionId,
    );
  });

  onBoard("whiteboard.stroke.move", async (client, data) => {
    const parsed = StrokeMoveSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!(await requirePencil(client))) return;
    const pageId = await requireCurrentPage(client, parsed.data.pageId);
    if (!pageId) return;
    const stroke = await getStroke(client.sessionId, pageId, parsed.data.strokeId);
    if (!stroke || !["line", "rectangle", "ellipse", "text"].includes(stroke.tool) || stroke.points.length === 0) return;
    if (stroke.authorId !== client.user.id && !isBoardModerator(client.teacherId, client.user)) return;
    const dx = parsed.data.position.x - stroke.points[0]!.x;
    const dy = parsed.data.position.y - stroke.points[0]!.y;
    const moved = StrokeSchema.safeParse({ ...stroke, points: stroke.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) });
    if (!moved.success) return invalid(client);
    if (!(await updateStroke(client.sessionId, pageId, moved.data))) return;
    await changed(client.sessionId);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.stroke.moved", { stroke: moved.data, pageId }));
  });

  onBoard("whiteboard.stroke.removed", async (client, data) => {
    const parsed = StrokeRefSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    const pageId = await requireCurrentPage(client, parsed.data.pageId);
    if (!pageId) return;
    const stroke = await getStroke(client.sessionId, pageId, parsed.data.strokeId);
    if (!stroke || stroke.authorId !== client.user.id) return;
    if (!(await requirePencil(client))) return;
    await removeStroke(client.sessionId, pageId, stroke.id);
    await changed(client.sessionId);
    await classroomHub.broadcast(
      client.sessionId,
      message(client, "whiteboard.stroke.removed", { strokeId: stroke.id, pageId }),
      client.connectionId,
    );
  });

  onBoard("whiteboard.stroke.restored", async (client, data) => {
    const parsed = StrokeStartedSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (parsed.data.stroke.authorId !== client.user.id) return;
    if (!(await requirePencil(client))) return;
    const pageId = await requireCurrentPage(client, parsed.data.pageId);
    if (!pageId) return;
    if (!(await putStroke(client.sessionId, pageId, parsed.data.stroke))) return;
    await changed(client.sessionId);
    await classroomHub.broadcast(
      client.sessionId,
      message(client, "whiteboard.stroke.restored", { stroke: parsed.data.stroke, pageId }),
      client.connectionId,
    );
  });

  onBoard("whiteboard.cleared", async (client, data) => {
    const parsed = ClearSchema.safeParse(data ?? {});
    if (!parsed.success) return invalid(client);
    if (!requireModerator(client, "limpiar el pizarrón")) return;
    if (!(await requirePencil(client))) return;
    const pageId = await requireCurrentPage(client, parsed.data.pageId);
    if (!pageId) return;
    await clearPage(client.sessionId, pageId);
    await changed(client.sessionId);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.cleared", { pageId }), client.connectionId);
  });

  // ── Páginas (solo profesor de la sesión o admin; se difunde a TODA la sala, emisor incluido) ──

  onBoard("whiteboard.page.add", async (client, data) => {
    const parsed = PageAddSchema.safeParse(data ?? {});
    if (!parsed.success) return invalid(client);
    if (!requireModerator(client, "agregar páginas")) return;
    const result = await addPage(client.sessionId, parsed.data.title);
    if (!result) return classroomHub.sendError(client, "page_limit", "Se alcanzó el máximo de páginas.");
    await changed(client.sessionId);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.page.added", { page: result.page, ...result.state, strokes: [] }));
  });

  onBoard("whiteboard.page.switch", async (client, data) => {
    const parsed = PageRefSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!requireModerator(client, "cambiar de página")) return;
    const state = await switchPage(client.sessionId, parsed.data.pageId);
    if (!state) return classroomHub.sendError(client, "page_not_found", "La página no existe.");
    await changed(client.sessionId);
    const strokes = await listStrokes(client.sessionId, state.currentPageId);
    await classroomHub.broadcast(client.sessionId, message(client, "whiteboard.page.switched", { ...state, strokes }));
  });

  onBoard("whiteboard.page.remove", async (client, data) => {
    const parsed = PageRefSchema.safeParse(data);
    if (!parsed.success) return invalid(client);
    if (!requireModerator(client, "borrar páginas")) return;
    const state = await removePage(client.sessionId, parsed.data.pageId);
    if (state === "last") return classroomHub.sendError(client, "page_last", "No se puede borrar la única página.");
    if (!state) return classroomHub.sendError(client, "page_not_found", "La página no existe.");
    await changed(client.sessionId);
    const strokes = await listStrokes(client.sessionId, state.currentPageId);
    await classroomHub.broadcast(
      client.sessionId,
      message(client, "whiteboard.page.removed", { pageId: parsed.data.pageId, ...state, strokes }),
    );
  });

  // ── REST ──

  app.get<{ Params: Params }>("/:classroomId/whiteboard", { preHandler: requireUser() }, async (request) => {
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    const teacherId = session.teacher?.id ?? null;
    const [state, pencil] = await Promise.all([liveState(session.id), getPencil(session.id, teacherId)]);
    return { data: { ...state, pencil, teacherId } };
  });

  app.post<{ Params: Params }>("/:classroomId/whiteboard/save", { preHandler: requireUser("profesor", "admin") }, async (request, reply) => {
    const user = request.user!;
    const session = await resolveLiveSession(request.params.classroomId, user);
    if (user.role !== "admin" && session.teacher?.id !== user.id) {
      throw new HttpError(403, "forbidden", "Solo el profesor de la clase puede guardar el pizarrón.");
    }
    const parsed = SaveBoardSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError({ title: ["Datos inválidos: título de 1 a 150 caracteres, scope all|page."] });

    const pages = await getPages(session.id);
    let pageId: string | undefined;
    if (parsed.data.scope === "page") {
      pageId = parsed.data.pageId ?? pages.currentPageId;
      if (!pages.pages.some((p) => p.id === pageId)) throw validationError({ pageId: ["La página no existe."] });
    }
    const pageTitle = pageId ? ` · ${pages.pages.find((p) => p.id === pageId)!.title}` : "";
    const title = parsed.data.title ?? `${session.title} — ${new Date().toISOString().slice(0, 10)}${pageTitle}`;
    const board = await saveBoard({ sessionId: session.id, title, createdById: user.id, pageId });
    return reply.status(201).send({ data: { board } });
  });

  app.get<{ Params: Params; Querystring: { sessionId?: string } }>(
    "/:classroomId/whiteboard/versions",
    { preHandler: requireUser("profesor", "admin") },
    async (request) => {
      const query = VersionsQuerySchema.safeParse(request.query ?? {});
      if (!query.success) throw validationError({ sessionId: ["Sesión inválida."] });
      const session = await resolveHistorySession(request.params.classroomId, request.user!, query.data.sessionId);
      return {
        data: {
          session: {
            id: session.id,
            title: session.scheduledClass.title,
            startedAt: session.startedAt.toISOString(),
            endedAt: session.endedAt?.toISOString() ?? null,
          },
          versions: await listVersions(session.id),
        },
      };
    },
  );

  app.get<{ Params: Params & { versionId: string } }>(
    "/:classroomId/whiteboard/versions/:versionId",
    { preHandler: requireUser("profesor", "admin") },
    async (request) => {
      const params = VersionParamsSchema.safeParse(request.params);
      if (!params.success) throw new HttpError(404, "not_found", "La versión no existe.");
      const version = await getVersion(params.data.versionId);
      // Comprueba que la versión es de una sesión de esta aula y que el usuario puede verla.
      await resolveHistorySession(request.params.classroomId, request.user!, version.sessionId);
      return { data: { version } };
    },
  );
}
