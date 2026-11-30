import type { FastifyInstance } from "fastify";
import { checkHealth } from "./health-check.js";

/** GET /api/health — público; solo indica si MySQL y Redis responden. */
export async function healthRoutes(app: FastifyInstance) {
  app.get("/", async (_request, reply) => {
    const result = await checkHealth();
    return reply.status(result.ok ? 200 : 503).send(result);
  });
}
