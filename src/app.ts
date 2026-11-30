import Fastify, { type FastifyError } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { env } from "./config/env.js";
import { HttpError } from "./lib/http-errors.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { adminDashboardRoutes } from "./modules/admin-dashboard/admin-dashboard.routes.js";
import { studentDashboardRoutes } from "./modules/student-dashboard/student-dashboard.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { classroomCallRoutes } from "./modules/classroom-call/classroom-call.routes.js";
import { whiteboardRoutes } from "./modules/whiteboard/whiteboard.routes.js";
import { moderationRoutes } from "./modules/moderation/moderation.routes.js";
import { classesRoutes } from "./modules/classes/classes.routes.js";
import { screenShareRoutes } from "./modules/screen-share/screen-share.routes.js";
import { groupsRoutes } from "./modules/groups/groups.routes.js";
import { pencilControlRoutes } from "./modules/pencil-control/pencil-control.routes.js";
import { profileRoutes } from "./modules/profile/profile.routes.js";
import { usersRoutes } from "./modules/users/users.routes.js";
import { catalogRoutes } from "./modules/catalog/catalog.routes.js";
import { classroomsRoutes } from "./modules/classrooms/classrooms.routes.js";
import { mediaRoutes } from "./modules/media/media.routes.js";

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
  // Web: CORS con cookies para el frontend. Las apps móviles no usan CORS: se autentican con `Authorization: Bearer`.
  await app.register(cors, {
    origin: env.CORS_ORIGIN,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["content-type", "accept", "authorization", "x-client"],
  });
  // Tiempo real del aula. 256 KB por mensaje cubre una instantánea grande de trazos.
  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });

  app.setErrorHandler((error: FastifyError | HttpError, request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ message: error.message, code: error.code, errors: error.errors });
    }
    // Errores 4xx de Fastify (JSON inválido o vacío, cuerpo demasiado grande, etc.): son del cliente, no 500.
    const status = (error as FastifyError).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ message: "La solicitud no es válida.", code: "bad_request" });
    }
    request.log.error(error);
    return reply.status(500).send({ message: "Ocurrió un error interno.", code: "server" });
  });

  app.setNotFoundHandler((_request, reply) => reply.status(404).send({ message: "Recurso no encontrado.", code: "not_found" }));

  await app.register(healthRoutes, { prefix: "/api/health" });
  await app.register(adminDashboardRoutes, { prefix: "/api/admin/dashboard" });
  await app.register(studentDashboardRoutes, { prefix: "/api/student/dashboard" });
  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(classroomCallRoutes, { prefix: "/api/classrooms" });
  await app.register(whiteboardRoutes, { prefix: "/api/classrooms" });
  await app.register(moderationRoutes, { prefix: "/api/classrooms" });
  await app.register(classesRoutes, { prefix: "/api/classes" });
  await app.register(screenShareRoutes, { prefix: "/api/classrooms" });
  await app.register(groupsRoutes, { prefix: "/api/groups" });
  await app.register(pencilControlRoutes, { prefix: "/api/classrooms" });
  await app.register(profileRoutes, { prefix: "/api/profile" });
  await app.register(usersRoutes, { prefix: "/api/users" });
  await app.register(catalogRoutes, { prefix: "/api/catalog" });
  await app.register(classroomsRoutes, { prefix: "/api/classrooms" });
  await app.register(mediaRoutes, { prefix: "/api/classrooms" });

  return app;
}
