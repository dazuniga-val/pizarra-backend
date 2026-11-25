import type { FastifyBaseLogger } from "fastify";
import { env } from "../../config/env.js";
import { checkHealth, recordHealth } from "./health-check.js";

/**
 * Registra periódicamente la salud del servicio en la tabla `verificaciones_salud`.
 * Alimenta la disponibilidad y la latencia del Dashboard Admin. Devuelve la función para detenerlo.
 */
export function startHealthMonitor(log: FastifyBaseLogger): () => void {
  if (env.HEALTH_CHECK_INTERVAL_MS <= 0) return () => {};

  const tick = async () => {
    const result = await checkHealth();
    if (!result.ok) log.warn({ health: result }, "Verificación de salud fallida");
    await recordHealth(result);
  };

  void tick();
  const timer = setInterval(() => void tick(), env.HEALTH_CHECK_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
