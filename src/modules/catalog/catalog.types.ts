import { z } from "zod";

/** Contrato compartido con `features/catalog/types` del frontend. */
export type SubjectGroupDto = {
  id: string;
  name: string;
  code: string;
  teacher: { id: string; name: string };
  memberCount: number;
  classCount: number;
};

/** Materia = categoría de grupo. `id: null` agrupa los grupos sin categoría. */
export type SubjectDto = {
  id: number | null;
  name: string;
  groupCount: number;
  studentCount: number;
  groups: SubjectGroupDto[];
};

export type AttendanceReportDto = {
  from: string;
  to: string;
  summary: { sessions: number; students: number; attendanceRate: number };
  sessions: {
    sessionId: string;
    title: string;
    groupId: string;
    groupName: string;
    startedAt: string;
    endedAt: string | null;
    enrolled: number;
    attended: number;
    attendanceRate: number;
  }[];
  students: {
    userId: string;
    name: string;
    username: string;
    groupId: string;
    groupName: string;
    sessionsTotal: number;
    sessionsAttended: number;
    attendanceRate: number;
    minutes: number;
    reconnections: number;
    pencilTurns: number;
  }[];
};

export const AttendanceQuerySchema = z
  .object({
    groupId: z.string().uuid("Identificador inválido.").optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "`from` debe ser anterior a `to`.", path: ["from"] });

export type AttendanceQuery = z.infer<typeof AttendanceQuerySchema>;
