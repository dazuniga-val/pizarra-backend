import { z } from "zod";
import type { UserRole } from "../../generated/prisma/enums.js";

export const THEMES = ["system", "light", "dark"] as const;
export const LANGUAGES = ["es", "en"] as const;

/** Tamaño máximo del avatar decodificado. */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

const deviceId = z.string().trim().max(255).nullable();

export const PreferencesSchema = z
  .object({
    theme: z.enum(THEMES),
    language: z.enum(LANGUAGES),
    notifications: z.boolean(),
    cameraDeviceId: deviceId,
    micDeviceId: deviceId,
  })
  .partial()
  .strict();

/** PATCH /me: username, email y role son de solo lectura (no se aceptan). */
export const UpdateProfileSchema = z
  .object({
    name: z.string().trim().min(2, "El nombre debe tener al menos 2 caracteres.").max(150),
    area: z.string().trim().max(120).nullable(),
    preferences: PreferencesSchema,
  })
  .partial()
  .strict();

export const AvatarUploadSchema = z.object({
  /** Imagen en base64 (con o sin prefijo `data:image/...;base64,`). */
  image: z.string().min(1, "La imagen es obligatoria.").max(Math.ceil((AVATAR_MAX_BYTES * 4) / 3) + 100),
});

export type UpdateProfileInput = z.infer<typeof UpdateProfileSchema>;

export type ProfilePreferencesDto = {
  theme: (typeof THEMES)[number];
  language: (typeof LANGUAGES)[number];
  notifications: boolean;
  cameraDeviceId: string | null;
  micDeviceId: string | null;
};

export type ProfileDto = {
  id: string;
  name: string;
  username: string;
  email: string;
  role: UserRole;
  area: string | null;
  /** Ruta relativa de la API para descargar el avatar (requiere sesión), o null. */
  avatarUrl: string | null;
  preferences: ProfilePreferencesDto;
  createdAt: string;
};
