import { Prisma } from "../../generated/prisma/client.js";
import { env } from "../../config/env.js";
import { prisma } from "../../lib/prisma.js";
import type { DashboardScope } from "./admin-dashboard.types.js";

/**
 * Consultas de agregación del Dashboard Admin (MySQL 8).
 * - El SQL usa los nombres REALES de la base de datos, que están en español
 *   (tablas, columnas y valores de enums; ver server/prisma/schema.prisma).
 * - Todos los valores se envían como parámetros mediante `Prisma.sql` (sin concatenar texto).
 * - Las fechas se guardan en UTC; se agrupan por día/hora local con CONVERT_TZ(…, '+00:00', TZ_OFFSET).
 * - El alcance `own-groups` se aplica en SQL: solo grupos cuyo `profesor_id` es el usuario.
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
  return scope === "own-groups" ? Prisma.sql`g.profesor_id = ${userId}` : Prisma.sql`1 = 1`;
}

const localTime = (column: Prisma.Sql) => Prisma.sql`CONVERT_TZ(${column}, '+00:00', ${env.TZ_OFFSET})`;

/** Sesiones con su clase y grupo, filtradas por alcance. */
const SESSIONS_FROM = Prisma.sql`
  FROM sesiones_clase cs
  JOIN clases c ON c.id = cs.clase_id
  JOIN grupos g ON g.id = c.grupo_id`;

async function one(query: Prisma.Sql): Promise<Row> {
  const rows = await prisma.$queryRaw<Row[]>(query);
  return rows[0] ?? {};
}

// ── Indicadores principales ──────────────────────────────────────────────────

export async function countUsersAt(start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(creado_en < ${end}) AS cur, SUM(creado_en < ${start}) AS prev FROM usuarios`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

export async function countEnrolledAt(viewer: Viewer, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT COUNT(DISTINCT CASE WHEN mg.unido_en < ${end} THEN mg.usuario_id END) AS cur,
           COUNT(DISTINCT CASE WHEN mg.unido_en < ${start} THEN mg.usuario_id END) AS prev
    FROM miembros_grupo mg JOIN grupos g ON g.id = mg.grupo_id
    WHERE ${scopeSql(viewer)} AND g.estado = 'activo'`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

export async function countGroupsAt(viewer: Viewer, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(g.creado_en < ${end}) AS cur, SUM(g.creado_en < ${start}) AS prev
    FROM grupos g WHERE ${scopeSql(viewer)} AND g.estado = 'activo'`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

/** Sesiones en vivo realizadas en el periodo y en el anterior. */
export async function countSessions(viewer: Viewer, previousStart: Date, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(cs.iniciada_en >= ${start}) AS cur, SUM(cs.iniciada_en < ${start}) AS prev
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.iniciada_en >= ${previousStart} AND cs.iniciada_en < ${end}`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

/** Clases activas: programadas en el periodo y no canceladas (se hayan impartido o no). */
export async function countScheduledClasses(viewer: Viewer, previousStart: Date, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT SUM(c.inicio_programado >= ${start}) AS cur, SUM(c.inicio_programado < ${start}) AS prev
    FROM clases c JOIN grupos g ON g.id = c.grupo_id
    WHERE ${scopeSql(viewer)} AND c.estado <> 'cancelada'
      AND c.inicio_programado >= ${previousStart} AND c.inicio_programado < ${end}`);
  return { value: num(r.cur), previousValue: num(r.prev) };
}

// ── Participación ────────────────────────────────────────────────────────────

/** Ocupación (% de la capacidad), duración promedio (min) y turnos de lápiz por sesión. */
export async function sessionEngagement(viewer: Viewer, start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS sessions,
           AVG(p.participantes / a.capacidad) * 100 AS occupancy,
           AVG(CASE WHEN p.finalizada_en IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, p.iniciada_en, p.finalizada_en) END) AS duration,
           SUM(p.turnos_lapiz) AS pencil_turns
    FROM (
      SELECT cs.id, cs.aula_id, cs.iniciada_en, cs.finalizada_en,
             (SELECT COUNT(*) FROM participantes_sesion ps WHERE ps.sesion_id = cs.id) AS participantes,
             (SELECT COUNT(*) FROM eventos_sesion e WHERE e.sesion_id = cs.id AND e.tipo = 'lapiz_asignado') AS turnos_lapiz
      ${SESSIONS_FROM}
      WHERE ${scopeSql(viewer)} AND cs.iniciada_en >= ${start} AND cs.iniciada_en < ${end}
    ) p
    JOIN aulas a ON a.id = p.aula_id`);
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
           SUM(EXISTS (SELECT 1 FROM sesiones_clase s WHERE s.clase_id = c.id)) AS held
    FROM clases c JOIN grupos g ON g.id = c.grupo_id
    WHERE ${scopeSql(viewer)} AND c.estado <> 'cancelada'
      AND c.inicio_programado >= ${start} AND c.inicio_programado < ${until}`);
  const total = num(r.total);
  return total > 0 ? round1((num(r.held) / total) * 100) : 0;
}

// ── Series y distribuciones ──────────────────────────────────────────────────

export async function dailyClasses(viewer: Viewer, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT DATE_FORMAT(${localTime(Prisma.sql`cs.iniciada_en`)}, '%Y-%m-%d') AS day,
           COUNT(DISTINCT cs.clase_id) AS classes
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.iniciada_en >= ${start} AND cs.iniciada_en < ${end}
    GROUP BY day`);
  return new Map(rows.map((r) => [String(r.day), num(r.classes)]));
}

