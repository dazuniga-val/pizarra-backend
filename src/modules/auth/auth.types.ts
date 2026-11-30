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

/**
 * Registro público: SOLO crea cuentas de alumno. El rol no se recibe del cliente.
 * Debe coincidir con `features/auth/utils/validate-registration.ts` del frontend.
 */
export const RegisterSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, "Escribe tu nombre completo (mínimo 3 caracteres).")
    .max(150, "Máximo 150 caracteres.")
    .regex(/^[\p{L}][\p{L}\s.'-]*$/u, "Usa solo letras, espacios y guiones."),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, "Mínimo 3 caracteres.")
    .max(60, "Máximo 60 caracteres.")
    .regex(/^[a-z0-9._-]+$/, "Usa solo letras sin acentos, números, punto, guion o guion bajo."),
  email: z.string().trim().toLowerCase().max(190, "Máximo 190 caracteres.").email("Correo no válido."),
  password: z
    .string()
    .min(8, "La contraseña debe tener al menos 8 caracteres.")
    .max(128, "Máximo 128 caracteres.")
    .regex(/[A-Za-z]/, "Incluye al menos una letra.")
    .regex(/\d/, "Incluye al menos un número."),
});

export type RegisterInput = z.infer<typeof RegisterSchema>;
