import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "../generated/prisma/client.js";
import { env } from "../config/env.js";

/** Convierte DATABASE_URL en la configuración del pool del driver `mariadb` (compatible con MySQL 8). */
function poolConfigFrom(databaseUrl: string) {
  const url = new URL(databaseUrl);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ""),
    connectionLimit: 10,
    // MySQL 8 usa caching_sha2_password; sin TLS en local hace falta obtener la llave pública.
    allowPublicKeyRetrieval: env.NODE_ENV !== "production",
  };
}

/**
 * Cliente único de Prisma para todo el servidor (no crear instancias por módulo).
 * Prisma 7 se conecta a MySQL mediante el adaptador `mariadb`.
 */
export const prisma = new PrismaClient({
  adapter: new PrismaMariaDb(poolConfigFrom(env.DATABASE_URL)),
  log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
});
