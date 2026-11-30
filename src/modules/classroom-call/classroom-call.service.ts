import type { AuthUser } from "../../auth/session.js";
import { HttpError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";
import type { LiveSession } from "./classroom-call.access.js";
import type { ClassSessionDto, ParticipantDto, ParticipantState } from "./classroom-call.types.js";

/** Capacidad de alumnos (60). El profesor no cuenta en el límite (RN-CALL-001). */
const STUDENT_CAPACITY = 60;
/** La presencia en Redis caduca si nadie la toca en 12 h (sesiones abandonadas). */
const PRESENCE_TTL_SECONDS = 12 * 60 * 60;

const presenceKey = (sessionId: string) => `classroom:${sessionId}:presence`;
const connectionsKey = (sessionId: string) => `classroom:${sessionId}:connections`;

/** Incluye otras pestañas del usuario que sale y cualquier otro docente o administrador. */
export async function hasOtherClassAuthority(sessionId: string, leavingUserId: string): Promise<boolean> {
  const [entries, connections] = await Promise.all([
    redis.hvals(presenceKey(sessionId)),
    redis.hget(connectionsKey(sessionId), leavingUserId),
  ]);
  if (Number(connections ?? 0) > 1) return true;
  return entries.some((raw) => {
    const participant = JSON.parse(raw) as ParticipantDto;
    return participant.id !== leavingUserId && (participant.role === "admin" || participant.role === "profesor");
  });
}

// ── Presencia (estado temporal en Redis) ─────────────────────────────────────

export async function listPresence(sessionId: string, strict = false): Promise<ParticipantDto[]> {
  try {
    const entries = await redis.hvals(presenceKey(sessionId));
    return entries.map((raw) => JSON.parse(raw) as ParticipantDto);
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

async function writePresence(sessionId: string, participant: ParticipantDto) {
  await redis.hset(presenceKey(sessionId), participant.id, JSON.stringify(participant));
  await redis.expire(presenceKey(sessionId), PRESENCE_TTL_SECONDS);
}

/** Registra una conexión. Devuelve el participante y si es su primera conexión activa. */
export async function connectPresence(sessionId: string, user: AuthUser): Promise<{ participant: ParticipantDto; first: boolean }> {
  const connections = await redis.hincrby(connectionsKey(sessionId), user.id, 1);
  await redis.expire(connectionsKey(sessionId), PRESENCE_TTL_SECONDS);

  const existing = await redis.hget(presenceKey(sessionId), user.id);
  const participant: ParticipantDto = existing
    ? { ...(JSON.parse(existing) as ParticipantDto), connection: "online" }
    : { id: user.id, name: user.name, role: user.role, micOn: false, camOn: true, handRaised: false, connection: "online" };
  await writePresence(sessionId, participant);
  return { participant, first: connections === 1 };
}

/** Quita una conexión. Devuelve `true` si era la última del usuario (salió de la sala). */
export async function disconnectPresence(sessionId: string, userId: string): Promise<boolean> {
  const remaining = await redis.hincrby(connectionsKey(sessionId), userId, -1);
  if (remaining > 0) return false;
  await redis.hdel(connectionsKey(sessionId), userId);
  await redis.hdel(presenceKey(sessionId), userId);
  return true;
}

export async function updatePresence(sessionId: string, userId: string, state: ParticipantState): Promise<ParticipantDto | null> {
  const existing = await redis.hget(presenceKey(sessionId), userId);
  if (!existing) return null;
  const participant = { ...(JSON.parse(existing) as ParticipantDto), ...state };
  await writePresence(sessionId, participant);
  return participant;
}

// ── Sesión y asistencia (datos durables en MySQL) ────────────────────────────

export function toSessionDto(session: LiveSession, connectedStudents: number): ClassSessionDto {
  return {
    id: session.id,
    classroomId: session.classroomId,
    subjectCode: session.groupCode ?? "AULA",
    subjectName: session.title,
    teacher: session.teacher ?? { id: "", name: "Profesor por asignar" },
    status: "live",
    startedAt: session.startedAt.toISOString(),
    studentCapacity: STUDENT_CAPACITY,
    connectedStudents,
  };
}

/** Entrada a la clase: valida el cupo y registra (o reactiva) la asistencia en `participantes_sesion`. */
export async function joinSession(session: LiveSession, user: AuthUser): Promise<void> {
  const existing = await prisma.sessionParticipant.findUnique({
    where: { sessionId_userId: { sessionId: session.id, userId: user.id } },
    select: { id: true, leftAt: true },
  });

  if (user.role === "alumno" && (!existing || existing.leftAt)) {
    const present = await prisma.sessionParticipant.count({
      where: { sessionId: session.id, leftAt: null, user: { role: "alumno" }, NOT: { userId: user.id } },
    });
    if (present >= STUDENT_CAPACITY) {
      throw new HttpError(409, "full", "El aula está llena (60 alumnos). Intenta más tarde.");
    }
  }

  const now = new Date();
  if (!existing) {
    await prisma.sessionParticipant.create({ data: { sessionId: session.id, userId: user.id, joinedAt: now } });
  } else if (existing.leftAt) {
    await prisma.sessionParticipant.update({
      where: { id: existing.id },
      data: { leftAt: null, reconnections: { increment: 1 } },
    });
  }
}

export async function markLeft(sessionId: string, userId: string): Promise<void> {
  await prisma.sessionParticipant.updateMany({ where: { sessionId, userId, leftAt: null }, data: { leftAt: new Date() } });
}

export function countStudents(participants: ParticipantDto[]): number {
  return participants.filter((p) => p.role === "alumno").length;
}
