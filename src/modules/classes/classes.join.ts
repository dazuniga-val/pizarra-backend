import { z } from "zod";
import type { AuthUser } from "../../auth/session.js";
import { HttpError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";

/**
 * Entrar a una clase con código (accessMode = "code").
 * No se agrega al usuario al grupo: se guarda un permiso temporal en Redis
 * `class:access:<classId>:<userId>` (24 h) que `resolveLiveSession` consulta.
 */
export const CLASS_ACCESS_TTL_SECONDS = 24 * 60 * 60;
export const classAccessKey = (classId: string, userId: string) => `class:access:${classId}:${userId}`;

export const JoinClassSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .min(4, "Ingresa el código de la clase.")
    .max(12, "Máximo 12 caracteres."),
});

export type JoinClassResult = { classId: string; classroomId: string | null; title: string; status: string };

/** ¿El usuario canjeó el código de esta clase? Un fallo de Redis equivale a "no". */
export async function hasClassAccess(classId: string, userId: string): Promise<boolean> {
  try {
    return (await redis.exists(classAccessKey(classId, userId))) === 1;
  } catch {
    return false;
  }
}

export async function joinClassByCode(user: AuthUser, code: string): Promise<JoinClassResult> {
  const found = await prisma.scheduledClass.findUnique({
    where: { accessCode: code },
    select: { id: true, title: true, status: true, accessMode: true, classroomId: true },
  });
  if (!found || found.accessMode !== "code") {
    throw new HttpError(404, "invalid_code", "El código no corresponde a ninguna clase.");
  }
  if (found.status !== "open" && found.status !== "scheduled") {
    throw new HttpError(409, "invalid_status", "La clase ya terminó o fue cancelada.");
  }
  try {
    await redis.set(classAccessKey(found.id, user.id), "1", "EX", CLASS_ACCESS_TTL_SECONDS);
  } catch {
    throw new HttpError(503, "service_unavailable", "El servicio no está disponible. Inténtalo más tarde.");
  }
  return { classId: found.id, classroomId: found.classroomId, title: found.title, status: found.status };
}
