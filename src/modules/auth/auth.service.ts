import { randomBytes } from "node:crypto";
import { sessionKey } from "../../auth/session.js";
import { HttpError, validationError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";
import { hashPassword, verifyPassword } from "./auth.password.js";
import type { AuthUserDto, LoginInput, RegisterInput } from "./auth.types.js";

/** Duración de la sesión: 8 h normal, 30 días con "Recordar mi sesión". */
export const SESSION_TTL_SECONDS = { default: 8 * 60 * 60, remember: 30 * 24 * 60 * 60 } as const;

/** Límite de intentos fallidos por identificador (RN-LOGIN-004). */
const MAX_FAILED_ATTEMPTS = 5;
const FAILED_WINDOW_SECONDS = 15 * 60;
const failedKey = (login: string) => `auth:fail:${login}`;

const USER_SELECT = { id: true, name: true, username: true, email: true, role: true, area: true, status: true } as const;

const ROLE_AREA = { admin: "Administración", profesor: "Profesor", alumno: "Alumno" } as const;

export function toAuthUserDto(user: {
  id: string;
  name: string;
  username: string;
  email: string;
  role: AuthUserDto["role"];
  area: string | null;
}): AuthUserDto {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    role: user.role,
    area: user.area ?? ROLE_AREA[user.role],
  };
}

async function failedAttempts(login: string): Promise<number> {
  try {
    return Number((await redis.get(failedKey(login))) ?? 0);
  } catch {
    return 0; // Sin Redis no se puede limitar; se continúa (la sesión tampoco podría crearse).
  }
}

async function registerFailure(login: string): Promise<void> {
  try {
    const count = await redis.incr(failedKey(login));
    if (count === 1) await redis.expire(failedKey(login), FAILED_WINDOW_SECONDS);
  } catch {
    // Ignorado: el límite es una protección adicional.
  }
}

const invalidCredentials = () => new HttpError(401, "invalid_credentials", "Usuario, correo o contraseña incorrectos.");

/** Verifica credenciales. Mismo mensaje para usuario inexistente o contraseña errónea (no revela cuentas). */
export async function authenticate({ login, password }: LoginInput): Promise<AuthUserDto> {
  if ((await failedAttempts(login)) >= MAX_FAILED_ATTEMPTS) {
    throw new HttpError(429, "too_many_attempts", "Demasiados intentos. Espera unos minutos y vuelve a intentarlo.");
  }

  const user = await prisma.user.findFirst({
    where: login.includes("@") ? { email: login } : { username: login },
    select: { ...USER_SELECT, passwordHash: true },
  });

  const valid = await verifyPassword(password, user?.passwordHash ?? null);
  if (!user || !valid) {
    await registerFailure(login);
    throw invalidCredentials();
  }
  if (user.status !== "active") {
    throw new HttpError(423, "account_locked", "Tu cuenta no está activa. Contacta a soporte institucional.");
  }

  await redis.del(failedKey(login)).catch(() => undefined);
  return toAuthUserDto(user);
}

/**
 * Límite de registros por IP (evita la creación masiva de cuentas). Holgado porque, detrás de Docker
 * o de la red institucional, varios alumnos pueden compartir la misma IP de origen.
 */
const MAX_REGISTRATIONS_PER_IP = 20;
const REGISTRATION_WINDOW_SECONDS = 60 * 60;
const registerKey = (ip: string) => `auth:register:${ip}`;

const USERNAME_TAKEN = "Ese usuario ya está registrado.";
const EMAIL_TAKEN = "Ese correo ya está registrado.";

/**
 * Registro público de alumnos (RF-LOGIN-008). El rol es SIEMPRE `alumno` y la cuenta queda activa.
 * Usuario y correo deben ser únicos; un choque se informa por campo (422).
 */
export async function registerStudent(input: RegisterInput, ip: string): Promise<AuthUserDto> {
  let registrations: number;
  try {
    registrations = Number((await redis.get(registerKey(ip))) ?? 0);
  } catch {
    // Sin Redis tampoco se podría crear la sesión: se rechaza antes de crear la cuenta.
    throw new HttpError(503, "service_unavailable", "El servicio no está disponible. Inténtalo más tarde.");
  }
  if (registrations >= MAX_REGISTRATIONS_PER_IP) {
    throw new HttpError(429, "too_many_attempts", "Demasiados registros desde esta red. Inténtalo más tarde.");
  }

  const taken = await prisma.user.findMany({
    where: { OR: [{ username: input.username }, { email: input.email }] },
    select: { username: true, email: true },
  });
  const errors: Record<string, string[]> = {};
  if (taken.some((u) => u.username === input.username)) errors.username = [USERNAME_TAKEN];
  if (taken.some((u) => u.email === input.email)) errors.email = [EMAIL_TAKEN];
  if (Object.keys(errors).length > 0) throw validationError(errors);

  try {
    const user = await prisma.user.create({
      data: {
        name: input.name.replace(/\s+/g, " "),
        username: input.username,
        email: input.email,
        passwordHash: await hashPassword(input.password),
        role: "alumno",
        status: "active",
      },
      select: USER_SELECT,
    });
    // Solo las cuentas creadas cuentan para el límite por IP.
    const count = await redis.incr(registerKey(ip)).catch(() => 0);
    if (count === 1) await redis.expire(registerKey(ip), REGISTRATION_WINDOW_SECONDS).catch(() => undefined);
    return toAuthUserDto(user);
  } catch (error) {
    // Dos registros simultáneos con el mismo usuario o correo: la restricción única de MySQL decide.
    if (typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002") {
      throw validationError({ username: ["El usuario o el correo acaban de registrarse. Elige otros."] });
    }
    throw error;
  }
}

/** Crea la sesión en Redis según el contrato de `src/auth/session.ts`: `session:<id>` → `{ userId }`. */
export async function createSession(userId: string, remember: boolean): Promise<{ id: string; ttlSeconds: number }> {
  const id = randomBytes(32).toString("base64url");
  const ttlSeconds = remember ? SESSION_TTL_SECONDS.remember : SESSION_TTL_SECONDS.default;
  try {
    await redis.set(sessionKey(id), JSON.stringify({ userId }), "EX", ttlSeconds);
  } catch {
    throw new HttpError(503, "service_unavailable", "El servicio de sesiones no está disponible. Inténtalo más tarde.");
  }
  return { id, ttlSeconds };
}

export async function destroySession(sessionId: string): Promise<void> {
  await redis.del(sessionKey(sessionId)).catch(() => undefined);
}

/** Usuario de la sesión SOLO por cookie (sin el usuario de desarrollo), para que /me refleje la sesión real. */
export async function userFromSession(sessionId: string | undefined): Promise<AuthUserDto | null> {
  if (!sessionId) return null;
  let raw: string | null = null;
  try {
    raw = await redis.get(sessionKey(sessionId));
  } catch {
    return null;
  }
  if (!raw) return null;

  const { userId } = JSON.parse(raw) as { userId?: string };
  if (!userId) return null;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: USER_SELECT });
  return user && user.status === "active" ? toAuthUserDto(user) : null;
}
