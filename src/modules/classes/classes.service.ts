import { randomBytes } from "node:crypto";
import type { AuthUser } from "../../auth/session.js";
import { Prisma } from "../../generated/prisma/client.js";
import { HttpError, forbidden, validationError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import type { ClassDto, CreateClassInput, ListQuery, SavedBoardDto, UpdateClassInput } from "./classes.types.js";

/**
 * Reglas de negocio del módulo Clases (responsable: Uriel).
 * "Clase" = la videollamada con pizarrón (tablas `clases` + `sesiones_clase`); "aula" = el salón (`aulas`).
 */

const classNotFound = () => new HttpError(404, "not_found", "La clase no existe.");
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const classSelect = {
  id: true,
  title: true,
  status: true,
  accessMode: true,
  accessCode: true,
  scheduledStart: true,
  scheduledEnd: true,
  classroomId: true,
  group: { select: { id: true, code: true, name: true, teacher: { select: { id: true, name: true } } } },
  sessions: { where: { endedAt: null }, orderBy: { startedAt: "desc" }, take: 1, select: { id: true } },
  _count: { select: { savedBoards: true } },
} satisfies Prisma.ScheduledClassSelect;

type ClassRow = Prisma.ScheduledClassGetPayload<{ select: typeof classSelect }>;

function toDto(row: ClassRow, user: AuthUser): ClassDto {
  const canManage = user.role === "admin" || row.group.teacher.id === user.id;
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    accessMode: row.accessMode,
    accessCode: canManage ? row.accessCode : null,
    scheduledStart: row.scheduledStart.toISOString(),
    scheduledEnd: row.scheduledEnd?.toISOString() ?? null,
    group: { id: row.group.id, code: row.group.code, name: row.group.name },
    classroomId: row.classroomId,
    teacher: row.group.teacher,
    liveSessionId: row.sessions[0]?.id ?? null,
    savedBoards: row._count.savedBoards,
  };
}

/** Filtro de visibilidad: admin todo, profesor sus grupos, alumno los grupos donde es miembro. */
function visibilityWhere(user: AuthUser): Prisma.ScheduledClassWhereInput {
  if (user.role === "admin") return {};
  if (user.role === "profesor") return { group: { teacherId: user.id } };
  return { group: { members: { some: { userId: user.id } } } };
}

function generateAccessCode(): string {
  // 8 caracteres sin ambigüedades (sin 0/O/1/I).
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(randomBytes(8), (b) => alphabet[b % alphabet.length]).join("");
}

function assertDates(start: Date, end: Date | null | undefined) {
  if (end && end <= start) throw validationError({ scheduledEnd: ["La hora de fin debe ser posterior al inicio."] });
}

async function assertGroupTeacher(groupId: string, user: AuthUser) {
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { teacherId: true, status: true } });
  if (!group) throw validationError({ groupId: ["El grupo no existe."] });
  if (user.role !== "admin" && group.teacherId !== user.id) throw forbidden("Solo el profesor del grupo puede programar sus clases.");
  if (group.status !== "active") throw validationError({ groupId: ["El grupo está archivado."] });
}

async function assertClassroom(classroomId: string, groupId: string) {
  const classroom = await prisma.classroom.findUnique({ where: { id: classroomId }, select: { groupId: true } });
  if (!classroom) throw validationError({ classroomId: ["El aula no existe."] });
  if (classroom.groupId && classroom.groupId !== groupId) throw validationError({ classroomId: ["El aula pertenece a otro grupo."] });
}

async function findVisible(id: string, user: AuthUser): Promise<ClassRow> {
  if (!UUID_PATTERN.test(id)) throw classNotFound();
  const row = await prisma.scheduledClass.findFirst({ where: { id, ...visibilityWhere(user) }, select: classSelect });
  if (!row) throw classNotFound();
  return row;
}

async function findManageable(id: string, user: AuthUser): Promise<ClassRow> {
  const row = await findVisible(id, user);
  if (user.role !== "admin" && row.group.teacher.id !== user.id) throw forbidden("Solo el profesor de la clase puede modificarla.");
  return row;
}

// ── Consultas ────────────────────────────────────────────────────────────────

export async function listClasses(user: AuthUser, query: ListQuery): Promise<ClassDto[]> {
  const rows = await prisma.scheduledClass.findMany({
    where: {
      ...visibilityWhere(user),
      ...(query.groupId ? { groupId: query.groupId } : {}),
      scheduledStart: { gte: query.from, lte: query.to },
    },
    orderBy: { scheduledStart: "asc" },
    take: 500,
    select: classSelect,
  });
  return rows.map((row) => toDto(row, user));
}

export async function getClass(id: string, user: AuthUser): Promise<ClassDto> {
  return toDto(await findVisible(id, user), user);
}

