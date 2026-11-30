import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "../../auth/session.js";
import { HttpError, validationError } from "../../lib/http-errors.js";
import { redis } from "../../lib/redis.js";
import { classroomHub } from "../../realtime/classroom-hub.js";
import { resolveLiveSession } from "../classroom-call/classroom-call.access.js";
import { LIMITS, PageIdSchema, StrokeSchema } from "./whiteboard.schemas.js";
import { assertNotKicked } from "../moderation/moderation.store.js";
import { trackSession } from "./whiteboard.versions.js";
import { isBoardModerator } from "./whiteboard.pencil.js";
import { discardActiveStroke, getActiveStroke, getPages } from "./whiteboard.store.js";

const Schema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("commit"), clientMsgId: z.string().min(1).max(64), pageId: PageIdSchema.optional(), stroke: StrokeSchema.refine(s => s.points.length > 0) }),
  z.object({ operation: z.literal("restore"), clientMsgId: z.string().min(1).max(64), pageId: PageIdSchema.optional(), stroke: StrokeSchema.refine(s => s.points.length > 0) }),
  z.object({ operation: z.literal("remove"), clientMsgId: z.string().min(1).max(64), pageId: PageIdSchema.optional(), strokeId: z.string().min(1).max(64) }),
]);

// Una transacción Redis valida idempotencia, lápiz, autor, moderación y capacidad,
// aplica la mutación y conserva un ACK pequeño. Nunca confirma antes de escribir.
const APPLY = `
local previous = redis.call('GET', KEYS[4])
if previous then
 local cached = cjson.decode(previous)
 if cached.hash ~= ARGV[1] then return cjson.encode({code='idempotency_conflict'}) end
 cached.duplicate = true
 return cjson.encode(cached)
end
local holder = ARGV[3]
local rawPencil = redis.call('GET', KEYS[5])
if rawPencil then
 local p = cjson.decode(rawPencil)
 holder = p.holderId
 if p.expiresAt and p.expiresAt ~= cjson.null and tonumber(p.expiresAt) <= tonumber(ARGV[9]) then holder = ARGV[3] end
end
if holder ~= ARGV[2] and ARGV[11] ~= '1' then return cjson.encode({code='pencil_required'}) end
local stage = redis.call('GET', KEYS[6])
if stage and cjson.decode(stage).whiteboardOpen == false and ARGV[11] ~= '1' then return cjson.encode({code='whiteboard_closed'}) end
local rawPages = redis.call('GET', KEYS[7])
local currentPage = 'p1'
if rawPages then currentPage = cjson.decode(rawPages).currentPageId end
if currentPage ~= ARGV[10] then return cjson.encode({code='page_mismatch'}) end
local existing = redis.call('HGET', KEYS[1], ARGV[5])
if existing and cjson.decode(existing).authorId ~= ARGV[2] then return cjson.encode({code='stroke_forbidden'}) end
if ARGV[4] == 'remove' then
 if not existing then return cjson.encode({code='stroke_not_found'}) end
elseif ARGV[4] == 'commit' and existing then
 return cjson.encode({code='stroke_exists'})
elseif not existing and redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[8]) then
 return cjson.encode({code='board_full'})
end
local seq = redis.call('INCR', KEYS[3])
if ARGV[4] == 'remove' then
 redis.call('HDEL', KEYS[1], ARGV[5]); redis.call('ZREM', KEYS[2], ARGV[5])
else
 redis.call('HSET', KEYS[1], ARGV[5], ARGV[6]); redis.call('ZADD', KEYS[2], seq, ARGV[5])
end
redis.call('SET', KEYS[8], '1', 'EX', 86400)
for i=1,3 do redis.call('EXPIRE', KEYS[i], 86400) end
local ack = {hash=ARGV[1], seq=seq, clientMsgId=ARGV[7], operation=ARGV[4], strokeId=ARGV[5], pageId=ARGV[10], duplicate=false}
redis.call('SET', KEYS[4], cjson.encode(ack), 'EX', 3600)
return cjson.encode(ack)
`;

export async function mobileWhiteboardRoutes(app: FastifyInstance) {
  app.post<{ Params: { classroomId: string } }>("/:classroomId/whiteboard/op", { preHandler: requireUser() }, async request => {
    const parsed = Schema.safeParse(request.body);
    if (!parsed.success) throw validationError({ operation: ["Operación de pizarrón inválida."] });
    const session = await resolveLiveSession(request.params.classroomId, request.user!);
    const user = request.user!;
    await assertNotKicked(session.id, user.id);
    const input = parsed.data;
    const stroke = input.operation === "remove" ? null : { ...input.stroke, authorId: user.id };
    const id = input.operation === "remove" ? input.strokeId : input.stroke.id;
    const pages = await getPages(session.id);
    const active = getActiveStroke(session.id, id);
    const pageId = input.pageId ?? (active?.stroke.authorId === user.id ? active.pageId : pages.currentPageId);
    const canonical = JSON.stringify({ operation: input.operation, stroke, strokeId: id, pageId: input.pageId });
    const hash = createHash("sha256").update(canonical).digest("hex");
    const prefix = `whiteboard:${session.id}`;
    const response = JSON.parse(await redis.eval(APPLY, 8,
      `${prefix}:p:${pageId}:strokes`, `${prefix}:p:${pageId}:order`, `${prefix}:seq`,
      `${prefix}:ack:${user.id}:${input.clientMsgId}`, `pencil:${session.id}`, `moderation:${session.id}:stage`, `${prefix}:pages`, `${prefix}:dirty`,
      hash, user.id, session.teacher?.id ?? "", input.operation, id, JSON.stringify(stroke), input.clientMsgId,
      LIMITS.strokes, Date.now(), pageId, isBoardModerator(session.teacher?.id ?? null, user) ? "1" : "0") as string) as { code?: string; hash?: string; pageId: string; seq: number; clientMsgId: string; operation: string; strokeId: string; duplicate: boolean };
    if (response.code) {
      const status = ["pencil_required", "stroke_forbidden", "whiteboard_closed"].includes(response.code) ? 403 : response.code === "stroke_not_found" ? 404 : 409;
      throw new HttpError(status, response.code, "No se pudo aplicar la operación del pizarrón.");
    }
    discardActiveStroke(session.id, id, user.id);
    if (!response.duplicate) trackSession(session.id);
    const event = stroke ? "whiteboard.stroke.restored" : "whiteboard.stroke.removed";
    // Incluye al emisor. Un reintento antiguo solo recupera su ACK: no puede
    // resucitar un trazo que haya sido borrado por una operación posterior.
    if (!response.duplicate) await classroomHub.broadcast(session.id, { type: event,
      data: { ...(stroke ? { stroke } : { strokeId: id }), clientMsgId: input.clientMsgId, seq: response.seq, pageId: response.pageId },
      senderId: user.id, senderRole: user.role, sentAt: Date.now() });
    const { hash: _hash, ...ack } = response;
    return { data: { ...ack, ...(stroke ? { stroke } : {}) } };
  });
}
