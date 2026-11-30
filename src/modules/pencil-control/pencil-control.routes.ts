import type { FastifyInstance } from "fastify";
import { requireUser, type AuthUser } from "../../auth/session.js";
import { HttpError, validationError } from "../../lib/http-errors.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { RealtimeClient } from "../../realtime/realtime.types.js";
import { resolveLiveSession } from "../classroom-call/classroom-call.access.js";
import { GrantSchema, QueueDismissSchema } from "./pencil-control.schemas.js";
import {
  PencilError,
  dismissRequest,
  getSnapshot,
  grantPencil,
  isSessionTeacher,
  releaseOnDisconnect,
  releasePencil,
  renewPencil,
  requestPencil,
  revokePencil,
  startPencilSweeper,
  stopPencilSweeper,
  takePencil,
  type PencilActor,
  type PencilContext,
} from "./pencil-control.service.js";

/**
 * Módulo Aula - Control del lápiz (responsable: Elias). Prefijo: /api/classrooms
 *   GET    /:classroomId/pencil                  → 200 { data: { pencil, queue } }
 *   POST   /:classroomId/pencil/request          → 200 { data: { queue } }
 *   POST   /:classroomId/pencil/take             → 200 { data: { pencil } }   409 pencil_busy
 *   POST   /:classroomId/pencil/release          → 200 { data: { pencil } }   409 pencil_not_holder
 *   POST   /:classroomId/pencil/renew            → 200 { data: { pencil } }   409 pencil_not_holder
 *   POST   /:classroomId/pencil/grant { userId } → 200 { data: { pencil } }   403 pencil_forbidden · 422
 *   POST   /:classroomId/pencil/revoke           → 200 { data: { pencil } }   403 pencil_forbidden
 *   DELETE /:classroomId/pencil/queue/:userId    → 200 { data: { queue } }    403 pencil_forbidden
 *
 * Tiempo real (WebSocket de la sala, classroom-call):
 *   cliente → servidor: pencil.request · pencil.take · pencil.release · pencil.renew · pencil.grant { userId }
 *                       pencil.revoke · pencil.queue.dismiss { userId }
 *   servidor → sala:    pencil.changed { holderId, holderName, expiresAt } · pencil.queue.changed { queue }
 *   servidor → emisor:  pencil.renewed { holderId, holderName, expiresAt } · error { code: pencil_busy | pencil_forbidden | pencil_not_holder | pencil_invalid }
 */
type Params = { classroomId: string };

const HTTP_STATUS: Record<PencilError["code"], number> = {
  pencil_busy: 409,
  pencil_not_holder: 409,
  pencil_forbidden: 403,
  pencil_invalid: 422,
};

function toHttp(error: unknown): never {
  if (error instanceof PencilError) throw new HttpError(HTTP_STATUS[error.code], error.code, error.message);
  throw error;
}

async function restContext(classroomId: string, user: AuthUser): Promise<{ ctx: PencilContext; actor: PencilActor }> {
  const session = await resolveLiveSession(classroomId, user);
  return { ctx: { sessionId: session.id, teacherId: session.teacher?.id ?? null }, actor: { id: user.id, name: user.name, role: user.role } };
}

const wsContext = (client: RealtimeClient): PencilContext => ({ sessionId: client.sessionId, teacherId: client.teacherId });

/** Envuelve un manejador WS: los errores de dominio se devuelven al emisor. */
function ws(handler: (client: RealtimeClient, data: unknown) => Promise<void>) {
  return async (client: RealtimeClient, data: unknown) => {
    try {
      await handler(client, data);
    } catch (error) {
      if (error instanceof PencilError) return classroomHub.sendError(client, error.code, error.message);
      throw error;
    }
  };
}

function userIdFrom(data: unknown, schema: typeof GrantSchema): string {
  const parsed = schema.safeParse(data ?? {});
  if (!parsed.success) throw new PencilError("pencil_invalid", "Usuario inválido.");
  return parsed.data.userId;
}

