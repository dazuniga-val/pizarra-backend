import { classesForGroups, enrolledGroups, type ClassRow } from "./student-dashboard.queries.js";
import { addDays, localDayBounds } from "./student-dashboard.time.js";
import type { StudentClass, StudentClassStatus, StudentDashboardData } from "./student-dashboard.types.js";

/** Días hacia adelante que cubren "Próximas clases" (RN-STDASH-001). */
export const UPCOMING_DAYS = 14;
export const UPCOMING_LIMIT = 10;

export type StudentViewer = { userId: string; name: string };

/** RN-STDASH-003: una clase está en vivo si su estado es "abierta" o tiene una sesión sin terminar. */
function statusOf(row: ClassRow): StudentClassStatus {
  if (row.status === "open" || row.sessions.length > 0) return "live";
  if (row.status === "closed") return "finished";
  if (row.status === "cancelled") return "cancelled";
  return "scheduled";
}

function toStudentClass(row: ClassRow): StudentClass {
  return {
    id: row.id,
    title: row.title,
    groupId: row.groupId,
    groupName: row.group.name,
    teacherName: row.group.teacher.name,
    // Si la clase no tiene aula asignada se usa la de la sesión en vivo.
    classroomId: row.classroomId ?? row.sessions[0]?.classroomId ?? null,
    startsAt: row.scheduledStart.toISOString(),
    endsAt: row.scheduledEnd?.toISOString() ?? null,
    status: statusOf(row),
  };
}

export async function getStudentDashboard(viewer: StudentViewer, now = new Date()): Promise<StudentDashboardData> {
  const { start: todayStart, end: todayEnd } = localDayBounds(now);

  const memberships = await enrolledGroups(viewer.userId);
  const groups = memberships.map((m) => m.group);
  const rows = await classesForGroups(
    groups.map((g) => g.id),
    todayStart,
    addDays(todayEnd, UPCOMING_DAYS),
  );
  const classes = rows.map(toStudentClass);

  const isToday = (c: StudentClass) => {
    const t = Date.parse(c.startsAt);
    return t >= todayStart.getTime() && t < todayEnd.getTime();
  };
  // Las clases en vivo siempre aparecen hoy, aunque se hayan programado otro día.
  const todayClasses = classes.filter((c) => c.status === "live" || isToday(c));
  const upcomingClasses = classes
    .filter((c) => c.status === "scheduled" && Date.parse(c.startsAt) >= todayEnd.getTime())
    .slice(0, UPCOMING_LIMIT);

  const nextClassAt = (groupId: string) =>
    classes.find(
      (c) => c.groupId === groupId && (c.status === "live" || (c.status === "scheduled" && Date.parse(c.startsAt) > now.getTime())),
    )?.startsAt ?? null;

  return {
    student: { name: viewer.name },
    generatedAt: now.toISOString(),
    todayClasses,
    upcomingClasses,
    groups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      code: g.code,
      category: g.category?.name ?? null,
      teacherName: g.teacher.name,
      memberCount: g._count.members,
      nextClassAt: nextClassAt(g.id),
    })),
  };
}
