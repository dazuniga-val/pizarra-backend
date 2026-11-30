/**
 * DATOS DE DEMOSTRACIÓN para desarrollo. Todo es ficticio (dominio example.edu.mx).
 * Borra y vuelve a crear el contenido de las tablas base. Se niega a correr en producción.
 *
 * Usuarios de prueba (contraseña de todos: Demo1234!):
 *   admin.demo      → admin
 *   profesor.demo   → profesor (con 3 grupos)
 *   alumno.demo     → alumno
 */
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import type { Prisma } from "../src/generated/prisma/client.js";

if (env.NODE_ENV === "production") throw new Error("El seed de demostración no se ejecuta en producción.");

const DEMO_PASSWORD = "Demo1234!";
const NOW = new Date();
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;

// PRNG determinista (mulberry32) para que el seed sea reproducible.
let state = 20261125;
function rand(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min: number, max: number) => Math.floor(min + rand() * (max - min + 1));
const chance = (p: number) => rand() < p;
const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
function sample<T>(items: readonly T[], count: number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, count);
}

/** Instante UTC de una fecha y hora locales (TZ_OFFSET). */
function localAt(base: Date, hour: number, minute = 0): Date {
  const shifted = new Date(base.getTime() + offsetMs());
  const isoDate = shifted.toISOString().slice(0, 10);
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return new Date(`${isoDate}T${hh}:${mm}:00${env.TZ_OFFSET}`);
}
function offsetMs(): number {
  const sign = env.TZ_OFFSET.startsWith("-") ? -1 : 1;
  return sign * (Number(env.TZ_OFFSET.slice(1, 3)) * 60 + Number(env.TZ_OFFSET.slice(4, 6))) * MIN;
}

