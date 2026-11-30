import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

// Prisma 7 no carga `.env` automáticamente: se usa el cargador nativo de Node (≥ 21).
if (existsSync(".env")) process.loadEnvFile(".env");

// La conexión se declara aquí y no en schema.prisma. `generate` no la necesita;
// `migrate` y `db seed` fallan con un mensaje claro si falta DATABASE_URL.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
