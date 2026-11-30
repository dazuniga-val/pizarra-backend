import { z } from "zod";
import type { GroupMemberRole, GroupStatus } from "../../generated/prisma/enums.js";

/** Contrato compartido con `features/groups/types` del frontend (web y app móvil). */
export type GroupDto = {
  id: string;
  name: string;
  code: string;
  status: GroupStatus; // "active" | "archived"
  category: { id: number; name: string } | null;
  teacher: { id: string; name: string };
  memberCount: number;
  createdAt: string;
  updatedAt: string;
};

export type GroupMemberDto = {
  userId: string;
  name: string;
  username: string;
  email: string;
  role: GroupMemberRole; // "alumno" | "ayudante"
  joinedAt: string;
};

export type GroupCategoryDto = { id: number; name: string };

export type JoinGroupResultDto = { groupId: string; groupName: string };

/** Máximo de alumnos por grupo: capacidad del aula (61) menos el profesor. */
export const GROUP_MAX_MEMBERS = 60;

const name = z.string().trim().min(3, "Mínimo 3 caracteres.").max(150, "Máximo 150 caracteres.");
const categoryId = z.number().int().positive("Categoría no válida.").nullable().optional();

export const CreateGroupSchema = z.object({ name, categoryId });
export type CreateGroupInput = z.infer<typeof CreateGroupSchema>;

export const UpdateGroupSchema = z
  .object({ name: name.optional(), categoryId, status: z.enum(["active", "archived"]).optional() })
  .refine((v) => Object.keys(v).length > 0, { message: "Envía al menos un campo." });
export type UpdateGroupInput = z.infer<typeof UpdateGroupSchema>;

export const ListGroupsQuerySchema = z.object({
  status: z.enum(["active", "archived", "all"]).default("active"),
});

export const AddMemberSchema = z
  .object({
    userId: z.string().trim().uuid("Identificador no válido.").optional(),
    email: z.string().trim().toLowerCase().email("Correo no válido.").max(190).optional(),
    username: z.string().trim().toLowerCase().min(1).max(60).optional(),
  })
  .refine((v) => Boolean(v.userId || v.email || v.username), {
    message: "Indica el correo, usuario o id del alumno.",
    path: ["email"],
  });
export type AddMemberInput = z.infer<typeof AddMemberSchema>;

export const UpdateMemberSchema = z.object({ role: z.enum(["alumno", "ayudante"]) });

export const JoinGroupSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{4,20}$/, "Código no válido."),
});

export const GroupParamsSchema = z.object({ id: z.string().uuid("Grupo no válido.") });
export const MemberParamsSchema = GroupParamsSchema.extend({ userId: z.string().uuid("Alumno no válido.") });
