import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { getStudentDashboard } from "./student-dashboard.service.js";

/**
 * GET /api/student/dashboard
 *   Solo rol alumno: devuelve sus clases de hoy, próximas (14 días) y grupos inscritos.
 *   El alcance lo determina la sesión; no recibe parámetros.
 * Respuestas: 200 { data: StudentDashboardData } · 401 · 403 · 500.
 */
export async function studentDashboardRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: requireUser("alumno") }, async (request) => {
    const user = request.user!;
    return { data: await getStudentDashboard({ userId: user.id, name: user.name }) };
  });
}
