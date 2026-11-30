import { z } from "zod";
import type { UserRole } from "../../generated/prisma/enums.js";

/** Contrato compartido con `features/classroom-call/types` del frontend (ClassSession). */
export type ClassSessionDto = {
  id: string;
  classroomId: string;
  subjectCode: string;
  subjectName: string;
  teacher: { id: string; name: string };
  status: "live";
  startedAt: string;
  studentCapacity: number;
  /** Alumnos conectados en tiempo real (presencia). */
  connectedStudents: number;
};

/** Contrato compartido con `features/classroom-call/types` del frontend (Participant). */
export type ParticipantDto = {
  id: string;
  name: string;
  role: UserRole;
  micOn: boolean;
  camOn: boolean;
  handRaised: boolean;
  connection: "online" | "reconnecting" | "offline";
};

/** Estado que cada participante puede cambiar de sí mismo (mensaje `participant.update`). */
export const ParticipantStateSchema = z
  .object({ micOn: z.boolean(), camOn: z.boolean(), handRaised: z.boolean() })
  .partial()
  .strict();

export type ParticipantState = z.infer<typeof ParticipantStateSchema>;