export async function peakHours(viewer: Viewer, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT WEEKDAY(${localTime(Prisma.sql`cs.iniciada_en`)}) AS weekday,
           HOUR(${localTime(Prisma.sql`cs.iniciada_en`)}) AS hour,
           COUNT(*) AS sessions
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.iniciada_en >= ${start} AND cs.iniciada_en < ${end}
    GROUP BY weekday, hour`);
  return rows.map((r) => ({ weekday: num(r.weekday), hour: num(r.hour), sessions: num(r.sessions) }));
}

export async function groupDistribution(viewer: Viewer) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT COALESCE(cg.nombre, 'Otros') AS category, COUNT(*) AS total
    FROM grupos g LEFT JOIN categorias_grupo cg ON cg.id = g.categoria_id
    WHERE ${scopeSql(viewer)} AND g.estado = 'activo'
    GROUP BY category
    ORDER BY total DESC`);
  return rows.map((r) => ({ category: String(r.category), groups: num(r.total) }));
}

export async function toolUsage(viewer: Viewer, start: Date, end: Date) {
  const used = (tipo: string) =>
    Prisma.sql`SUM(EXISTS (SELECT 1 FROM eventos_sesion e WHERE e.sesion_id = cs.id AND e.tipo = ${tipo}))`;
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS total,
           ${used("pizarron_abierto")} AS whiteboard,
           ${used("pantalla_compartida_iniciada")} AS screen_share,
           ${used("camara_encendida")} AS cameras,
           SUM(EXISTS (
             SELECT 1 FROM eventos_sesion e JOIN usuarios u ON u.id = e.usuario_destino_id
             WHERE e.sesion_id = cs.id AND e.tipo = 'lapiz_asignado' AND u.rol = 'alumno'
           )) AS pencil_students
    ${SESSIONS_FROM}
    WHERE ${scopeSql(viewer)} AND cs.iniciada_en >= ${start} AND cs.iniciada_en < ${end}`);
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
    SELECT cs.id, c.titulo AS subject, g.nombre AS group_name, a.capacidad AS capacity, cs.iniciada_en AS started_at,
           (SELECT COUNT(*) FROM participantes_sesion ps WHERE ps.sesion_id = cs.id AND ps.salida_en IS NULL) AS participants
    ${SESSIONS_FROM}
    JOIN aulas a ON a.id = cs.aula_id
    WHERE ${scopeSql(viewer)} AND cs.finalizada_en IS NULL AND cs.iniciada_en >= ${staleBefore}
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
    SELECT c.id, c.titulo AS title, g.nombre AS group_name, u.nombre AS teacher_name, c.inicio_programado AS starts_at,
           (SELECT COUNT(*) FROM miembros_grupo mg WHERE mg.grupo_id = g.id) AS enrolled
    FROM clases c
    JOIN grupos g ON g.id = c.grupo_id
    JOIN usuarios u ON u.id = g.profesor_id
    WHERE ${scopeSql(viewer)} AND c.estado = 'programada' AND c.inicio_programado > ${now}
    ORDER BY c.inicio_programado
    LIMIT ${limit}`);
  return rows.map((r) => ({
    id: String(r.id),
    subject: String(r.title),
    group: String(r.group_name),
    teacherName: String(r.teacher_name),
    startsAt: new Date(r.starts_at as Date).toISOString(),
    enrolledStudents: num(r.enrolled),
  }));
}

