import type { AuthUser } from "../../auth/session.js";
import { HttpError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { hasClassAccess } from "../classes/classes.join.js";

/**
 * Autorización del aula (RN-CALL-004): entra el admin, el profesor del grupo, quien inició la sesión
 * o un miembro del grupo. Debe existir una sesión en vivo (`finalizada_en` nulo).
 */
export type LiveSession = {
  id: string;
  classroomId: string;
  startedAt: Date;
  capacity: number;
  title: string;
  groupCode: string | null;
  teacher: { id: string; name: string } | null;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const classroomNotFound = () => new HttpError(404, "not_found", "El aula no existe o el enlace no es válido.");

export async function resolveLiveSession(classroomId: string, user: AuthUser): Promise<LiveSession> {
  if (!UUID_PATTERN.test(classroomId)) throw classroomNotFound();

  const classroom = await prisma.classroom.findUnique({
    where: { id: classroomId },
    select: {
      id: true,
      capacity: true,
      group: { select: { id: true, code: true, teacher: { select: { id: true, name: true } } } },
      sessions: {
        where: { endedAt: null },
        orderBy: { startedAt: "desc" },
        take: 1,
        select: {
          id: true,
          startedAt: true,
          startedBy: { select: { id: true, name: true } },
          scheduledClass: { select: { id: true, title: true } },
        },
      },
    },
  });
  if (!classroom) throw classroomNotFound();

  const live = classroom.sessions[0];
  const teacher = classroom.group?.teacher ?? live?.startedBy ?? null;

  const isMember =
    user.role === "admin" ||
    teacher?.id === user.id ||
    live?.startedBy?.id === user.id ||
    (classroom.group
      ? (await prisma.groupMember.count({ where: { groupId: classroom.group.id, userId: user.id } })) > 0
      : false) ||
    (live ? await hasClassAccess(live.scheduledClass.id, user.id) : false); // Acceso por código de clase (classes.join).
  if (!isMember) throw new HttpError(403, "forbidden", "No tienes permiso para entrar a esta aula.");

  if (!live) throw new HttpError(409, "ended", "No hay una clase en vivo en esta aula.");

  return {
    id: live.id,
    classroomId: classroom.id,
    startedAt: live.startedAt,
    capacity: classroom.capacity,
    title: live.scheduledClass.title,
    groupCode: classroom.group?.code ?? null,
    teacher,
  };
}

/**
 * Autoridad de la llamada (RN-MOD-001 ampliada): el profesor de la sesión Y cualquier admin.
 * Moderan sin pedir la palabra, nunca quedan con micrófono bloqueado y su presencia mantiene viva la clase.
 */
export function isCallAuthority(user: { id: string; role: string }, teacherId: string | null): boolean {
  return user.role === "admin" || (teacherId !== null && user.id === teacherId);
}
