import { z } from "zod";

/**
 * Validación de eventos del pizarrón. Debe coincidir con `features/whiteboard/constants` del frontend.
 * El servidor es la autoridad: lo que no cumpla se descarta.
 */
export const BOARD_SIZE = { width: 1600, height: 900 } as const;
export const LIMITS = { pointsPerStroke: 5000, pointsPerEvent: 500, strokes: 5000 } as const;

const MARGIN = Math.max(BOARD_SIZE.width, BOARD_SIZE.height);
const STROKE_COLORS = ["#0f172a", "#2563eb", "#dc2626", "#16a34a", "#f59e0b"] as const;
const STROKE_WIDTHS = [2, 4, 8] as const;
export const SHAPE_TOOLS = ["line", "rectangle", "ellipse"] as const;

const Id = z.string().min(1).max(64);
const Point = z.object({
  x: z.number().finite().min(-MARGIN).max(BOARD_SIZE.width + MARGIN),
  y: z.number().finite().min(-MARGIN).max(BOARD_SIZE.height + MARGIN),
});

export const StrokeSchema = z.object({
  id: Id,
  authorId: Id,
  tool: z.enum(["pen", "eraser", ...SHAPE_TOOLS]),
  color: z.enum(STROKE_COLORS),
  width: z.union(STROKE_WIDTHS.map((w) => z.literal(w)) as [z.ZodLiteral<2>, z.ZodLiteral<4>, z.ZodLiteral<8>]),
  points: z.array(Point).max(LIMITS.pointsPerStroke),
});

export type Stroke = z.infer<typeof StrokeSchema>;
export type StrokePoint = z.infer<typeof Point>;

export const StrokeStartedSchema = z.object({ stroke: StrokeSchema });
export const StrokeAppendedSchema = z.object({ strokeId: Id, points: z.array(Point).min(1).max(LIMITS.pointsPerEvent) });
export const StrokeRefSchema = z.object({ strokeId: Id });
export const SaveBoardSchema = z.object({ title: z.string().trim().min(1).max(150).optional() });
