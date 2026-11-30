import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { requireUser } from "../../auth/session.js";
import { validationError } from "../../lib/http-errors.js";
import * as service from "./groups.service.js";
import {
  AddMemberSchema,
  CreateGroupSchema,
  GroupParamsSchema,
  JoinGroupSchema,
  ListGroupsQuerySchema,
  MemberParamsSchema,
  UpdateGroupSchema,
  UpdateMemberSchema,
} from "./groups.types.js";

/**
 * Módulo Grupos (responsable: Guel). Prefijo /api/groups. REST JSON para web y app móvil
 * (cookie de sesión o `Authorization: Bearer`).
 *
 *   GET    /                          profesor: sus grupos · admin: todos. ?status=active|archived|all (default active)
 *   POST   /                          { name, categoryId? } → 201 grupo con código único
 *   GET    /categories                catálogo de categorías
 *   GET    /mine                      alumno: grupos activos donde es miembro
 *   POST   /join                      alumno: { code } → { groupId, groupName } · 404 invalid_code · 409 already_member|group_full
 *   GET    /:id                       detalle
 *   PATCH  /:id                       { name?, categoryId?, status? }
 *   DELETE /:id                       archiva (borrado lógico) → grupo
 *   POST   /:id/code/regenerate       nuevo código → grupo
 *   GET    /:id/members               miembros
 *   POST   /:id/members               { email | username | userId } (rol alumno) → 201 miembro
 *   PATCH  /:id/members/:userId       { role: "alumno" | "ayudante" } → miembro
 *   DELETE /:id/members/:userId       → 204
 * Errores: 401 · 403 (no es el profesor dueño) · 404 · 409 · 422 { errors }.
 */

function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) (errors[String(issue.path[0] ?? "body")] ??= []).push(issue.message);
    throw validationError(errors);
  }
  return parsed.data;
}

export async function groupsRoutes(app: FastifyInstance) {
  const manage = { preHandler: requireUser("profesor", "admin") };
  const student = { preHandler: requireUser("alumno") };

  app.get("/", manage, async (request) => {
    const { status } = parse(ListGroupsQuerySchema, request.query);
    return { data: await service.listGroups(request.user!, status) };
  });

  app.post("/", manage, async (request, reply) => {
    const input = parse(CreateGroupSchema, request.body);
    return reply.status(201).send({ data: await service.createGroup(request.user!, input) });
  });

  app.get("/categories", { preHandler: requireUser() }, async () => ({ data: await service.listCategories() }));

  app.get("/mine", student, async (request) => ({ data: await service.listMyGroups(request.user!) }));

  app.post("/join", student, async (request) => {
    const { code } = parse(JoinGroupSchema, request.body);
    return { data: await service.joinByCode(request.user!, code) };
  });

  app.get("/:id", manage, async (request) => {
    const { id } = parse(GroupParamsSchema, request.params);
    return { data: await service.getGroup(request.user!, id) };
  });

  app.patch("/:id", manage, async (request) => {
    const { id } = parse(GroupParamsSchema, request.params);
    return { data: await service.updateGroup(request.user!, id, parse(UpdateGroupSchema, request.body)) };
  });

  app.delete("/:id", manage, async (request) => {
    const { id } = parse(GroupParamsSchema, request.params);
    return { data: await service.archiveGroup(request.user!, id) };
  });

  app.post("/:id/code/regenerate", manage, async (request) => {
    const { id } = parse(GroupParamsSchema, request.params);
    return { data: await service.regenerateCode(request.user!, id) };
  });

  app.get("/:id/members", manage, async (request) => {
    const { id } = parse(GroupParamsSchema, request.params);
    return { data: await service.listMembers(request.user!, id) };
  });

  app.post("/:id/members", manage, async (request, reply) => {
    const { id } = parse(GroupParamsSchema, request.params);
    const input = parse(AddMemberSchema, request.body);
    return reply.status(201).send({ data: await service.addMember(request.user!, id, input) });
  });

  app.patch("/:id/members/:userId", manage, async (request) => {
    const { id, userId } = parse(MemberParamsSchema, request.params);
    const { role } = parse(UpdateMemberSchema, request.body);
    return { data: await service.updateMemberRole(request.user!, id, userId, role) };
  });

  app.delete("/:id/members/:userId", manage, async (request, reply) => {
    const { id, userId } = parse(MemberParamsSchema, request.params);
    await service.removeMember(request.user!, id, userId);
    return reply.status(204).send();
  });
}
