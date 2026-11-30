import { z } from "zod";
import type { AuthUser } from "../../auth/session.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { HttpError, forbidden, validationError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";

/**
 * Catálogo de aulas (tabla `aulas`). Visibilidad: admin todas; profesor las de sus grupos;
 * alumno las de los grupos donde es miembro. Las aulas sin grupo solo las ve el admin.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new HttpError(404, "not_found", "El aula no existe.");

export const ClassroomCreateSchema = z.object({
  name: z.string().trim().min(2, "Mínimo 2 caracteres.").max(150, "Máximo 150 caracteres."),
  capacity: z.coerce.number().int().min(2, "Mínimo 2.").max(500, "Máximo 500.").default(61),
  groupId: z.string().regex(UUID_PATTERN, "Grupo inválido.").nullable().optional(),
});
export const ClassroomUpdateSchema = ClassroomCreateSchema.partial().refine((v) => Object.keys(v).length > 0, {
  message: "Envía al menos un campo.",
});
export const ClassroomListQuerySchema = z.object({
  groupId: z.string().regex(UUID_PATTERN, "Grupo inválido.").optional(),
});

export type ClassroomDto = {
  id: string;
  name: string;
  capacity: number;
  group: { id: string; code: string; name: string } | null;
  liveSession: { id: string; classId: string; title: string; startedAt: string } | null;
};

const select = {
  id: true,
  name: true,
  capacity: true,
  group: { select: { id: true, code: true, name: true } },
  sessions: {
    where: { endedAt: null },
    orderBy: { startedAt: "desc" },
    take: 1,
    select: { id: true, startedAt: true, scheduledClass: { select: { id: true, title: true } } },
  },
} satisfies Prisma.ClassroomSelect;

type Row = Prisma.ClassroomGetPayload<{ select: typeof select }>;

function toDto(row: Row): ClassroomDto {
  const live = row.sessions[0];
  return {
    id: row.id,
    name: row.name,
    capacity: row.capacity,
    group: row.group,
    liveSession: live
      ? { id: live.id, classId: live.scheduledClass.id, title: live.scheduledClass.title, startedAt: live.startedAt.toISOString() }
      : null,
  };
}

function visibility(user: AuthUser): Prisma.ClassroomWhereInput {
  if (user.role === "admin") return {};
  if (user.role === "profesor") return { group: { teacherId: user.id } };
  return { group: { members: { some: { userId: user.id } } } };
}

export async function listClassrooms(user: AuthUser, query: z.infer<typeof ClassroomListQuerySchema>): Promise<ClassroomDto[]> {
  const rows = await prisma.classroom.findMany({
    where: { AND: [visibility(user), query.groupId ? { groupId: query.groupId } : {}] },
    orderBy: { name: "asc" },
    select,
  });
  return rows.map(toDto);
}

export async function getClassroomInfo(id: string, user: AuthUser): Promise<ClassroomDto> {
  if (!UUID_PATTERN.test(id)) throw notFound();
  const row = await prisma.classroom.findFirst({ where: { id }, select: { ...select, groupId: true } });
  if (!row) throw notFound();
  const visible = await prisma.classroom.count({ where: { AND: [{ id }, visibility(user)] } });
  if (!visible) throw forbidden("No tienes permiso para consultar esta aula.");
  return toDto(row);
}

async function assertGroup(groupId: string | null | undefined) {
  if (!groupId) return;
  if ((await prisma.group.count({ where: { id: groupId } })) === 0) throw validationError({ groupId: ["El grupo no existe."] });
}

export async function createClassroom(input: z.infer<typeof ClassroomCreateSchema>): Promise<ClassroomDto> {
  await assertGroup(input.groupId);
  const row = await prisma.classroom.create({
    data: { name: input.name, capacity: input.capacity, groupId: input.groupId ?? null },
    select,
  });
  return toDto(row);
}

export async function updateClassroom(id: string, input: z.infer<typeof ClassroomUpdateSchema>): Promise<ClassroomDto> {
  if (!UUID_PATTERN.test(id) || (await prisma.classroom.count({ where: { id } })) === 0) throw notFound();
  await assertGroup(input.groupId);
  const row = await prisma.classroom.update({
    where: { id },
    data: { name: input.name, capacity: input.capacity, groupId: input.groupId },
    select,
  });
  return toDto(row);
}
