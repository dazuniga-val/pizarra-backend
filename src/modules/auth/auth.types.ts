import { z } from "zod";
import type { UserRole } from "../../generated/prisma/enums.js";

/** Contrato compartido con `features/auth/types` del frontend (AuthUser). */
export type AuthUserDto = {
  id: string;
  name: string;
  username: string;
  email: string;
  role: UserRole;
  area: string;
};

export const LoginSchema = z.object({
  login: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Ingresa tu usuario o correo institucional.")
    .max(120, "Máximo 120 caracteres."),
  password: z.string().min(1, "Ingresa tu contraseña.").max(128, "Máximo 128 caracteres."),
  remember: z.boolean().default(false),
});

export type LoginInput = z.infer<typeof LoginSchema>;
