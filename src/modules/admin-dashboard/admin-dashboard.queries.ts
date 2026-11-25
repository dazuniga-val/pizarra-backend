import { Prisma } from "../../generated/prisma/client.js";
import { env } from "../../config/env.js";
import { prisma } from "../../lib/prisma.js";
import type { DashboardScope } from "./admin-dashboard.types.js";

/**
 * Consultas de agregación del Dashboard Admin (MySQL 8).
 * - Todos los valores se envían como parámetros mediante `Prisma.sql` (sin concatenar texto).
 * - Las fechas se guardan en UTC; se agrupan por día/hora local con CONVERT_TZ(…, '+00:00', TZ_OFFSET).
 * - El alcance `own-groups` se aplica en SQL: solo grupos cuyo `teacher_id` es el usuario.
 */

export type Viewer = { scope: DashboardScope; userId: string };
type Row = Record<string, unknown>;

/** MySQL devuelve COUNT como BigInt y AVG como decimal; todo se normaliza a number. */
export function num(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "bigint" ? Number(value) : Number(String(value));
  return Number.isFinite(n) ? n : 0;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function scopeSql({ scope, userId }: Viewer): Prisma.Sql {
  return scope === "own-groups" ? Prisma.sql`g.teacher_id = ${userId}` : Prisma.sql`1 = 1`;
}

const localTime = (column: Prisma.Sql) => Prisma.sql`CONVERT_TZ(${column}, '+00:00', ${env.TZ_OFFSET})`;

/** Sesiones con su clase y grupo, filtradas por alcance. */
const SESSIONS_FROM = Prisma.sql`
  FROM class_sessions cs
  JOIN classes c ON c.id = cs.class_id
  JOIN study_groups g ON g.id = c.group_id`;

async function one(query: Prisma.Sql): Promise<Row> {
  const rows = await prisma.$queryRaw<Row[]>(query);
  return rows[0] ?? {};
}

// ── Indicadores principales ──────────────────────────────────────────────────

export async function countUsersAt(start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(created_at < ${end}) AS cur, SUM(created_at < ${start}) AS prev FROM users`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

export async function countEnrolledAt(viewer: Viewer, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT COUNT(DISTINCT CASE WHEN gm.joined_at < ${end} THEN gm.user_id END) AS cur,
           COUNT(DISTINCT CASE WHEN gm.joined_at < ${start} THEN gm.user_id END) AS prev
    FROM group_members gm JOIN study_groups g ON g.id = gm.group_id
    WHERE ${scopeSql(viewer)} AND g.status = 'active'`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

export async function countGroupsAt(viewer: Viewer, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(g.created_at < ${end}) AS cur, SUM(g.created_at < ${start}) AS prev
    FROM study_groups g WHERE ${scopeSql(viewer)} AND g.status = 'active'`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

/** Sesiones en vivo realizadas en el periodo y en el anterior. */
export async function countSessions(viewer: Viewer, previousStart: Date, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(cs.started_at >= ${start}) AS cur, SUM(cs.started_at < ${start}) AS prev
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.started_at >= ${previousStart} AND cs.started_at < ${end}`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

/** Clases activas: programadas en el periodo y no canceladas (se hayan impartido o no). */
export async function countScheduledClasses(viewer: Viewer, previousStart: Date, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(c.scheduled_start >= ${start}) AS cur, SUM(c.scheduled_start < ${start}) AS prev
    FROM classes c JOIN study_groups g ON g.id = c.group_id
    WHERE ${scopeSql(viewer)} AND c.status <> 'cancelled'
      AND c.scheduled_start >= ${previousStart} AND c.scheduled_start < ${end}`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

// ── Participación ────────────────────────────────────────────────────────────

/** Ocupación (% de la capacidad), duración promedio (min) y turnos de lápiz por sesión. */
export async function sessionEngagement(viewer: Viewer, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS sessions,
           AVG(p.participants / cr.capacity) * 100 AS occupancy,
           AVG(CASE WHEN p.ended_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, p.started_at, p.ended_at) END) AS duration,
           SUM(p.pencil_turns) AS pencil_turns
    FROM (
      SELECT cs.id, cs.classroom_id, cs.started_at, cs.ended_at,
             (SELECT COUNT(*) FROM session_participants sp WHERE sp.session_id = cs.id) AS participants,
             (SELECT COUNT(*) FROM session_events e WHERE e.session_id = cs.id AND e.type = 'pencil_granted') AS pencil_turns
      ${SESSIONS_FROM}
      WHERE ${scopeSql(viewer)} AND cs.started_at >= ${start} AND cs.started_at < ${end}
    ) p
    JOIN classrooms cr ON cr.id = p.classroom_id`);
  const sessions = num(r.sessions);
  return {
    occupancy: round1(num(r.occupancy)),
    avgDuration: Math.round(num(r.duration)),
    pencilTurns: sessions > 0 ? round1(num(r.pencil_turns) / sessions) : 0,
  };
}

/** % de clases programadas en el periodo (ya vencidas, no canceladas) que tuvieron al menos una sesión. */
export async function classCompletion(viewer: Viewer, start: Date, end: Date, now: Date) {
  const until = end < now ? end : now;
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS total,
           SUM(EXISTS (SELECT 1 FROM class_sessions s WHERE s.class_id = c.id)) AS held
    FROM classes c JOIN study_groups g ON g.id = c.group_id
    WHERE ${scopeSql(viewer)} AND c.status <> 'cancelled'
      AND c.scheduled_start >= ${start} AND c.scheduled_start < ${until}`);
  const total = num(r.total);
  return total > 0 ? round1((num(r.held) / total) * 100) : 0;
}

// ── Series y distribuciones ──────────────────────────────────────────────────

export async function dailyClasses(viewer: Viewer, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT DATE_FORMAT(${localTime(Prisma.sql`cs.started_at`)}, '%Y-%m-%d') AS day,
           COUNT(DISTINCT cs.class_id) AS classes
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.started_at >= ${start} AND cs.started_at < ${end}
    GROUP BY day`);
  return new Map(rows.map((r) => [String(r.day), num(r.classes)]));
}

export async function peakHours(viewer: Viewer, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT WEEKDAY(${localTime(Prisma.sql`cs.started_at`)}) AS weekday,
           HOUR(${localTime(Prisma.sql`cs.started_at`)}) AS hour,
           COUNT(*) AS sessions
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.started_at >= ${start} AND cs.started_at < ${end}
    GROUP BY weekday, hour`);
  return rows.map((r) => ({ weekday: num(r.weekday), hour: num(r.hour), sessions: num(r.sessions) }));
}

export async function groupDistribution(viewer: Viewer) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT COALESCE(gc.name, 'Otros') AS category, COUNT(*) AS total
    FROM study_groups g LEFT JOIN group_categories gc ON gc.id = g.category_id
    WHERE ${scopeSql(viewer)} AND g.status = 'active'
    GROUP BY category
    ORDER BY total DESC`);
  return rows.map((r) => ({ category: String(r.category), groups: num(r.total) }));
}

