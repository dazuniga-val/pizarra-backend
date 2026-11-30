import type { FastifyInstance } from "fastify";
import { requireUser } from "../../auth/session.js";
import { resolveRange } from "./admin-dashboard.range.js";
import { getAdminDashboard } from "./admin-dashboard.service.js";

/**
 * GET /api/admin/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD
 *   admin    → alcance "global"
 *   profesor → alcance "own-groups" (solo sus grupos); usuarios y sistema en null
 *   alumno   → 403
 * Respuestas: 200 { data } · 401 · 403 · 422 { message, errors } · 500.
 */
export async function adminDashboardRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: requireUser("admin", "profesor") }, async (request) => {
    const user = request.user!;
    const range = resolveRange(request.query);
    const viewer = { scope: user.role === "admin" ? "global" : "own-groups", userId: user.id } as const;
    return { data: await getAdminDashboard(viewer, range) };
  });
}
