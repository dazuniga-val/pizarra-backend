import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { requireUser } from "../../auth/session.js";
import { validationError } from "../../lib/http-errors.js";
import {
  cancelClass,
  closeClass,
  createClass,
  getClass,
  listBoards,
  listClasses,
  openClass,
  updateClass,
} from "./classes.service.js";
import { CreateClassSchema, ListQuerySchema, UpdateClassSchema } from "./classes.types.js";
import { JoinClassSchema, joinClassByCode } from "./classes.join.js";

/**
 * Módulo Clases (responsable: Uriel). Prefijo: /api/classes
 *   GET   /              ?from&to&groupId → { data: { classes } }  (profesor: las suyas · admin: todas · alumno: sus grupos)
 *   POST  /              { title, groupId, classroomId?, scheduledStart, scheduledEnd, accessMode } → 201 { data: { class } }
 *   POST  /join          { code } → { data: { classId, classroomId, title, status } }  (clases con accessMode "code";
 *                        404 invalid_code · 409 invalid_status; da acceso 24 h al aula vía resolveLiveSession)
 *   GET   /:classId      → { data: { class } }
 *   PATCH /:classId      → { data: { class } }  (solo programadas)
 *   POST  /:classId/cancel → { data: { class } }
 *   POST  /:classId/open   → { data: { class } }  (crea sesión en vivo; se entra por /api/classrooms/:aulaId/join)
 *   POST  /:classId/close  → { data: { class } }  (finaliza la sesión y difunde `class.closed`)
 *   GET   /:classId/boards → { data: { boards } }
 * Errores: 401 · 403 forbidden · 404 not_found · 409 invalid_status | no_classroom | classroom_busy · 422 validation.
 */
type Params = { classId: string };

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) (errors[String(issue.path[0] ?? "body")] ??= []).push(issue.message);
    throw validationError(errors);
  }
  return parsed.data;
}

const manage = requireUser("profesor", "admin");

export async function classesRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: requireUser() }, async (request) => ({
    data: { classes: await listClasses(request.user!, parse(ListQuerySchema, request.query)) },
  }));

  app.post("/", { preHandler: manage }, async (request, reply) => {
    const created = await createClass(parse(CreateClassSchema, request.body), request.user!);
    return reply.status(201).send({ data: { class: created } });
  });

  // Canje de código (accessMode "code"): cualquier usuario autenticado. Ruta estática: no choca con /:classId.
  app.post("/join", { preHandler: requireUser() }, async (request) => {
    const { code } = parse(JoinClassSchema, request.body);
    return { data: await joinClassByCode(request.user!, code) };
  });

  app.get<{ Params: Params }>("/:classId", { preHandler: requireUser() }, async (request) => ({
    data: { class: await getClass(request.params.classId, request.user!) },
  }));

  app.patch<{ Params: Params }>("/:classId", { preHandler: manage }, async (request) => ({
    data: { class: await updateClass(request.params.classId, parse(UpdateClassSchema, request.body), request.user!) },
  }));

  app.post<{ Params: Params }>("/:classId/cancel", { preHandler: manage }, async (request) => ({
    data: { class: await cancelClass(request.params.classId, request.user!) },
  }));

  app.post<{ Params: Params }>("/:classId/open", { preHandler: manage }, async (request) => ({
    data: { class: await openClass(request.params.classId, request.user!) },
  }));

  app.post<{ Params: Params }>("/:classId/close", { preHandler: manage }, async (request) => ({
    data: { class: await closeClass(request.params.classId, request.user!) },
  }));

  app.get<{ Params: Params }>("/:classId/boards", { preHandler: requireUser() }, async (request) => ({
    data: { boards: await listBoards(request.params.classId, request.user!) },
  }));
}