export async function toolUsage(viewer: Viewer, start: Date, end: Date) {
  const used = (type: string) =>
    Prisma.sql`SUM(EXISTS (SELECT 1 FROM session_events e WHERE e.session_id = cs.id AND e.type = ${type}))`;
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS total,
           ${used("whiteboard_opened")} AS whiteboard,
           ${used("screen_share_started")} AS screen_share,
           ${used("camera_on")} AS cameras,
           SUM(EXISTS (
             SELECT 1 FROM session_events e JOIN users u ON u.id = e.target_user_id
             WHERE e.session_id = cs.id AND e.type = 'pencil_granted' AND u.role = 'alumno'
           )) AS pencil_students
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.started_at >= ${start} AND cs.started_at < ${end}`);
  return {
    totalSessions: num(r.total),
    items: [
      { tool: "whiteboard" as const, sessions: num(r.whiteboard) },
      { tool: "screenShare" as const, sessions: num(r.screen_share) },
      { tool: "pencilToStudents" as const, sessions: num(r.pencil_students) },
      { tool: "cameras" as const, sessions: num(r.cameras) },
    ],
  };
}

// ── Listas ───────────────────────────────────────────────────────────────────

/** Sesiones abiertas (ignora las abiertas hace más de 12 h: probablemente no se cerraron). */
export async function openSessions(viewer: Viewer, now: Date) {
  const staleBefore = new Date(now.getTime() - 12 * 3_600_000);
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT cs.id, c.title AS subject, g.name AS group_name, cr.capacity, cs.started_at,
           (SELECT COUNT(*) FROM session_participants sp WHERE sp.session_id = cs.id AND sp.left_at IS NULL) AS participants
    ${SESSIONS_FROM}
    JOIN classrooms cr ON cr.id = cs.classroom_id
    WHERE ${scopeSql(viewer)} AND cs.ended_at IS NULL AND cs.started_at >= ${staleBefore}
    ORDER BY participants DESC
    LIMIT 200`);
  return rows.map((r) => ({
    id: String(r.id),
    subject: String(r.subject),
    group: String(r.group_name),
    participants: num(r.participants),
    capacity: num(r.capacity),
    startedAt: new Date(r.started_at as Date).toISOString(),
  }));
}

