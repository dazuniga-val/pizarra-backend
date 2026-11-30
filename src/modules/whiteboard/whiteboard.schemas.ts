import { z } from "zod";

/**
 * Validación de eventos del pizarrón. Debe coincidir con `features/whiteboard/constants` del frontend.
 * El servidor es la autoridad: lo que no cumpla se descarta.
 */
export const BOARD_SIZE = { width: 1600, height: 900 } as const;
export const LIMITS = { pointsPerStroke: 5000, pointsPerEvent: 500, strokes: 5000, pages: 20 } as const;

/**
 * Grosor del trazo en unidades del tablero (enteros). El borrador usa el grosor como diámetro real del área borrada.
 * Lápiz y figuras: 1–32 · Borrador: 1–64.
 */
export const STROKE_WIDTH = { min: 1, maxPen: 32, maxEraser: 64 } as const;

const MARGIN = Math.max(BOARD_SIZE.width, BOARD_SIZE.height);
const StrokeColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Usa un color hexadecimal de seis dígitos.");
export const SHAPE_TOOLS = ["line", "rectangle", "ellipse"] as const;

const Id = z.string().min(1).max(64);
/** Id de página: corto y seguro para usarlo dentro de claves de Redis. */
export const PageIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/);
const Point = z.object({
  x: z.number().finite().min(-MARGIN).max(BOARD_SIZE.width + MARGIN),
  y: z.number().finite().min(-MARGIN).max(BOARD_SIZE.height + MARGIN),
});

/** Intervalos ordenados y no superpuestos de la cuadrícula de 1600×900. */
const FillMask = z.string().min(1).max(100_000).refine((value) => {
  let end = 0;
  return value.split(",").every((run) => {
    if (!/^[0-9a-z]+:[0-9a-z]+$/.test(run)) return false;
    const [startText, lengthText] = run.split(":");
    const start = parseInt(startText!, 36);
    const length = parseInt(lengthText!, 36);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < end || length < 1 || start + length > BOARD_SIZE.width * BOARD_SIZE.height) return false;
    end = start + length;
    return true;
  });
}, "Máscara de relleno inválida.");

export const StrokeSchema = z
  .object({
    id: Id,
    authorId: Id,
    tool: z.enum(["pen", "eraser", "text", "bucket", ...SHAPE_TOOLS]),
    color: StrokeColor,
    width: z.number().int().min(STROKE_WIDTH.min).max(STROKE_WIDTH.maxEraser),
    points: z.array(Point).max(LIMITS.pointsPerStroke),
    text: z.string().max(1000).optional(),
    fill: z.boolean().optional(),
    brushStyle: z.enum(["pencil", "brush", "chalk", "crayon"]).optional(),
    fillMask: FillMask.optional(),
    fillAnchorId: Id.optional(),
    fillAnchorPoint: Point.optional(),
  })
  .refine((s) => s.tool !== "text" || (Boolean(s.text?.trim()) && s.points.length === 1), {
    message: "El texto debe tener contenido y una posición.", path: ["text"],
  })
  .refine((s) => s.tool !== "bucket" || s.points.length === 1, {
    message: "El relleno necesita un punto de origen.", path: ["points"],
  })
  .refine((s) => !s.fillAnchorId || (s.tool === "bucket" && Boolean(s.fillMask) && Boolean(s.fillAnchorPoint)), {
    message: "El anclaje requiere una máscara y su posición original.", path: ["fillAnchorId"],
  })
  .refine((s) => s.tool === "eraser" || s.width <= STROKE_WIDTH.maxPen, {
    message: `El grosor del lápiz y las figuras es de ${STROKE_WIDTH.min} a ${STROKE_WIDTH.maxPen}.`,
    path: ["width"],
  });

export type Stroke = z.infer<typeof StrokeSchema>;
export type StrokePoint = z.infer<typeof Point>;

/** `pageId` opcional: si se envía debe ser la página actual (si no, se rechaza con `page_mismatch`). */
const OnPage = { pageId: PageIdSchema.optional() };
export const StrokeStartedSchema = z.object({ stroke: StrokeSchema, ...OnPage });
export const StrokeAppendedSchema = z.object({ strokeId: Id, points: z.array(Point).min(1).max(LIMITS.pointsPerEvent), ...OnPage });
export const StrokeRefSchema = z.object({ strokeId: Id, ...OnPage });
export const StrokeMoveSchema = z.object({ strokeId: Id, position: Point, ...OnPage });
export const ClearSchema = z.object(OnPage);

export const PageTitleSchema = z.string().trim().min(1).max(60);
export const PageAddSchema = z.object({ title: PageTitleSchema.optional() });
export const PageRefSchema = z.object({ pageId: PageIdSchema });

export const SaveBoardSchema = z.object({
  title: z.string().trim().min(1).max(150).optional(),
  /** `all` (por defecto): todas las páginas · `page`: solo `pageId` (o la actual). */
  scope: z.enum(["all", "page"]).default("all"),
  pageId: PageIdSchema.optional(),
});

export const VersionsQuerySchema = z.object({ sessionId: z.uuid().optional() });
export const VersionParamsSchema = z.object({ versionId: z.string().regex(/^\d{1,19}$/) });
