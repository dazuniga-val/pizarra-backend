import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodError } from "zod";
import { env } from "../../config/env.js";
import { unauthorized, validationError } from "../../lib/http-errors.js";
import { sessionIdFrom } from "../../auth/session.js";
import { authenticate, createSession, destroySession, registerStudent, userFromSession } from "./auth.service.js";
import { LoginSchema, RegisterSchema } from "./auth.types.js";
import { ForgotSchema, ResetSchema, requestPasswordReset, resetPassword } from "./auth.recovery.js";

/**
 * Módulo Login (responsable: Leo).
 *   POST /api/auth/login     { login, password, remember } → 200 { data: { user } } + cookie httpOnly
 *                            401 invalid_credentials · 422 validation · 423 account_locked · 429 too_many_attempts · 503
 *   POST /api/auth/register  { name, username, email, password } → 201 { data: { user } } + cookie httpOnly
 *                            Solo crea alumnos (el rol no se recibe). 422 validation (incluye usuario/correo ya
 *                            registrados, por campo) · 429 too_many_attempts (20 cuentas por IP y hora) · 503
 *   POST /api/auth/logout    → 204 (borra la sesión en Redis y la cookie)
 *   GET  /api/auth/me        → 200 { data: { user } } · 401 (no usa AUTH_DEV_USER)
 *   POST /api/auth/password/forgot { login } → 200 siempre (límite por IP/identificador; token 30 min en Redis;
 *                            en desarrollo el enlace `${FRONT_URL}/restablecer?token=` se escribe en el log)
 *   POST /api/auth/password/reset  { token, password(min 8) } → 200 · 400 invalid_token · 422 · 503
 *                            (cierra todas las sesiones del usuario)
 *
 * Clientes móviles: enviar `X-Client: mobile` en /login y /register. La respuesta incluye `data.token` y
 * `data.expiresIn` (segundos) y no fija cookie; después se envía `Authorization: Bearer <token>`
 * en cada petición REST y en el WebSocket. /logout y /me aceptan cookie o Bearer.
 */

function cookieOptions(maxAgeSeconds?: number) {
  return {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: env.NODE_ENV === "production",
    // Sin maxAge la cookie dura lo que el navegador; la sesión en Redis expira igual a las 8 h.
    ...(maxAgeSeconds ? { maxAge: maxAgeSeconds } : {}),
  };
}

function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(env.SESSION_COOKIE_NAME, cookieOptions());
}

/** Errores de Zod → `{ campo: [mensajes] }` del contrato común (422). */
function toFieldErrors(error: ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) (errors[String(issue.path[0] ?? "body")] ??= []).push(issue.message);
  return errors;
}

/**
 * Crea UNA sesión e invalida la previa (evita fijación de sesión).
 * Web: fija la cookie y devuelve null. Móvil (`X-Client: mobile`): no fija cookie y devuelve el token.
 */
async function startSession(
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  remember: boolean,
): Promise<{ token: string; expiresIn: number } | null> {
  const previous = sessionIdFrom(request);
  if (previous) await destroySession(previous);
  const session = await createSession(userId, remember);
  if (request.headers["x-client"] === "mobile") return { token: session.id, expiresIn: session.ttlSeconds };
  reply.setCookie(env.SESSION_COOKIE_NAME, session.id, cookieOptions(remember ? session.ttlSeconds : undefined));
  return null;
}

export async function authRoutes(app: FastifyInstance) {
  app.post("/login", async (request, reply) => {
    const parsed = LoginSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError(toFieldErrors(parsed.error));

    const user = await authenticate(parsed.data);
    const mobile = await startSession(request, reply, user.id, parsed.data.remember);
    request.log.info({ userId: user.id, client: mobile ? "mobile" : "web" }, "Inicio de sesión");
    return { data: { user, ...mobile } };
  });

  app.post("/register", async (request, reply) => {
    const parsed = RegisterSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError(toFieldErrors(parsed.error));

    const user = await registerStudent(parsed.data, request.ip);
    const mobile = await startSession(request, reply, user.id, false);
    request.log.info({ userId: user.id, client: mobile ? "mobile" : "web" }, "Registro de alumno");
    return reply.status(201).send({ data: { user, ...mobile } });
  });

  // Recuperación de contraseña (ver auth.recovery.ts). Siempre 200 para no revelar cuentas.
  app.post("/password/forgot", async (request) => {
    const parsed = ForgotSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError({ login: parsed.error.issues.map((i) => i.message) });
    await requestPasswordReset(parsed.data.login, request.ip, request.log);
    return { data: { ok: true, message: "Si la cuenta existe, enviamos un enlace para restablecer la contraseña." } };
  });

  app.post("/password/reset", async (request) => {
    const parsed = ResetSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError(toFieldErrors(parsed.error));
    await resetPassword(parsed.data.token, parsed.data.password);
    request.log.info("Contraseña restablecida; sesiones del usuario cerradas");
    return { data: { ok: true } };
  });

  app.post("/logout", async (request, reply) => {
    const sessionId = sessionIdFrom(request);
    if (sessionId) await destroySession(sessionId);
    clearSessionCookie(reply);
    return reply.status(204).send();
  });

  app.get("/me", async (request, reply) => {
    const user = await userFromSession(sessionIdFrom(request));
    if (!user) {
      clearSessionCookie(reply);
      throw unauthorized();
    }
    return { data: { user } };
  });
}
