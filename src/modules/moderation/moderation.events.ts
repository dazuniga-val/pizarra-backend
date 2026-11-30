import type { FastifyBaseLogger } from "fastify";
import { prisma } from "../../lib/prisma.js";

type StageEventType = "whiteboard_opened" | "whiteboard_closed" | "screen_share_started" | "screen_share_stopped";

/**
 * Bitácora durable en `eventos_sesion` (la usa Dashboard Admin para el uso de herramientas).
 * Un fallo al registrar no debe impedir la acción en vivo.
 */
export async function logStageEvent(log: FastifyBaseLogger, sessionId: string, type: StageEventType, actorId: string) {
  try {
    await prisma.sessionEvent.create({ data: { sessionId, type, actorId, occurredAt: new Date() } });
  } catch (error) {
    log.warn({ err: error, sessionId, type }, "No se pudo registrar el evento de moderación");
  }
}
