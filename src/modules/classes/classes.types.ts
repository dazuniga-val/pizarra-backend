import { z } from "zod";

/** Contrato compartido con `features/classes/types` del frontend. */
export type ClassStatusDto = "scheduled" | "open" | "closed" | "cancelled";
export type ClassAccessModeDto = "group" | "code";

export type ClassDto = {
  id: string;
  title: string;
  status: ClassStatusDto;
  accessMode: ClassAccessModeDto;
  /** Solo visible para el profesor de la clase y el admin. */
  accessCode: string | null;
  scheduledStart: string;
  scheduledEnd: string | null;
  group: { id: string; code: string; name: string };
  classroomId: string | null;
  teacher: { id: string; name: string };
  /** Sesión en vivo (si la clase está abierta). */
  liveSessionId: string | null;
  savedBoards: number;
};

export type SavedBoardDto = {
  id: string;
  title: string;
  sessionId: string | null;
  createdAt: string;
  createdBy: { id: string; name: string };
};

const isoDate = z.coerce.date({ error: "Fecha inválida." });

export const ListQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  groupId: z.string().uuid("Grupo inválido.").optional(),
});

export const CreateClassSchema = z.object({
  title: z.string().trim().min(3, "El título debe tener al menos 3 caracteres.").max(150),
  groupId: z.string().uuid("Grupo inválido."),
  classroomId: z.string().uuid("Aula inválida.").nullish(),
  scheduledStart: isoDate,
  scheduledEnd: isoDate,
  accessMode: z.enum(["group", "code"]).default("group"),
});

export const UpdateClassSchema = CreateClassSchema.omit({ groupId: true }).partial();

export type CreateClassInput = z.infer<typeof CreateClassSchema>;
export type UpdateClassInput = z.infer<typeof UpdateClassSchema>;
export type ListQuery = z.infer<typeof ListQuerySchema>;
