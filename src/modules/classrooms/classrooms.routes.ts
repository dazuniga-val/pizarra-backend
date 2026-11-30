import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { requireUser } from "../../auth/session.js";
import { validationError } from "../../lib/http-errors.js";
import {
  ClassroomCreateSchema,
  ClassroomListQuerySchema,
  ClassroomUpdateSchema,
  createClassroom,
  getClassroomInfo,
  listClassrooms,
  updateClassroom,
} from "./classrooms.service.js";

/**
 * Catálogo de aulas. Prefijo: /api/classrooms (compartido con Llamada, Pizarrón, Moderación, Lápiz y
 * Pantalla, que usan /:classroomId/<acción>; aquí solo `/`, `/:id` y `/:id/info`).
 *   GET   /           ?groupId → { data: { classrooms } }  (admin todas · profesor sus grupos · alumno sus grupos)
 *   GET   /:id/info   → { data: { classroom } }  · 403 · 404
 *   POST  /           (admin) { name, capacity?, groupId? } → 201 { data: { classroom } }
 *   PATCH /:id        (admin) { name?, capacity?, groupId? } → { data: { classroom } }
 * classroom = { id, name, capacity, group: {id,code,name}|null, liveSession: {id,classId,title,startedAt}|null }
 */
function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) (errors[String(issue.path[0] ?? "body")] ??= []).push(issue.message);
    throw validationError(errors);
  }
  return parsed.data;
}

type Params = { id: string };

export async function classroomsRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: requireUser() }, async (request) => ({
    data: { classrooms: await listClassrooms(request.user!, parse(ClassroomListQuerySchema, request.query)) },
  }));

  app.get<{ Params: Params }>("/:id/info", { preHandler: requireUser() }, async (request) => ({
    data: { classroom: await getClassroomInfo(request.params.id, request.user!) },
  }));

  app.post("/", { preHandler: requireUser("admin") }, async (request, reply) => {
    const classroom = await createClassroom(parse(ClassroomCreateSchema, request.body));
    return reply.status(201).send({ data: { classroom } });
  });

  app.patch<{ Params: Params }>("/:id", { preHandler: requireUser("admin") }, async (request) => ({
    data: { classroom: await updateClassroom(request.params.id, parse(ClassroomUpdateSchema, request.body)) },
  }));
}
