import { z } from "zod";
import type { UserRole, UserStatus } from "../../generated/prisma/enums.js";

/** Contrato compartido con `features/users/types` del frontend (web y app móvil). */
export type UserDto = {
  id: string;
  name: string;
  username: string;
  email: string;
  role: UserRole; // "admin" | "profesor" | "alumno"
  area: string | null;
  status: UserStatus; // "active" | "inactive" | "pending" | "locked"
  createdAt: string;
  updatedAt: string;
};

export type UserListDto = { items: UserDto[]; total: number; page: number; pageSize: number };

const ROLES = ["admin", "profesor", "alumno"] as const;
const STATUSES = ["active", "inactive", "pending", "locked"] as const;
const password = z.string().min(8, "Mínimo 8 caracteres.").max(128, "Máximo 128 caracteres.");

export const ListUsersQuerySchema = z.object({
  role: z.enum(ROLES).optional(),
  status: z.enum(STATUSES).optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const UserParamsSchema = z.object({ id: z.string().uuid("Identificador inválido.") });

export const CreateUserSchema = z.object({
  name: z.string().trim().min(2, "Mínimo 2 caracteres.").max(150),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,60}$/, "Solo letras, números, punto, guion y guion bajo (3-60)."),
  email: z.string().trim().toLowerCase().email("Correo inválido.").max(190),
  role: z.enum(ROLES),
  area: z.string().trim().max(120).nullish(),
  status: z.enum(STATUSES).default("active"),
  password,
});

export const UpdateUserSchema = z
  .object({
    name: z.string().trim().min(2, "Mínimo 2 caracteres.").max(150).optional(),
    area: z.string().trim().max(120).nullable().optional(),
    role: z.enum(ROLES).optional(),
    status: z.enum(STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Envía al menos un campo." });

export const ResetPasswordSchema = z.object({ password });

export type ListUsersQuery = z.infer<typeof ListUsersQuerySchema>;
export type CreateUserInput = z.infer<typeof CreateUserSchema>;
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;
