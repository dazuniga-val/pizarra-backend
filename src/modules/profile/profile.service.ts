import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { HttpError, validationError } from "../../lib/http-errors.js";
import { prisma } from "../../lib/prisma.js";
import { findProfile, setAvatarPath, updateProfile, type ProfileRow } from "./profile.queries.js";
import {
  AVATAR_MAX_BYTES,
  LANGUAGES,
  THEMES,
  type ProfileDto,
  type ProfilePreferencesDto,
  type UpdateProfileInput,
} from "./profile.types.js";

/**
 * Almacenamiento de avatares en disco. Directorio configurable con `UPLOADS_DIR`
 * (por defecto `./uploads` relativo al proceso). Se guardan en `<UPLOADS_DIR>/avatars/<uuid>.<ext>`.
 * Los archivos NO se sirven públicamente: se descargan con GET /api/profile/me/avatar (requiere sesión).
 */
const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR ?? "uploads");
const AVATARS_SUBDIR = "avatars";

type ImageType = { ext: "png" | "jpg" | "webp"; mime: string };

const MIME_BY_EXT: Record<ImageType["ext"], string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

const notFound = () => new HttpError(404, "not_found", "Recurso no encontrado.");

/** Detecta el tipo por sus bytes mágicos (no se confía en el prefijo data: del cliente). */
function detectImageType(bytes: Buffer): ImageType | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: "png", mime: MIME_BY_EXT.png };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: MIME_BY_EXT.jpg };
  }
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    return { ext: "webp", mime: MIME_BY_EXT.webp };
  }
  return null;
}

function toPreferencesDto(row: ProfileRow["preferences"]): ProfilePreferencesDto {
  const theme = THEMES.find((t) => t === row?.theme) ?? "system";
  const language = LANGUAGES.find((l) => l === row?.language) ?? "es";
  return {
    theme,
    language,
    notifications: row?.notifications ?? true,
    cameraDeviceId: row?.cameraDeviceId ?? null,
    micDeviceId: row?.micDeviceId ?? null,
  };
}

function toProfileDto(row: ProfileRow): ProfileDto {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    email: row.email,
    role: row.role,
    area: row.area,
    // `v` invalida la caché del navegador cuando cambia el avatar.
    avatarUrl: row.avatarPath ? `/api/profile/me/avatar?v=${row.updatedAt.getTime()}` : null,
    preferences: toPreferencesDto(row.preferences),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Resuelve la ruta absoluta y evita salir de UPLOADS_DIR. */
function absolutePath(relative: string): string {
  const full = path.resolve(UPLOADS_DIR, relative);
  if (!full.startsWith(UPLOADS_DIR + path.sep)) throw notFound();
  return full;
}

async function removeFile(relative: string | null) {
  if (!relative) return;
  await unlink(absolutePath(relative)).catch(() => undefined);
}

export async function getProfile(userId: string): Promise<ProfileDto> {
  const row = await findProfile(userId);
  if (!row) throw notFound();
  return toProfileDto(row);
}

export async function patchProfile(userId: string, input: UpdateProfileInput): Promise<ProfileDto> {
  return toProfileDto(await updateProfile(userId, input));
}

export async function uploadAvatar(userId: string, base64: string): Promise<ProfileDto> {
  const payload = base64.replace(/^data:[^;,]+;base64,/, "").replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw validationError({ image: ["La imagen no está en base64 válido."] });

  const bytes = Buffer.from(payload, "base64");
  if (bytes.length === 0) throw validationError({ image: ["La imagen está vacía."] });
  if (bytes.length > AVATAR_MAX_BYTES) throw validationError({ image: ["La imagen supera el máximo de 2 MB."] });

  const type = detectImageType(bytes);
  if (!type) throw validationError({ image: ["Formato no permitido. Usa PNG, JPG o WEBP."] });

  const previous = await findProfile(userId);
  if (!previous) throw notFound();

  const relative = path.join(AVATARS_SUBDIR, `${randomUUID()}.${type.ext}`);
  await mkdir(path.join(UPLOADS_DIR, AVATARS_SUBDIR), { recursive: true });
  await writeFile(absolutePath(relative), bytes);

  const updated = await setAvatarPath(userId, relative.split(path.sep).join("/"));
  await removeFile(previous.avatarPath);
  return toProfileDto(updated);
}

export async function deleteAvatar(userId: string): Promise<void> {
  const row = await findProfile(userId);
  if (!row) throw notFound();
  if (!row.avatarPath) return;
  await setAvatarPath(userId, null);
  await removeFile(row.avatarPath);
}

/**
 * Elimina definitivamente la cuenta y sus datos personales (Apple 5.1.1(v) y Google Play).
 *
 * Se borran preferencias, pertenencia a grupos, participación en sesiones y el propio usuario.
 * Los eventos de sesión conservan la traza académica sin identificar a la persona (actor/target
 * quedan en NULL por las reglas `onDelete: SetNull` del esquema).
 *
 * Las cuentas que administran grupos, clases o pizarras no se eliminan desde la app: primero hay
 * que transferir esos recursos. Se responde 409 con una instrucción clara para el usuario.
 */
export async function deleteAccount(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      avatarPath: true,
      _count: { select: { taughtGroups: true, createdClasses: true, savedBoards: true } },
    },
  });
  if (!user) throw notFound();

  const { taughtGroups, createdClasses, savedBoards } = user._count;
  if (taughtGroups > 0 || createdClasses > 0 || savedBoards > 0) {
    throw new HttpError(
      409,
      "account_requires_support",
      "Esta cuenta administra grupos, clases o pizarras. Solicita la eliminación a soporte institucional para transferir esos recursos primero.",
    );
  }

  await prisma.$transaction([
    prisma.userPreference.deleteMany({ where: { userId } }),
    prisma.groupMember.deleteMany({ where: { userId } }),
    prisma.sessionParticipant.deleteMany({ where: { userId } }),
    prisma.sessionEvent.updateMany({ where: { actorId: userId }, data: { actorId: null } }),
    prisma.sessionEvent.updateMany({ where: { targetUserId: userId }, data: { targetUserId: null } }),
    prisma.user.delete({ where: { id: userId } }),
  ]);

  // El avatar vive fuera de MySQL; si falla el borrado del archivo la cuenta ya no existe.
  await removeFile(user.avatarPath);
}

export async function readAvatar(userId: string): Promise<{ bytes: Buffer; mime: string }> {
  const row = await findProfile(userId);
  if (!row?.avatarPath) throw notFound();
  const bytes = await readFile(absolutePath(row.avatarPath)).catch(() => null);
  if (!bytes) throw notFound();
  const type = detectImageType(bytes);
  if (!type) throw notFound();
  return { bytes, mime: type.mime };
}
