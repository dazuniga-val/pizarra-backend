import { z } from "zod";

/** Validación de los comandos del lápiz (WS `data` y cuerpo REST). */
export const GrantSchema = z.object({ userId: z.string().uuid() });
export const QueueDismissSchema = z.object({ userId: z.string().uuid() });

/** Tiempo de posesión: el cliente renueva cada ~20 s; si deja de hacerlo, caduca a los 60 s. */
export const PENCIL_TTL_MS = 60_000;
/** Estado "libre" y cola: viven lo que una sesión abandonada (12 h). */
export const PENCIL_IDLE_TTL_SECONDS = 12 * 60 * 60;
/** Barrido ligero para detectar caducidades y difundirlas. */
export const PENCIL_SWEEP_MS = 5_000;

export type PencilErrorCode = "pencil_busy" | "pencil_forbidden" | "pencil_not_holder" | "pencil_invalid";

export type PencilQueueEntry = { userId: string; userName: string; requestedAt: number };
