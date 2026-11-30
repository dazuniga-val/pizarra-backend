import { z } from "zod";

/**
 * Contratos del módulo Aula - Moderación (responsable: Dani).
 * Deben coincidir con `features/classroom-moderation/types` del frontend.
 */

export type ScreenShareState = {
  active: boolean;
  presenterId: string | null;
  presenterName: string | null;
  startedAt: string | null;
};

/** Estado de moderación de la sesión. Se envía completo al entrar y tras cada cambio (`moderation.state`). */
export type ModerationState = {
  whiteboardOpen: boolean;
  screenShare: ScreenShareState;
  /** Usuarios con micrófono bloqueado (RN-MOD-002). Los alumnos entran bloqueados por defecto. */
  lockedMics: string[];
  /** Alumnos a los que la autoridad (profesor o admin) dio la palabra. */
  floor: string[];
  /** Cola de manos levantadas, en orden de llegada. */
  handQueue: HandRaise[];
  micRequests: string[];
};

export type HandRaise = { userId: string; raisedAt: string };

/** Cuadro de la pantalla compartida (`screenshare.frame`). */
export type ScreenFrame = { data: string; width: number; height: number; capturedAt: number };

/** Tamaño máximo de un cuadro codificado. El WebSocket acepta mensajes de hasta 256 KB. */
export const MAX_FRAME_CHARS = 240_000;
/** Intervalo mínimo entre cuadros aceptados por sesión (protege al servidor de ráfagas). */
export const MIN_FRAME_INTERVAL_MS = 150;

export const TargetSchema = z.object({ userId: z.uuid() }).strict();

export const WhiteboardSchema = z.object({ open: z.boolean() }).strict();

export const FrameSchema = z
  .object({
    data: z
      .string()
      .max(MAX_FRAME_CHARS)
      .regex(/^data:image\/(jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
    width: z.number().int().min(1).max(4096),
    height: z.number().int().min(1).max(4096),
  })
  .strict();