export async function groupActivity(viewer: Viewer, start: Date, end: Date, limit: number) {
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT g.id, g.nombre AS name, COALESCE(cg.nombre, 'Otros') AS category,
           (SELECT COUNT(*) FROM miembros_grupo mg WHERE mg.grupo_id = g.id) AS enrolled,
           COUNT(*) AS sessions,
           AVG((SELECT COUNT(*) FROM participantes_sesion ps WHERE ps.sesion_id = cs.id)) AS avg_participants
    ${SESSIONS_FROM}
    LEFT JOIN categorias_grupo cg ON cg.id = g.categoria_id
    WHERE ${scopeSql(viewer)} AND cs.iniciada_en >= ${start} AND cs.iniciada_en < ${end}
    GROUP BY g.id, g.nombre, cg.nombre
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
    SELECT g.id, g.nombre AS name, TIMESTAMPDIFF(DAY, COALESCE(MAX(cs.iniciada_en), g.creado_en), ${now}) AS days
    FROM grupos g
    LEFT JOIN clases c ON c.grupo_id = g.id
    LEFT JOIN sesiones_clase cs ON cs.clase_id = c.id
    WHERE ${scopeSql(viewer)} AND g.estado = 'activo'
    GROUP BY g.id, g.nombre, g.creado_en
    HAVING days >= ${minDays}
    ORDER BY days DESC
    LIMIT ${limit}`);
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), daysWithoutClass: num(r.days) }));
}

export async function summaryTotals(viewer: Viewer) {
  const r = await one(Prisma.sql`
    SELECT
      (SELECT COUNT(*) FROM clases c JOIN grupos g ON g.id = c.grupo_id
        WHERE ${scopeSql(viewer)} AND c.estado <> 'cancelada') AS classes,
      (SELECT COUNT(*) FROM grupos g WHERE ${scopeSql(viewer)} AND g.estado = 'activo') AS groups_total,
      (SELECT COUNT(*) FROM tableros_guardados t JOIN clases c ON c.id = t.clase_id JOIN grupos g ON g.id = c.grupo_id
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
    SELECT COUNT(*) AS total, SUM(correcto) AS ok_total, AVG(CASE WHEN correcto THEN latencia_ms END) AS latency
    FROM verificaciones_salud WHERE verificado_en >= ${since}`);
  const latest = await prisma.serviceHealthCheck.findFirst({ orderBy: { checkedAt: "desc" }, select: { ok: true } });
  return { total: num(r.total), ok: num(r.ok_total), latencyMs: Math.round(num(r.latency)), latestOk: latest?.ok ?? null };
}

export async function reconnectionRate(start: Date, end: Date) {
  const r = await one(Prisma.sql`
    SELECT COUNT(*) AS total, SUM(ps.reconexiones > 0) AS reconnected
    FROM participantes_sesion ps JOIN sesiones_clase cs ON cs.id = ps.sesion_id
    WHERE cs.iniciada_en >= ${start} AND cs.iniciada_en < ${end}`);
  const total = num(r.total);
  return total > 0 ? round1((num(r.reconnected) / total) * 100) : 0;
}
