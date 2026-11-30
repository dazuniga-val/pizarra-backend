import { z } from "zod";

/** Variables de entorno validadas al arrancar. Un valor inválido detiene el servidor con un mensaje claro. */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().startsWith("mysql://"),
  REDIS_URL: z.string().startsWith("redis://"),
  TZ_OFFSET: z.string().regex(/^[+-]\d{2}:\d{2}$/).default("-06:00"),
  SESSION_COOKIE_NAME: z.string().min(1).default("aula_session"),
  /** Orígenes del frontend permitidos para CORS con credenciales y WebSocket (separados por comas). */
  CORS_ORIGIN: z
    .string()
    .default("http://localhost:3000")
    .transform((value) => value.split(",").map((origin) => origin.trim()).filter(Boolean)),
  AUTH_DEV_USER: z.string().optional(),
  DASHBOARD_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).default(30),
  HEALTH_CHECK_INTERVAL_MS: z.coerce.number().int().min(0).default(60_000),
  /** LiveKit (SFU de audio/video). URL ws/wss que usan los clientes; los valores por defecto son los de desarrollo. */
  LIVEKIT_URL: z.string().regex(/^wss?:\/\//).default("ws://localhost:7880"),
  /** URL http(s) del servidor LiveKit para la API (RoomService). Vacía = derivada de LIVEKIT_URL. */
  LIVEKIT_API_URL: z.string().optional(),
  LIVEKIT_API_KEY: z.string().min(1).default("devkey"),
  LIVEKIT_API_SECRET: z.string().min(1).default("secret"),
  /** Segundos de gracia antes de finalizar una clase sin profesor ni admin conectados (continuidad). */
  CLASS_AUTO_END_GRACE_SECONDS: z.coerce.number().int().min(1).default(60),
});

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Variables de entorno inválidas:\n${issues}`);
  }
  return parsed.data;
}

export const env = loadEnv();

/** El acceso como usuario de desarrollo solo existe fuera de producción. */
export const devUser = env.NODE_ENV !== "production" && env.AUTH_DEV_USER ? env.AUTH_DEV_USER : null;
