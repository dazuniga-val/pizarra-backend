import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { requireUser } from "../../auth/session.js";
import { validationError } from "../../lib/http-errors.js";
import * as service from "./users.service.js";
import {
  CreateUserSchema,
  ListUsersQuerySchema,
  ResetPasswordSchema,
  UpdateUserSchema,
  UserParamsSchema,
} from "./users.types.js";

/**
 * Módulo Usuarios. Prefijo /api/users. Solo admin (cookie o `Authorization: Bearer`).
 *   GET   /               ?role=&status=&search=&page=1&pageSize=20 → { data: { items, total, page, pageSize } }
 *   GET   /:id            → { data: User }
 *   POST  /               { name, username, email, role, area?, status?, password } → 201 { data: User }
 *   PATCH /:id            { name?, area?, role?, status? (active|inactive|pending|locked) } → { data: User }
 *   POST  /:id/password   { password } → 204 (restablece la contraseña)
 * Errores: 401 · 403 · 404 not_found · 409 duplicate|self_lockout · 422 validation.
 */
function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) (errors[issue.path.join(".") || "body"] ??= []).push(issue.message);
    throw validationError(errors);
  }
  return parsed.data;
}

export async function usersRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser("admin"));

  app.get("/", async (request) => ({ data: await service.listUsers(parse(ListUsersQuerySchema, request.query)) }));

  app.get("/:id", async (request) => ({ data: await service.getUser(parse(UserParamsSchema, request.params).id) }));

  app.post("/", async (request, reply) => {
    const user = await service.createUser(parse(CreateUserSchema, request.body));
    return reply.status(201).send({ data: user });
  });

  app.patch("/:id", async (request) => {
    const { id } = parse(UserParamsSchema, request.params);
    return { data: await service.updateUser(request.user!.id, id, parse(UpdateUserSchema, request.body)) };
  });

  app.post("/:id/password", async (request, reply) => {
    const { id } = parse(UserParamsSchema, request.params);
    await service.resetPassword(id, parse(ResetPasswordSchema, request.body).password);
    return reply.status(204).send();
  });
}
