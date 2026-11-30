import { prisma } from "../../lib/prisma.js";

/** Grupos activos en los que está inscrito el alumno. */
export function enrolledGroups(userId: string) {
  return prisma.groupMember.findMany({
    where: { userId, group: { status: "active" } },
    orderBy: { group: { name: "asc" } },
    select: {
      group: {
        select: {
          id: true,
          name: true,
          code: true,
          category: { select: { name: true } },
          teacher: { select: { name: true } },
          _count: { select: { members: true } },
        },
      },
    },
  });
}

/**
 * Clases de los grupos indicados: las que siguen abiertas (aunque hayan empezado otro día)
 * y las programadas dentro de [from, to).
 */
export function classesForGroups(groupIds: string[], from: Date, to: Date) {
  if (groupIds.length === 0) return Promise.resolve([]);
  return prisma.scheduledClass.findMany({
    where: {
      groupId: { in: groupIds },
      OR: [{ status: "open" }, { scheduledStart: { gte: from, lt: to } }],
    },
    orderBy: { scheduledStart: "asc" },
    select: {
      id: true,
      title: true,
      groupId: true,
      classroomId: true,
      scheduledStart: true,
      scheduledEnd: true,
      status: true,
      group: { select: { name: true, teacher: { select: { name: true } } } },
      // Una sesión sin `finalizada_en` significa que la clase está en vivo.
      sessions: { where: { endedAt: null }, select: { id: true, classroomId: true }, take: 1 },
    },
  });
}

export type ClassRow = Awaited<ReturnType<typeof classesForGroups>>[number];
