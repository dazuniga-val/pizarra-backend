import type { FastifyRequest } from "fastify";
import { devUser, env } from "../config/env.js";
import { forbidden, unauthorized } from "../lib/http-errors.js";
import { prisma } from "../lib/prisma.js";
import { getJson } from "../lib/redis.js";
import type { UserRole } from "../generated/prisma/enums.js";

/**
 * Autenticación por sesión en Redis.
 *
 * CONTRATO con el módulo Login (pendiente de que Login lo implemente):
 *   - Cookie httpOnly `SESSION_COOKIE_NAME` con un id de sesión opaco.
 *   - Clave Redis `session:<id>` → JSON `{ "userId": "<uuid>" }` con TTL = duración de la sesión.
 * Este archivo solo LEE sesiones; crearlas y cerrarlas corresponde a Login.
 */

export type AuthUser = { id: string; name: string; role: UserRole };

type StoredSession = { userId: string };

declare module "fastify" {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export const sessionKey = (sessionId: string) => `session:${sessionId}`;

async function findActiveUser(where: { id: string } | { username: string }): Promise<AuthUser | null> {
  const user = await prisma.user.findUnique({ where, select: { id: true, name: true, role: true, status: true } });
  return user && user.status === "active" ? { id: user.id, name: user.name, role: user.role } : null;
}

/**
 * Id de sesión del cliente. Web: cookie httpOnly. Móvil (REST): `Authorization: Bearer <id>`.
 * Ambos apuntan a la misma clave Redis `session:<id>`; ningún módulo necesita cambiar.
 */
export function sessionIdFrom(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    const token = header.slice(7).trim();
    if (token) return token;
  }
  return request.cookies[env.SESSION_COOKIE_NAME];
}

async function resolveUser(request: FastifyRequest): Promise<AuthUser | null> {
  const sessionId = sessionIdFrom(request);
  if (sessionId) {
    const session = await getJson<StoredSession>(sessionKey(sessionId));
    return session ? findActiveUser({ id: session.userId }) : null;
  }
  // Solo en desarrollo y solo sin cookie: permite probar la API antes de que exista Login.
  return devUser ? findActiveUser({ username: devUser }) : null;
}

/** preHandler: exige sesión válida y, opcionalmente, uno de los roles indicados. */
export function requireUser(...roles: UserRole[]) {
  return async (request: FastifyRequest) => {
    const user = await resolveUser(request);
    if (!user) throw unauthorized();
    if (roles.length > 0 && !roles.includes(user.role)) throw forbidden();
    request.user = user;
  };
}
