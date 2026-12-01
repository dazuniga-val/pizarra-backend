import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";

/**
 * Lectura del poseedor del lápiz.
 *
 * CONTRATO con Aula - Control del lápiz (Elias): ese módulo es dueño de asignar, soltar y retirar el lápiz.
 *   Redis `pencil:<sesión>` → JSON `{ "holderId": "<uuid>" | null, "holderName": "<nombre>" | null }`
 *   y, al cambiarlo, difunde en la sala el mensaje `pencil.changed` con ese mismo objeto.
 * Mientras la clave no exista, el lápiz lo tiene el profesor de la sesión (regla por defecto).
 */
export type PencilState = {
  holderId: string | null;
  holderName: string | null;
  /** Opcional (Control del lápiz): epoch ms en que caduca la posesión; `null`/ausente = sin caducidad. */
  expiresAt?: number | null;
};

export const pencilKey = (sessionId: string) => `pencil:${sessionId}`;

/** Dibuja únicamente el titular vigente, independientemente de su rol. */
export async function holdsPencil(sessionId: string, teacherId: string | null, userId: string, _role?: string): Promise<boolean> {
  const raw = await redis.get(pencilKey(sessionId));
  if (!raw) return teacherId === userId;
  const state = JSON.parse(raw) as PencilState;
  return state.holderId === userId && (state.expiresAt == null || state.expiresAt > Date.now());
}

/** Profesor de la sesión o administrador: gestiona páginas, limpieza y versiones. Dibujar exige el lápiz. */
export function isBoardModerator(teacherId: string | null, user: { id: string; role: string }): boolean {
  return user.role === "admin" || (teacherId !== null && teacherId === user.id);
}

export async function getPencil(sessionId: string, teacherId: string | null): Promise<PencilState> {
  try {
    const raw = await redis.get(pencilKey(sessionId));
    if (raw) return JSON.parse(raw) as PencilState;
  } catch {
    // Sin Redis se aplica la regla por defecto.
  }
  if (!teacherId) return { holderId: null, holderName: null };
  const teacher = await prisma.user.findUnique({ where: { id: teacherId }, select: { name: true } });
  return { holderId: teacherId, holderName: teacher?.name ?? null };
}