export async function upcomingClasses(viewer: Viewer, now: Date, limit: number) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT c.id, c.title, g.name AS group_name, u.name AS teacher_name, c.scheduled_start,
           (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS enrolled
    FROM classes c
    JOIN study_groups g ON g.id = c.group_id
    JOIN users u ON u.id = g.teacher_id
    WHERE ${scopeSql(viewer)} AND c.status = 'scheduled' AND c.scheduled_start > ${now}
    ORDER BY c.scheduled_start
    LIMIT ${limit}`);
  return rows.map((r) => ({
    id: String(r.id),
    subject: String(r.title),
    group: String(r.group_name),
    teacherName: String(r.teacher_name),
    startsAt: new Date(r.scheduled_start as Date).toISOString(),
    enrolledStudents: num(r.enrolled),
  }));
}

export async function groupActivity(viewer: Viewer, start: Date, end: Date, limit: number) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT g.id, g.name, COALESCE(gc.name, 'Otros') AS category,
           (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS enrolled,
           COUNT(*) AS sessions,
           AVG((SELECT COUNT(*) FROM session_participants sp WHERE sp.session_id = cs.id)) AS avg_participants
    ${SESSIONS_FROM}
    LEFT JOIN group_categories gc ON gc.id = g.category_id
    WHERE ${scopeSql(viewer)} AND cs.started_at >= ${start} AND cs.started_at < ${end}
    GROUP BY g.id, g.name, gc.name
    ORDER BY sessions DESC
    LIMIT ${limit}`);
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    category: String(r.category),
    enrolledStudents: num(r.enrolled),
    sessions: num(r.sessions),
    avgParticipants: round1(num(r.avg_participants)),
  }));
}

/** Grupos activos cuya última sesión (o su creación, si nunca tuvieron) fue hace `minDays` días o más. */
export async function inactiveGroups(viewer: Viewer, now: Date, minDays: number, limit: number) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT g.id, g.name, TIMESTAMPDIFF(DAY, COALESCE(MAX(cs.started_at), g.created_at), ${now}) AS days
    FROM study_groups g
    LEFT JOIN classes c ON c.group_id = g.id
    LEFT JOIN class_sessions cs ON cs.class_id = c.id
    WHERE ${scopeSql(viewer)} AND g.status = 'active'
    GROUP BY g.id, g.name, g.created_at
    HAVING days >= ${minDays}
    ORDER BY days DESC
    LIMIT ${limit}`);
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), daysWithoutClass: num(r.days) }));
}

export async function summaryTotals(viewer: Viewer) {
  const r = await one(Prisma.sql`
    SELECT
      (SELECT COUNT(*) FROM classes c JOIN study_groups g ON g.id = c.group_id
        WHERE ${scopeSql(viewer)} AND c.status <> 'cancelled') AS classes,
      (SELECT COUNT(*) FROM study_groups g WHERE ${scopeSql(viewer)} AND g.status = 'active') AS groups_total,
      (SELECT COUNT(*) FROM saved_boards b JOIN classes c ON c.id = b.class_id JOIN study_groups g ON g.id = c.group_id
        WHERE ${scopeSql(viewer)}) AS boards`);
  const classrooms =
    viewer.scope === "global"
      ? await prisma.classroom.count()
      : await prisma.classroom.count({ where: { group: { teacherId: viewer.userId } } });
  return {
    totalClasses: num(r.classes),
    totalGroups: num(r.groups_total),
    savedBoards: num(r.boards),
    classrooms,
  };
}

// ── Exclusivo de administrador ───────────────────────────────────────────────

export async function usersByRole() {
  const rows = await prisma.user.groupBy({ by: ["role"], _count: { _all: true } });
  return rows.map((r) => ({ role: r.role, count: r._count._all }));
}

export async function recentUsers(limit: number) {
  const users = await prisma.user.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, name: true, email: true, role: true, createdAt: true, status: true },
  });
  return users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    registeredAt: u.createdAt.toISOString(),
    status: u.status,
  }));
}

export async function healthWindow(since: Date) {
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS total, SUM(ok) AS ok_total, AVG(CASE WHEN ok THEN latency_ms END) AS latency
    FROM service_health_checks WHERE checked_at >= ${since}`);
  const latest = await prisma.serviceHealthCheck.findFirst({ orderBy: { checkedAt: "desc" }, select: { ok: true } });
  return { total: num(r.total), ok: num(r.ok_total), latencyMs: Math.round(num(r.latency)), latestOk: latest?.ok ?? null };
}

export async function reconnectionRate(start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS total, SUM(sp.reconnections > 0) AS reconnected
    FROM session_participants sp JOIN class_sessions cs ON cs.id = sp.session_id
    WHERE cs.started_at >= ${start} AND cs.started_at < ${end}`);
  const total = num(r.total);
  return total > 0 ? round1((num(r.reconnected) / total) * 100) : 0;
}
