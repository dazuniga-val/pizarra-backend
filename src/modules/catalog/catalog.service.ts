import { prisma } from "../../lib/prisma.js";
import type { AuthUser } from "../../auth/session.js";
import type { AttendanceQuery, AttendanceReportDto, SubjectDto } from "./catalog.types.js";

/**
 * Catálogo de solo lectura: materias (derivadas de `categorias_grupo` + `grupos`) y reportes de asistencia
 * (derivados de `sesiones_clase` + `participantes_sesion` + `eventos_sesion`).
 * Alcance: admin ve todo; profesor solo sus grupos.
 */

const scopeGroups = (user: AuthUser) => (user.role === "admin" ? {} : { teacherId: user.id });

export async function listSubjects(user: AuthUser): Promise<SubjectDto[]> {
  const groups = await prisma.group.findMany({
    where: { status: "active", ...scopeGroups(user) },
    select: {
      id: true,
      name: true,
      code: true,
      category: { select: { id: true, name: true } },
      teacher: { select: { id: true, name: true } },
      _count: { select: { members: true, classes: true } },
    },
    orderBy: { name: "asc" },
  });
  const map = new Map<string, SubjectDto>();
  for (const g of groups) {
    const key = g.category ? String(g.category.id) : "none";
    const subject = map.get(key) ?? {
      id: g.category?.id ?? null,
      name: g.category?.name ?? "Sin materia",
      groupCount: 0,
      studentCount: 0,
      groups: [],
    };
    subject.groups.push({
      id: g.id,
      name: g.name,
      code: g.code,
      teacher: g.teacher,
      memberCount: g._count.members,
      classCount: g._count.classes,
    });
    subject.groupCount += 1;
    subject.studentCount += g._count.members;
    map.set(key, subject);
  }
  return [...map.values()].sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.name.localeCompare(b.name, "es")));
}

export async function attendanceReport(user: AuthUser, q: AttendanceQuery): Promise<AttendanceReportDto> {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 24 * 3600 * 1000);
  const groupWhere = { ...scopeGroups(user), ...(q.groupId ? { id: q.groupId } : {}) };

  const sessions = await prisma.classSession.findMany({
    where: { startedAt: { gte: from, lte: to }, scheduledClass: { group: groupWhere } },
    select: {
      id: true,
      startedAt: true,
      endedAt: true,
      scheduledClass: { select: { title: true, groupId: true, group: { select: { name: true } } } },
      participants: { select: { userId: true, joinedAt: true, leftAt: true, reconnections: true } },
      events: { where: { type: "pencil_granted" }, select: { targetUserId: true } },
    },
    orderBy: { startedAt: "desc" },
  });

  const groupIds = [...new Set(sessions.map((s) => s.scheduledClass.groupId))];
  const members = await prisma.groupMember.findMany({
    where: { groupId: { in: groupIds } },
    select: { groupId: true, user: { select: { id: true, name: true, username: true } } },
  });
  const membersByGroup = new Map<string, typeof members>();
  for (const m of members) membersByGroup.set(m.groupId, [...(membersByGroup.get(m.groupId) ?? []), m]);

  type Acc = AttendanceReportDto["students"][number];
  const students = new Map<string, Acc>();
  const now = Date.now();

  const sessionRows = sessions.map((s) => {
    const enrolled = membersByGroup.get(s.scheduledClass.groupId) ?? [];
    const present = new Set(s.participants.map((p) => p.userId));
    for (const m of enrolled) {
      const key = `${m.groupId}:${m.user.id}`;
      const acc = students.get(key) ?? {
        userId: m.user.id,
        name: m.user.name,
        username: m.user.username,
        groupId: m.groupId,
        groupName: s.scheduledClass.group.name,
        sessionsTotal: 0,
        sessionsAttended: 0,
        attendanceRate: 0,
        minutes: 0,
        reconnections: 0,
        pencilTurns: 0,
      };
      acc.sessionsTotal += 1;
      const p = s.participants.find((x) => x.userId === m.user.id);
      if (p) {
        acc.sessionsAttended += 1;
        const end = p.leftAt?.getTime() ?? s.endedAt?.getTime() ?? now;
        acc.minutes += Math.max(0, Math.round((end - p.joinedAt.getTime()) / 60000));
        acc.reconnections += p.reconnections;
      }
      acc.pencilTurns += s.events.filter((e) => e.targetUserId === m.user.id).length;
      students.set(key, acc);
    }
    const attended = enrolled.filter((m) => present.has(m.user.id)).length;
    return {
      sessionId: s.id,
      title: s.scheduledClass.title,
      groupId: s.scheduledClass.groupId,
      groupName: s.scheduledClass.group.name,
      startedAt: s.startedAt.toISOString(),
      endedAt: s.endedAt?.toISOString() ?? null,
      enrolled: enrolled.length,
      attended,
      attendanceRate: enrolled.length ? attended / enrolled.length : 0,
    };
  });

  const studentRows = [...students.values()]
    .map((s) => ({ ...s, attendanceRate: s.sessionsTotal ? s.sessionsAttended / s.sessionsTotal : 0 }))
    .sort((a, b) => a.groupName.localeCompare(b.groupName, "es") || a.name.localeCompare(b.name, "es"));

  const enrolledSum = sessionRows.reduce((n, s) => n + s.enrolled, 0);
  const attendedSum = sessionRows.reduce((n, s) => n + s.attended, 0);
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    summary: {
      sessions: sessionRows.length,
      students: new Set(studentRows.map((s) => s.userId)).size,
      attendanceRate: enrolledSum ? attendedSum / enrolledSum : 0,
    },
    sessions: sessionRows,
    students: studentRows,
  };
}
