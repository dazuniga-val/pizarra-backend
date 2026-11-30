import { buildApp } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { redis } from "./lib/redis.js";
import { startHealthMonitor } from "./modules/health/health-monitor.js";

const app = await buildApp();

await redis.connect().catch((error: unknown) => {
  // Redis solo aporta sesiones y caché; sin él la API arranca y responde 401 a quien no tenga AUTH_DEV_USER.
  app.log.warn({ err: error }, "No se pudo conectar a Redis al arrancar; se reintentará.");
});

const stopHealthMonitor = startHealthMonitor(app.log);

async function shutdown(signal: string) {
  app.log.info(`Recibido ${signal}; cerrando el servidor.`);
  stopHealthMonitor();
  await app.close();
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ port: env.PORT, host: "0.0.0.0" });
