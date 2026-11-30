import { createHash, randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { z } from "zod";
import { HttpError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";
import { frontUrl, getMailer } from "./auth.mailer.js";
import { hashPassword } from "./auth.password.js";

/**
 * Recuperación de contraseña.
 *   - forgot: siempre responde igual (no revela si la cuenta existe). Límite: 3 solicitudes por
 *     identificador y 10 por IP cada 15 min (Redis). Token de un solo uso, 30 min, guardado como
 *     hash SHA-256 en `auth:reset:<hash>` → userId.
 *   - reset: valida el token, cambia la contraseña, borra el token y cierra TODAS las sesiones del usuario.
 */
const TOKEN_TTL_SECONDS = 30 * 60;
const RATE_WINDOW_SECONDS = 15 * 60;
const MAX_PER_LOGIN = 3;
const MAX_PER_IP = 10;

const resetKey = (tokenHash: string) => `auth:reset:${tokenHash}`;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export const ForgotSchema = z.object({
  login: z.string().trim().toLowerCase().min(1, "Ingresa tu usuario o correo institucional.").max(190, "Máximo 190 caracteres."),
});
export const ResetSchema = z.object({
  token: z.string().trim().min(20, "El enlace no es válido.").max(200, "El enlace no es válido."),
  password: z.string().min(8, "Mínimo 8 caracteres.").max(128, "Máximo 128 caracteres."),
});

async function overLimit(key: string, max: number): Promise<boolean> {
  try {
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, RATE_WINDOW_SECONDS);
    return count > max;
  } catch {
    return true; // Sin Redis tampoco se podría guardar el token.
  }
}

export async function requestPasswordReset(login: string, ip: string, log: FastifyBaseLogger): Promise<void> {
  if ((await overLimit(`auth:forgot:ip:${ip}`, MAX_PER_IP)) || (await overLimit(`auth:forgot:login:${login}`, MAX_PER_LOGIN))) {
    log.warn({ ip }, "Recuperación de contraseña: límite alcanzado");
    return; // Respuesta idéntica para no revelar nada.
  }
  const user = await prisma.user.findFirst({
    where: login.includes("@") ? { email: login } : { username: login },
    select: { id: true, email: true, status: true },
  });
  if (!user || user.status !== "active") return;

  const token = randomBytes(32).toString("base64url");
  try {
    await redis.set(resetKey(sha256(token)), user.id, "EX", TOKEN_TTL_SECONDS);
  } catch {
    return;
  }
  const link = `${frontUrl()}/restablecer?token=${token}`;
  await getMailer()
    .send(
      {
        to: user.email,
        subject: "Restablece tu contraseña",
        text: `Para restablecer tu contraseña abre ${link} (vence en 30 minutos).`,
        link,
      },
      log,
    )
    .catch((error: unknown) => log.error({ err: error }, "No se pudo enviar el correo de recuperación"));
}

/** Borra todas las claves `session:*` del usuario (las sesiones no se indexan por usuario). */
async function destroyUserSessions(userId: string): Promise<number> {
  let cursor = "0";
  let removed = 0;
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", "session:*", "COUNT", 500);
    cursor = next;
    if (keys.length === 0) continue;
    const values = await redis.mget(...keys);
    const mine = keys.filter((_, i) => {
      try {
        return (JSON.parse(values[i] ?? "{}") as { userId?: string }).userId === userId;
      } catch {
        return false;
      }
    });
    if (mine.length) removed += await redis.del(...mine);
  } while (cursor !== "0");
  return removed;
}

export async function resetPassword(token: string, password: string): Promise<void> {
  const invalid = () => new HttpError(400, "invalid_token", "El enlace no es válido o ya venció. Solicita uno nuevo.");
  let userId: string | null;
  try {
    // GETDEL: un solo uso aunque lleguen dos peticiones a la vez.
    userId = await redis.getdel(resetKey(sha256(token)));
  } catch {
    throw new HttpError(503, "service_unavailable", "El servicio no está disponible. Inténtalo más tarde.");
  }
  if (!userId) throw invalid();

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, status: true } });
  if (!user || user.status !== "active") throw invalid();

  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password) } });
  await destroyUserSessions(user.id).catch(() => 0);
}