function hashPassword(password: string): string {
  // Formato provisional; el algoritmo definitivo lo decide el módulo Login.
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${scryptSync(password, salt, 64).toString("hex")}`;
}

async function insertInChunks<T>(insert: (rows: T[]) => Promise<unknown>, rows: T[], size = 1000) {
  for (let i = 0; i < rows.length; i += size) await insert(rows.slice(i, i + size));
}

const FIRST_NAMES = ["Ana", "Luis", "María", "Jorge", "Sofía", "Diego", "Valeria", "Carlos", "Fernanda", "Miguel", "Daniela", "Andrés", "Paola", "Ricardo", "Lucía", "Emilio"];
const LAST_NAMES = ["Demo", "Prueba", "Ejemplo", "Muestra", "Ficticio", "Simulado"];
const SUBJECTS = [
  "Matemáticas I", "Programación I", "Laravel Avanzado", "Bases de Datos", "Cálculo Diferencial",
  "Estadística Aplicada", "Habilidades Gerenciales", "Comunicación Oral y Escrita", "Finanzas Corporativas",
  "Inglés II", "Ética Profesional", "Química General", "Programación Web", "Redes de Computadoras",
];
const CATEGORY_NAMES = ["Licenciatura", "Ingeniería", "Posgrado"] as const;
/** Horas locales de inicio de clase. */
const CLASS_HOURS = [8, 9, 11, 13, 17, 18, 19, 20];
/** Grupos donde se inscribe alumno.demo: 5 tiene sesión en vivo; 1, 4 y 6 tienen clases lun/mié y mar/jue. */
const STUDENT_DEMO_GROUPS = [1, 4, 5, 6];

async function reset() {
  // Orden inverso a las dependencias.
  await prisma.sessionEvent.deleteMany();
  await prisma.sessionParticipant.deleteMany();
  await prisma.savedBoard.deleteMany();
  await prisma.classSession.deleteMany();
  await prisma.scheduledClass.deleteMany();
  await prisma.classroom.deleteMany();
  await prisma.groupMember.deleteMany();
  await prisma.group.deleteMany();
  await prisma.groupCategory.deleteMany();
  await prisma.user.deleteMany();
  await prisma.serviceHealthCheck.deleteMany();
}

async function main() {
  await reset();
  const passwordHash = hashPassword(DEMO_PASSWORD);

  // ── Usuarios ──
  const users: Prisma.UserCreateManyInput[] = [];
  const addUser = (username: string, role: "admin" | "profesor" | "alumno", daysAgo: number, name?: string) => {
    const id = randomUUID();
    users.push({
      id,
      name: name ?? `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)} ${pick(LAST_NAMES)}`,
      username,
      email: `${username}@example.edu.mx`,
      passwordHash,
      role,
      area: role === "alumno" ? null : "DTI - UVEG",
      status: role === "alumno" && chance(0.04) ? pick(["inactive", "pending"] as const) : "active",
      createdAt: new Date(NOW.getTime() - daysAgo * DAY - between(0, 23) * HOUR),
    });
    return id;
  };

  addUser("admin.demo", "admin", 200, "Administrador Demo");
  for (let i = 1; i <= 3; i++) addUser(`admin${i}.demo`, "admin", between(150, 200));
  const teacherDemo = addUser("profesor.demo", "profesor", 190, "Profesor Demo");
  const teachers = [teacherDemo];
  for (let i = 1; i <= 13; i++) teachers.push(addUser(`profesor${i}.demo`, "profesor", between(120, 190)));
  const studentDemo = addUser("alumno.demo", "alumno", 180, "Alumno Demo");
  // Siempre activo: el estado aleatorio de los alumnos podría dejarlo inactivo y sin acceso a la API.
  users.find((u) => u.id === studentDemo)!.status = "active";
  const students: string[] = [];
  for (let i = 1; i <= 520; i++) {
    // Más registros recientes para que la tendencia de usuarios sea visible.
    const daysAgo = i > 480 ? between(0, 13) : between(14, 180);
    students.push(addUser(`alumno${i}.demo`, "alumno", daysAgo));
  }
  // Los usuarios inactivos o pendientes no se inscriben en grupos.
  const activeStudents = students.filter((id) => users.find((u) => u.id === id)!.status === "active");
  await insertInChunks((rows) => prisma.user.createMany({ data: rows }), users);

  // ── Categorías y grupos ──
  const categories = await Promise.all(CATEGORY_NAMES.map((name) => prisma.groupCategory.create({ data: { name } })));

  type SeedGroup = { id: string; name: string; teacherId: string; members: string[]; createdAt: Date; inactiveDays: number };
  const groups: SeedGroup[] = [];
  const groupRows: Prisma.GroupCreateManyInput[] = [];
  const memberRows: Prisma.GroupMemberCreateManyInput[] = [];
  const classroomRows: Prisma.ClassroomCreateManyInput[] = [];
  const classroomOf = new Map<string, string>();

  const groupCount = 30;
  for (let i = 0; i < groupCount; i++) {
    const teacherId = i < 3 ? teacherDemo : teachers[1 + (i % (teachers.length - 1))]!;
    const subject = SUBJECTS[i % SUBJECTS.length]!;
    const id = randomUUID();
    const createdAt = new Date(NOW.getTime() - between(100, 160) * DAY);
    // El primer grupo del profesor demo es grande (casi lleno) para probar la alerta de capacidad.
    const size = i === 0 ? 60 : between(18, 58);
    const members = sample(activeStudents, size);
    // alumno.demo se inscribe en algunos grupos: Dashboard Alumno (1, 4, 5 y 6) y Aula - Llamada/Pizarra
    // (grupo 5: clase en vivo y con cupo, ver abajo).
    if (STUDENT_DEMO_GROUPS.includes(i) && !members.includes(studentDemo)) members.push(studentDemo);
    // Dos grupos sin clases recientes para la alerta de inactividad.
    const inactiveDays = i === 7 ? 21 : i === 2 ? 16 : 0;
    const name = `${subject} — Grupo ${String.fromCharCode(65 + Math.floor(i / SUBJECTS.length))}`;
    groups.push({ id, name, teacherId, members, createdAt, inactiveDays });
    groupRows.push({
      id,
      name,
      code: `GRP${String(i + 1).padStart(4, "0")}`,
      categoryId: i % 7 === 6 ? null : pick(categories).id,
      teacherId,
      createdAt,
    });
    for (const userId of members) {
      memberRows.push({ groupId: id, userId, joinedAt: new Date(createdAt.getTime() + between(0, 20) * DAY) });
    }
    const classroomId = randomUUID();
    classroomOf.set(id, classroomId);
    classroomRows.push({ id: classroomId, name: `Aula ${name}`, capacity: 61, groupId: id, createdAt });
  }
  await prisma.group.createMany({ data: groupRows });
  await insertInChunks((rows) => prisma.groupMember.createMany({ data: rows }), memberRows);
  await prisma.classroom.createMany({ data: classroomRows });

  // ── Clases, sesiones, participantes y eventos ──
  const classRows: Prisma.ScheduledClassCreateManyInput[] = [];
  const sessionRows: Prisma.ClassSessionCreateManyInput[] = [];
  const participantRows: Prisma.SessionParticipantCreateManyInput[] = [];
  const eventRows: Prisma.SessionEventCreateManyInput[] = [];
  const boardRows: Prisma.SavedBoardCreateManyInput[] = [];

  function addSession(group: SeedGroup, classId: string, startedAt: Date, open: boolean) {
    const sessionId = randomUUID();
    const duration = between(40, 75) * MIN;
    const endedAt = open ? null : new Date(startedAt.getTime() + duration);
    sessionRows.push({ id: sessionId, classId, classroomId: classroomOf.get(group.id)!, startedById: group.teacherId, startedAt, endedAt });

    const ratio = open && group.members.length >= 60 ? 0.95 : 0.55 + rand() * 0.4;
    const present = sample(group.members, Math.round(group.members.length * ratio));
    for (const userId of [group.teacherId, ...present]) {
      participantRows.push({
        sessionId,
        userId,
        joinedAt: new Date(startedAt.getTime() + between(0, 8) * MIN),
        leftAt: endedAt,
        reconnections: chance(0.04) ? between(1, 3) : 0,
      });
    }

    const at = (minutes: number) => new Date(startedAt.getTime() + minutes * MIN);
    const event = (type: Prisma.SessionEventCreateManyInput["type"], minutes: number, targetUserId?: string) =>
      eventRows.push({ sessionId, type, actorId: group.teacherId, targetUserId: targetUserId ?? null, occurredAt: at(minutes) });

    if (chance(0.85)) event("camera_on", 1);
    if (chance(0.7)) event("whiteboard_opened", between(3, 15));
    if (chance(0.55)) event("screen_share_started", between(2, 20));
    const turns = chance(0.75) ? between(2, 12) : 0;
    for (let t = 0; t < turns; t++) {
      const target = chance(0.8) && present.length > 0 ? pick(present) : group.teacherId;
      event("pencil_granted", between(5, 40), target);
      event("pencil_released", between(41, 45), target);
    }
    if (!open && chance(0.18)) {
      boardRows.push({ classId, sessionId, title: `Tablero ${startedAt.toISOString().slice(0, 10)}`, createdById: group.teacherId, createdAt: endedAt! });
    }
  }

  for (const [index, group] of groups.entries()) {
    const weekdays = index % 2 === 0 ? [0, 2] : [1, 3]; // lun/mié o mar/jue
    const hour = CLASS_HOURS[index % CLASS_HOURS.length]!;
    const subject = group.name.split(" — ")[0]!;
    const firstDay = Math.ceil((group.createdAt.getTime() - NOW.getTime()) / DAY) + 7;

    for (let d = firstDay; d <= 14; d++) {
      const day = new Date(NOW.getTime() + d * DAY);
      const weekday = (new Date(day.getTime() + offsetMs()).getUTCDay() + 6) % 7;
      if (!weekdays.includes(weekday)) continue;

      const scheduledStart = localAt(day, hour);
      const past = scheduledStart.getTime() + 90 * MIN < NOW.getTime();
      const withinInactivity = group.inactiveDays > 0 && scheduledStart.getTime() > NOW.getTime() - group.inactiveDays * DAY && past;
      const cancelled = past && (withinInactivity || chance(0.03));
      const classId = randomUUID();
      classRows.push({
        id: classId,
        groupId: group.id,
        classroomId: classroomOf.get(group.id)!,
        title: subject,
        scheduledStart,
        scheduledEnd: new Date(scheduledStart.getTime() + 60 * MIN),
        status: cancelled ? "cancelled" : past ? "closed" : "scheduled",
        createdById: group.teacherId,
        createdAt: group.createdAt,
      });
      if (past && !cancelled && chance(0.93)) {
        addSession(group, classId, new Date(scheduledStart.getTime() + between(0, 10) * MIN), false);
      }
    }
  }

  // Sesiones en vivo ahora mismo (incluye el grupo grande del profesor demo).
  for (const group of [groups[0]!, groups[5]!, groups[11]!, groups[18]!]) {
    const classId = randomUUID();
    const startedAt = new Date(NOW.getTime() - between(5, 40) * MIN);
    classRows.push({
      id: classId,
      groupId: group.id,
      classroomId: classroomOf.get(group.id)!,
      title: group.name.split(" — ")[0]!,
      scheduledStart: startedAt,
      scheduledEnd: new Date(startedAt.getTime() + 60 * MIN),
      status: "open",
      createdById: group.teacherId,
      createdAt: group.createdAt,
    });
    addSession(group, classId, startedAt, true);
  }

  await insertInChunks((rows) => prisma.scheduledClass.createMany({ data: rows }), classRows);
  await insertInChunks((rows) => prisma.classSession.createMany({ data: rows }), sessionRows);
  await insertInChunks((rows) => prisma.sessionParticipant.createMany({ data: rows }), participantRows);
  await insertInChunks((rows) => prisma.sessionEvent.createMany({ data: rows }), eventRows);
  await prisma.savedBoard.createMany({ data: boardRows });

  // ── Verificaciones de salud de las últimas 24 h (cada 10 min, con una falla) ──
  const checks: Prisma.ServiceHealthCheckCreateManyInput[] = [];
  for (let i = 144; i >= 1; i--) {
    checks.push({ ok: i !== 37, latencyMs: between(35, 120), checkedAt: new Date(NOW.getTime() - i * 10 * MIN) });
  }
  await prisma.serviceHealthCheck.createMany({ data: checks });

  console.log(
    `Seed listo: ${users.length} usuarios, ${groups.length} grupos, ${classRows.length} clases, ` +
      `${sessionRows.length} sesiones, ${participantRows.length} participaciones, ${eventRows.length} eventos.`,
  );
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
