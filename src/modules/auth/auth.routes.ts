import type { FastifyInstance, FastifyReply } from "fastify";
import { env } from "../../config/env.js";
import { unauthorized, validationError } from "../../lib/http-errors.js";
import { authenticate, createSession, destroySession, userFromSession } from "./auth.service.js";
import { LoginSchema } from "./auth.types.js";

/**
 * Módulo Login (responsable: Leo).
 *   POST /api/auth/login   { login, password, remember } → 200 { data: { user } } + cookie httpOnly
 *                          401 invalid_credentials · 422 validation · 423 account_locked · 429 too_many_attempts · 503
 *   POST /api/auth/logout  → 204 (borra la sesión en Redis y la cookie)
 *   GET  /api/auth/me      → 200 { data: { user } } · 401 (solo cookie; no usa AUTH_DEV_USER)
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

export async function authRoutes(app: FastifyInstance) {
  app.post("/login", async (request, reply) => {
    const parsed = LoginSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const errors: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) (errors[String(issue.path[0] ?? "body")] ??= []).push(issue.message);
      throw validationError(errors);
    }

    const user = await authenticate(parsed.data);

    // Si ya había una sesión en este navegador, se invalida (evita fijación de sesión).
    const previous = request.cookies[env.SESSION_COOKIE_NAME];
    if (previous) await destroySession(previous);

    const session = await createSession(user.id, parsed.data.remember);
    reply.setCookie(env.SESSION_COOKIE_NAME, session.id, cookieOptions(parsed.data.remember ? session.ttlSeconds : undefined));
    request.log.info({ userId: user.id }, "Inicio de sesión");
    return { data: { user } };
  });

  app.post("/logout", async (request, reply) => {
    const sessionId = request.cookies[env.SESSION_COOKIE_NAME];
    if (sessionId) await destroySession(sessionId);
    clearSessionCookie(reply);
    return reply.status(204).send();
  });

  app.get("/me", async (request, reply) => {
    const user = await userFromSession(request.cookies[env.SESSION_COOKIE_NAME]);
    if (!user) {
      clearSessionCookie(reply);
      throw unauthorized();
    }
    return { data: { user } };
  });
}
