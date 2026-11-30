import { randomInt } from "node:crypto";
import { HttpError, forbidden, validationError } from "../../lib/http-errors.js";
import type { AuthUser } from "../../auth/session.js";
import type { GroupStatus } from "../../generated/prisma/enums.js";
import * as q from "./groups.queries.js";
import {
  GROUP_MAX_MEMBERS,
  type AddMemberInput,
  type CreateGroupInput,
  type GroupDto,
  type GroupMemberDto,
  type JoinGroupResultDto,
  type UpdateGroupInput,
} from "./groups.types.js";

/** Reglas de negocio del módulo Grupos. Solo el profesor dueño (o un admin) modifica un grupo. */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin O/0/I/1 para evitar confusiones
const CODE_LENGTH = 8;
const CODE_MAX_ATTEMPTS = 8;

const notFound = (message = "El grupo no existe.") => new HttpError(404, "not_found", message);

function generateCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

/** Ejecuta `write(code)` con códigos nuevos hasta que no choque con uno existente. */
async function withUniqueCode<T>(write: (code: string) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < CODE_MAX_ATTEMPTS; attempt++) {
    const code = generateCode();
    if (await q.codeExists(code)) continue;
    try {
      return await write(code);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new HttpError(503, "code_generation_failed", "No fue posible generar un código único. Intenta de nuevo.");
}

function toGroupDto(g: q.GroupRow): GroupDto {
  return {
    id: g.id,
    name: g.name,
    code: g.code,
    status: g.status,
    category: g.category,
    teacher: g.teacher,
    memberCount: g._count.members,
    createdAt: g.createdAt.toISOString(),
    updatedAt: g.updatedAt.toISOString(),
  };
}

function toMemberDto(m: q.MemberRow): GroupMemberDto {
  return {
    userId: m.user.id,
    name: m.user.name,
    username: m.user.username,
    email: m.user.email,
    role: m.role,
    joinedAt: m.joinedAt.toISOString(),
  };
}

/** Carga el grupo y verifica que el usuario lo pueda consultar/modificar. */
async function loadOwnedGroup(user: AuthUser, groupId: string): Promise<q.GroupRow> {
  const group = await q.findGroupById(groupId);
  if (!group) throw notFound();
  if (user.role !== "admin" && group.teacherId !== user.id) {
    throw forbidden("Solo el profesor del grupo puede gestionarlo.");
  }
  return group;
}

async function assertCategory(categoryId: number | null | undefined) {
  if (categoryId != null && !(await q.categoryExists(categoryId))) {
    throw validationError({ categoryId: ["La categoría no existe."] });
  }
}

// ── Grupos ─────────────────────────────────────────────────────────────────

export async function listGroups(user: AuthUser, status: GroupStatus | "all"): Promise<GroupDto[]> {
  const rows = await q.listGroups({
    teacherId: user.role === "admin" ? undefined : user.id,
    status: status === "all" ? undefined : status,
  });
  return rows.map(toGroupDto);
}

export async function listMyGroups(user: AuthUser): Promise<GroupDto[]> {
  return (await q.listGroupsOfMember(user.id)).map(toGroupDto);
}

export const listCategories = () => q.listCategories();

export async function createGroup(user: AuthUser, input: CreateGroupInput): Promise<GroupDto> {
  await assertCategory(input.categoryId);
  const row = await withUniqueCode((code) =>
    q.insertGroup({ name: input.name, code, categoryId: input.categoryId ?? null, teacherId: user.id }),
  );
  return toGroupDto(row);
}

export async function getGroup(user: AuthUser, groupId: string): Promise<GroupDto> {
  return toGroupDto(await loadOwnedGroup(user, groupId));
}

export async function updateGroup(user: AuthUser, groupId: string, input: UpdateGroupInput): Promise<GroupDto> {
  await loadOwnedGroup(user, groupId);
  await assertCategory(input.categoryId);
  return toGroupDto(await q.updateGroup(groupId, input));
}

/** Archivar (borrado lógico): conserva miembros, clases e historial. */
export async function archiveGroup(user: AuthUser, groupId: string): Promise<GroupDto> {
  await loadOwnedGroup(user, groupId);
  return toGroupDto(await q.updateGroup(groupId, { status: "archived" }));
}

export async function regenerateCode(user: AuthUser, groupId: string): Promise<GroupDto> {
  await loadOwnedGroup(user, groupId);
  return toGroupDto(await withUniqueCode((code) => q.updateGroup(groupId, { code })));
}

// ── Miembros ───────────────────────────────────────────────────────────────

export async function listMembers(user: AuthUser, groupId: string): Promise<GroupMemberDto[]> {
  await loadOwnedGroup(user, groupId);
  return (await q.listMembers(groupId)).map(toMemberDto);
}

async function assertCanAdd(groupId: string, userId: string) {
  if (await q.findMember(groupId, userId)) {
    throw new HttpError(409, "already_member", "El alumno ya pertenece al grupo.");
  }
  if ((await q.countMembers(groupId)) >= GROUP_MAX_MEMBERS) {
    throw new HttpError(409, "group_full", `El grupo alcanzó el máximo de ${GROUP_MAX_MEMBERS} alumnos.`);
  }
}

export async function addMember(user: AuthUser, groupId: string, input: AddMemberInput): Promise<GroupMemberDto> {
  const group = await loadOwnedGroup(user, groupId);
  if (group.status === "archived") throw new HttpError(409, "group_archived", "El grupo está archivado.");

  const where = input.userId ? { id: input.userId } : input.email ? { email: input.email } : { username: input.username! };
  const target = await q.findUserForMembership(where);
  if (!target || target.status !== "active") throw new HttpError(404, "user_not_found", "No se encontró un usuario activo con esos datos.");
  if (target.role !== "alumno") throw new HttpError(422, "not_student", "Solo se pueden agregar usuarios con rol alumno.", { email: ["El usuario no es alumno."] });

  await assertCanAdd(groupId, target.id);
  try {
    return toMemberDto(await q.insertMember(groupId, target.id));
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, "already_member", "El alumno ya pertenece al grupo.");
    throw error;
  }
}

export async function updateMemberRole(user: AuthUser, groupId: string, userId: string, role: "alumno" | "ayudante") {
  await loadOwnedGroup(user, groupId);
  if (!(await q.findMember(groupId, userId))) throw notFound("El alumno no pertenece al grupo.");
  return toMemberDto(await q.updateMemberRole(groupId, userId, role));
}

export async function removeMember(user: AuthUser, groupId: string, userId: string): Promise<void> {
  await loadOwnedGroup(user, groupId);
  if (!(await q.findMember(groupId, userId))) throw notFound("El alumno no pertenece al grupo.");
  await q.deleteMember(groupId, userId);
}

/**
 * Unirse con código (alumno). Contrato consumido por features/student-dashboard:
 * 404 invalid_code (también si el grupo está archivado) · 409 already_member | group_full.
 */
export async function joinByCode(user: AuthUser, code: string): Promise<JoinGroupResultDto> {
  const group = await q.findGroupByCode(code);
  if (!group || group.status !== "active") throw new HttpError(404, "invalid_code", "El código no corresponde a ningún grupo activo.");
  await assertCanAdd(group.id, user.id);
  try {
    await q.insertMember(group.id, user.id);
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, "already_member", "Ya perteneces a este grupo.");
    throw error;
  }
  return { groupId: group.id, groupName: group.name };
}
