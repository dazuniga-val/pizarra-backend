import { prisma } from "../../lib/prisma.js";
import { redis } from "../../lib/redis.js";

export type HealthResult = { ok: boolean; latencyMs: number; database: boolean; redis: boolean };

async function timed(probe: () => Promise<unknown>): Promise<{ ok: boolean; ms: number }> {
  const start = performance.now();
  try {
    await probe();
    return { ok: true, ms: performance.now() - start };
  } catch {
    return { ok: false, ms: performance.now() - start };
  }
}

/** Verifica MySQL y Redis. La latencia es la suma de ambos viajes. */
export async function checkHealth(): Promise<HealthResult> {
  const [db, cache] = await Promise.all([timed(() => prisma.$queryRaw`SELECT 1`), timed(() => redis.ping())]);
  return {
    ok: db.ok && cache.ok,
    latencyMs: Math.round(db.ms + cache.ms),
    database: db.ok,
    redis: cache.ok,
  };
}

/** Guarda el resultado; un fallo al guardar (p. ej. MySQL caído) no se propaga. */
export async function recordHealth(result: HealthResult): Promise<void> {
  try {
    await prisma.serviceHealthCheck.create({ data: { ok: result.ok, latencyMs: result.latencyMs } });
  } catch {
    // Si MySQL no responde no hay dónde guardar; el siguiente ciclo lo intentará de nuevo.
  }
}
