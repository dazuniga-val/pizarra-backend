import type { WebSocket } from "@fastify/websocket";
import type { UserRole } from "../generated/prisma/enums.js";

/** Usuario autenticado dentro de una sala. */
export type RealtimeUser = { id: string; name: string; role: UserRole };

/** Contexto de la sesión de clase a la que pertenece la conexión. */
export type RealtimeClient = {
  socket: WebSocket;
  connectionId: string;
  user: RealtimeUser;
  sessionId: string;
  classroomId: string;
  /** Profesor responsable de la sesión (quien la inició o el profesor del grupo). */
  teacherId: string | null;
};

/** Cliente → servidor: `{ type: "dominio.acción", data }`. */
export type ClientMessage = { type: string; data?: unknown };

/**
 * Servidor → cliente. El emisor (`senderId`, `senderRole`) lo pone SIEMPRE el servidor
 * a partir de la sesión autenticada; nunca se copia del mensaje del cliente.
 */
export type ServerMessage = {
  type: string;
  data: unknown;
  senderId?: string;
  senderRole?: UserRole;
  sentAt: number;
};