export async function listBoards(id: string, user: AuthUser): Promise<SavedBoardDto[]> {
  await findVisible(id, user);
  const boards = await prisma.savedBoard.findMany({
    where: { classId: id },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, sessionId: true, createdAt: true, createdBy: { select: { id: true, name: true } } },
  });
  return boards.map((b) => ({ ...b, createdAt: b.createdAt.toISOString() }));
}

// ── Cambios ──────────────────────────────────────────────────────────────────

export async function createClass(input: CreateClassInput, user: AuthUser): Promise<ClassDto> {
  assertDates(input.scheduledStart, input.scheduledEnd);
  await assertGroupTeacher(input.groupId, user);
  if (input.classroomId) await assertClassroom(input.classroomId, input.groupId);

  const row = await prisma.scheduledClass.create({
    data: {
      title: input.title,
      groupId: input.groupId,
      classroomId: input.classroomId ?? null,
      scheduledStart: input.scheduledStart,
      scheduledEnd: input.scheduledEnd,
      accessMode: input.accessMode,
      accessCode: input.accessMode === "code" ? generateAccessCode() : null,
      createdById: user.id,
    },
    select: classSelect,
  });
  return toDto(row, user);
}

export async function updateClass(id: string, input: UpdateClassInput, user: AuthUser): Promise<ClassDto> {
  const current = await findManageable(id, user);
  if (current.status !== "scheduled") throw new HttpError(409, "invalid_status", "Solo se pueden editar clases programadas.");

  const start = input.scheduledStart ?? current.scheduledStart;
  const end = input.scheduledEnd ?? current.scheduledEnd;
  assertDates(start, end);
  if (input.classroomId) await assertClassroom(input.classroomId, current.group.id);

  const accessMode = input.accessMode ?? current.accessMode;
  const row = await prisma.scheduledClass.update({
    where: { id },
    data: {
      title: input.title,
      classroomId: input.classroomId === undefined ? undefined : input.classroomId,
      scheduledStart: input.scheduledStart,
      scheduledEnd: input.scheduledEnd,
      accessMode,
      accessCode: accessMode === "code" ? (current.accessCode ?? generateAccessCode()) : null,
    },
    select: classSelect,
  });
  return toDto(row, user);
}

export async function cancelClass(id: string, user: AuthUser): Promise<ClassDto> {
  const current = await findManageable(id, user);
  if (current.status !== "scheduled") throw new HttpError(409, "invalid_status", "Solo se pueden cancelar clases programadas.");
  const row = await prisma.scheduledClass.update({ where: { id }, data: { status: "cancelled" }, select: classSelect });
  return toDto(row, user);
}

/**
 * Abre la clase: crea la fila en `sesiones_clase` con `finalizada_en` nulo. Así la sesión queda
 * visible para `resolveLiveSession` (Llamada) y se entra con GET /api/classrooms/:aulaId/session + join.
 */
export async function openClass(id: string, user: AuthUser): Promise<ClassDto> {
  const current = await findManageable(id, user);
  if (current.status === "open" && current.sessions[0]) return toDto(current, user);
  if (current.status !== "scheduled") throw new HttpError(409, "invalid_status", "La clase ya fue cerrada o cancelada.");

  // Aula: la asignada a la clase o, si no hay, la primera del grupo.
  const classroomId =
    current.classroomId ??
    (await prisma.classroom.findFirst({ where: { groupId: current.group.id }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
  if (!classroomId) throw new HttpError(409, "no_classroom", "Asigna un aula a la clase antes de abrirla.");

  const busy = await prisma.classSession.count({ where: { classroomId, endedAt: null } });
  if (busy > 0) throw new HttpError(409, "classroom_busy", "El aula ya tiene otra clase en vivo.");

  await prisma.$transaction([
    prisma.classSession.create({ data: { classId: id, classroomId, startedById: user.id, startedAt: new Date() } }),
    prisma.scheduledClass.update({ where: { id }, data: { status: "open", classroomId } }),
  ]);
  return toDto(await findVisible(id, user), user);
}

/** Cierra la clase: finaliza sus sesiones abiertas y avisa a la sala con `class.closed`. */
export async function closeClass(id: string, user: AuthUser): Promise<ClassDto> {
  const current = await findManageable(id, user);
  if (current.status !== "open") throw new HttpError(409, "invalid_status", "La clase no está abierta.");

  const live = await prisma.classSession.findMany({ where: { classId: id, endedAt: null }, select: { id: true } });
  const now = new Date();
  await prisma.$transaction([
    prisma.classSession.updateMany({ where: { classId: id, endedAt: null }, data: { endedAt: now } }),
    prisma.scheduledClass.update({ where: { id }, data: { status: "closed" } }),
  ]);

  for (const session of live) {
    await classroomHub.broadcast(session.id, {
      type: "class.closed",
      data: { classId: id, sessionId: session.id, endedAt: now.toISOString() },
      senderId: user.id,
      senderRole: user.role,
      sentAt: Date.now(),
    });
  }
  return toDto(await findVisible(id, user), user);
}
