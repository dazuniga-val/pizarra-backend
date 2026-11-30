import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

/**
 * Contraseñas con scrypt (incluido en Node, sin dependencias).
 * Formato almacenado en `usuarios.contrasena_hash`: `scrypt$<sal hex>$<hash hex de 64 bytes>`
 * (el mismo que genera `prisma/seed.ts`).
 */
const scrypt = promisify(scryptCallback) as (password: string, salt: string, keylen: number) => Promise<Buffer>;
const KEY_LENGTH = 64;

/** Genera el hash para guardar en `usuarios.contrasena_hash` (sal aleatoria de 16 bytes). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const hash = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt}$${hash.toString("hex")}`;
}

/** Hash ficticio para igualar el tiempo de respuesta cuando el usuario no existe. */
const DUMMY_HASH = `scrypt$${"0".repeat(32)}$${"0".repeat(KEY_LENGTH * 2)}`;

/** Genera el hash en el mismo formato que `prisma/seed.ts` (sal de 16 bytes en hex). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const hash = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt}$${hash.toString("hex")}`;
}

/** Compara en tiempo constante. Devuelve `false` ante formatos desconocidos. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const [algorithm, salt, hashHex] = (stored ?? DUMMY_HASH).split("$");
  if (algorithm !== "scrypt" || !salt || !hashHex) return false;

  const expected = Buffer.from(hashHex, "hex");
  if (expected.length !== KEY_LENGTH) return false;
  const actual = await scrypt(password, salt, KEY_LENGTH);
  return timingSafeEqual(actual, expected) && stored !== null;
}
