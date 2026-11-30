import Fastify, { type FastifyError } from "fastify";
import cookie from "@fastify/cookie";
import { env } from "./config/env.js";
import { HttpError } from "./lib/http-errors.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { adminDashboardRoutes } from "./modules/admin-dashboard/admin-dashboard.routes.js";
import { studentDashboardRoutes } from "./modules/student-dashboard/student-dashboard.routes.js";

/**
 * Construye la aplicación sin escuchar el puerto (útil para pruebas).
 * Cada módulo registra sus rutas con su propio prefijo: /api/<recurso>.
 */
export async function buildApp() {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      // No registrar cookies ni encabezados de autorización.
      redact: ["req.headers.cookie", "req.headers.authorization"],
    },
  });

  await app.register(cookie);

  app.setErrorHandler((error: FastifyError | HttpError, request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ message: error.message, code: error.code, errors: error.errors });
    }
    request.log.error(error);
    return reply.status(500).send({ message: "Ocurrió un error interno.", code: "server" });
  });

  app.setNotFoundHandler((_request, reply) => reply.status(404).send({ message: "Recurso no encontrado.", code: "not_found" }));

  await app.register(healthRoutes, { prefix: "/api/health" });
  await app.register(adminDashboardRoutes, { prefix: "/api/admin/dashboard" });
  await app.register(studentDashboardRoutes, { prefix: "/api/student/dashboard" });

  return app;
}
