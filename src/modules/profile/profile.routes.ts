import type { FastifyInstance } from "fastify";
import type { ZodType } from "zod";
import { env } from "../../config/env.js";
import { requireUser, sessionIdFrom } from "../../auth/session.js";
import { validationError } from "../../lib/http-errors.js";
import { destroySession } from "../auth/auth.service.js";
import { deleteAccount, deleteAvatar, getProfile, patchProfile, readAvatar, uploadAvatar } from "./profile.service.js";
import { AvatarUploadSchema, UpdateProfileSchema } from "./profile.types.js";

/**
 * Módulo Perfil (responsable: David). Prefijo: /api/profile. Todos los roles. Cookie o `Authorization: Bearer`.
 *   GET    /me         → 200 { data: Profile }
 *   PATCH  /me         → 200 { data: Profile }   body { name?, area?, preferences? }  (username/email/role: solo lectura)
 *   DELETE /me         → 204 (elimina la cuenta y sus datos personales; cierra la sesión)
 *   PUT    /me/avatar  → 200 { data: Profile }   body { image: "<base64 png|jpg|webp, máx. 2 MB>" }
 *   DELETE /me/avatar  → 204
 *   GET    /me/avatar  → 200 imagen binaria (Content-Type real) · 404 si no hay avatar
 * Errores: 401 · 404 not_found · 422 validation.
 */
function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".") || "body";
      (errors[key] ??= []).push(issue.message);
    }
    throw validationError(errors);
  }
  return parsed.data;
}

export async function profileRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser());

  app.get("/me", async (request) => ({ data: await getProfile(request.user!.id) }));

  app.patch("/me", async (request) => {
    const input = parse(UpdateProfileSchema, request.body);
    return { data: await patchProfile(request.user!.id, input) };
  });

  // Eliminación de cuenta dentro de la app. Requisito Apple 5.1.1(v) y Google Play.
  app.delete("/me", async (request, reply) => {
    const sessionId = sessionIdFrom(request);
    await deleteAccount(request.user!.id);
    if (sessionId) await destroySession(sessionId);
    reply.clearCookie(env.SESSION_COOKIE_NAME, { path: "/" });
    request.log.info({ userId: request.user!.id }, "Cuenta eliminada por el usuario");
    return reply.status(204).send();
  });

  // base64 de 2 MB ≈ 2.7 MB de JSON.
  app.put("/me/avatar", { bodyLimit: 3 * 1024 * 1024 }, async (request) => {
    const { image } = parse(AvatarUploadSchema, request.body);
    return { data: await uploadAvatar(request.user!.id, image) };
  });

  app.delete("/me/avatar", async (request, reply) => {
    await deleteAvatar(request.user!.id);
    return reply.status(204).send();
  });

  app.get("/me/avatar", async (request, reply) => {
    const { bytes, mime } = await readAvatar(request.user!.id);
    return reply
      .header("content-type", mime)
      .header("cache-control", "private, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .send(bytes);
  });
}
