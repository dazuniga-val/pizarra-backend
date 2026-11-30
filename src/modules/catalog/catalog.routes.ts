import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { validationError } from "../../lib/http-errors.js";
import { attendanceReport, listSubjects } from "./catalog.service.js";
import { AttendanceQuerySchema } from "./catalog.types.js";

/**
 * Catálogo y reportes (solo lectura). Prefijo /api/catalog. Admin (todo) y profesor (sus grupos).
 *   GET /subjects             → { data: Subject[] }  materias = categorías de grupo con sus grupos activos
 *   GET /reports/attendance   ?groupId=&from=ISO&to=ISO (default últimos 30 días) → { data: AttendanceReport }
 * Errores: 401 · 403 · 422 validation.
 */
export async function catalogRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser("admin", "profesor"));

  app.get("/subjects", async (request) => ({ data: await listSubjects(request.user!) }));

  app.get("/reports/attendance", async (request) => {
    const parsed = AttendanceQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      const errors: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) (errors[issue.path.join(".") || "query"] ??= []).push(issue.message);
      throw validationError(errors);
    }
    return { data: await attendanceReport(request.user!, parsed.data) };
  });
}
