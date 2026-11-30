import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodError } from "zod";
import { env } from "../../config/env.js";
import { unauthorized, validationError } from "../../lib/http-errors.js";
import { authenticate, createSession, destroySession, registerStudent, userFromSession } from "./auth.service.js";
import { LoginSchema, RegisterSchema } from "./auth.types.js";
import { sessionIdFrom } from "../../auth/session.js";
/**
 * Módulo Login (responsable: Leo).
 *   POST /api/auth/login     { login, password, remember } → 200 { data: { user } } + cookie httpOnly
 *                            401 invalid_credentials · 422 validation · 423 account_locked · 429 too_many_attempts · 503
 *   POST /api/auth/register  { name, username, email, password } → 201 { data: { user } } + cookie httpOnly
 *                            Solo crea alumnos (el rol no se recibe). 422 validation (incluye usuario/correo ya
 *                            registrados, por campo) · 429 too_many_attempts (20 cuentas por IP y hora) · 503
 *   POST /api/auth/logout    → 204 (borra la sesión en Redis y la cookie)
 *   GET  /api/auth/me        → 200 { data: { user } } · 401 (solo cookie; no usa AUTH_DEV_USER)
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

/** Crea la sesión y la cookie. Invalida la sesión previa del navegador (evita fijación de sesión). */
async function startSession(request: FastifyRequest, reply: FastifyReply, userId: string, remember: boolean) {
  const previous = request.cookies[env.SESSION_COOKIE_NAME];
  if (previous) await destroySession(previous);
  const session = await createSession(userId, remember);
  reply.setCookie(env.SESSION_COOKIE_NAME, session.id, cookieOptions(remember ? session.ttlSeconds : undefined));
}

export async function authRoutes(app: FastifyInstance) {
  app.post("/login", async (request, reply) => {
    const parsed = LoginSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError(toFieldErrors(parsed.error));

    const user = await authenticate(parsed.data);
    await startSession(request, reply, user.id, parsed.data.remember);


    // Si ya había una sesión en este navegador, se invalida (evita fijación de sesión).
    const previous = sessionIdFrom(request);
    if (previous) await destroySession(previous);

    const session = await createSession(user.id, parsed.data.remember);
    if (request.headers["x-client"] === "mobile") {
      request.log.info({ userId: user.id, client: "mobile" }, "Inicio de sesión");
      return { data: { user, token: session.id, expiresIn: session.ttlSeconds } };
    }
    reply.setCookie(env.SESSION_COOKIE_NAME, session.id, cookieOptions(parsed.data.remember ? session.ttlSeconds : undefined));

    request.log.info({ userId: user.id }, "Inicio de sesión");
    return { data: { user } };
  });

  app.post("/register", async (request, reply) => {
    const parsed = RegisterSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw validationError(toFieldErrors(parsed.error));

    const user = await registerStudent(parsed.data, request.ip);
    await startSession(request, reply, user.id, false);
    request.log.info({ userId: user.id }, "Registro de alumno");
    return reply.status(201).send({ data: { user } });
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
