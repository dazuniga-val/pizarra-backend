import { Redis } from "ioredis";
import { env } from "../config/env.js";

/**
 * Conexión única a Redis para comandos (sesiones, caché).
 * Para pub/sub en tiempo real se debe crear una conexión dedicada con `redis.duplicate()`.
 */
export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 2,
});

/** Lee un JSON de Redis. Un fallo de Redis no debe tumbar la petición: devuelve `null`. */
export async function getJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  if (ttlSeconds <= 0) return;
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    // La caché es opcional: si Redis falla se responde igual, sin guardar.
  }
}