export async function pencilControlRoutes(app: FastifyInstance) {
  startPencilSweeper();
  app.addHook("onClose", async () => stopPencilSweeper());

  // ── WebSocket ──
  classroomHub.on("pencil.request", ws(async (client) => void (await requestPencil(wsContext(client), client.user))));
  classroomHub.on("pencil.take", ws(async (client) => void (await takePencil(wsContext(client), client.user))));
  classroomHub.on("pencil.release", ws(async (client) => void (await releasePencil(wsContext(client), client.user))));
  classroomHub.on(
    "pencil.renew",
    ws(async (client) => {
      const pencil = await renewPencil(wsContext(client), client.user);
      classroomHub.send(client, { type: "pencil.renewed", data: pencil, sentAt: Date.now() });
    }),
  );
  classroomHub.on(
    "pencil.grant",
    ws(async (client, data) => void (await grantPencil(wsContext(client), client.user, userIdFrom(data, GrantSchema)))),
  );
  classroomHub.on("pencil.revoke", ws(async (client) => void (await revokePencil(wsContext(client), client.user))));
  classroomHub.on(
    "pencil.queue.dismiss",
    ws(async (client, data) => void (await dismissRequest(wsContext(client), client.user, userIdFrom(data, QueueDismissSchema)))),
  );

  // Al entrar, el cliente recibe el estado del lápiz y la cola que le corresponde.
  classroomHub.onJoin(async (client) => {
    const { pencil, queue } = await getSnapshot(wsContext(client), client.user);
    classroomHub.send(client, { type: "pencil.changed", data: { ...pencil, expiresAt: pencil.expiresAt ?? null }, sentAt: Date.now() });
    classroomHub.send(client, { type: "pencil.queue.changed", data: { queue }, sentAt: Date.now() });
  });

  // Si el poseedor se va (sin más pestañas en esta instancia), el lápiz se suelta.
  classroomHub.onLeave(async (client) => {
    if (classroomHub.localConnectionsOf(client.sessionId, client.user.id) > 0) return;
    await releaseOnDisconnect(wsContext(client), client.user);
  });

  // ── REST (app móvil) ──
  app.get<{ Params: Params }>("/:classroomId/pencil", { preHandler: requireUser() }, async (request) => {
    const { ctx, actor } = await restContext(request.params.classroomId, request.user!);
    return { data: await getSnapshot(ctx, actor) };
  });

  app.post<{ Params: Params }>("/:classroomId/pencil/request", { preHandler: requireUser() }, async (request) => {
    const { ctx, actor } = await restContext(request.params.classroomId, request.user!);
    const queue = await requestPencil(ctx, actor).catch(toHttp);
    return { data: { queue: queue.filter((entry) => entry.userId === actor.id) } };
  });

  const simple = { take: takePencil, release: releasePencil, renew: renewPencil, revoke: revokePencil } as const;
  for (const [action, command] of Object.entries(simple)) {
    app.post<{ Params: Params }>(`/:classroomId/pencil/${action}`, { preHandler: requireUser() }, async (request) => {
      const { ctx, actor } = await restContext(request.params.classroomId, request.user!);
      return { data: { pencil: await command(ctx, actor).catch(toHttp) } };
    });
  }

  app.post<{ Params: Params }>("/:classroomId/pencil/grant", { preHandler: requireUser() }, async (request) => {
    const parsed = GrantSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError({ userId: ["Usuario inválido."] });
    const { ctx, actor } = await restContext(request.params.classroomId, request.user!);
    return { data: { pencil: await grantPencil(ctx, actor, parsed.data.userId).catch(toHttp) } };
  });

  app.delete<{ Params: Params & { userId: string } }>(
    "/:classroomId/pencil/queue/:userId",
    { preHandler: requireUser() },
    async (request) => {
      const parsed = QueueDismissSchema.safeParse({ userId: request.params.userId });
      if (!parsed.success) throw validationError({ userId: ["Usuario inválido."] });
      const { ctx, actor } = await restContext(request.params.classroomId, request.user!);
      const queue = await dismissRequest(ctx, actor, parsed.data.userId).catch(toHttp);
      return { data: { queue: isSessionTeacher(ctx, actor) ? queue : queue.filter((entry) => entry.userId === actor.id) } };
    },
  );
}
