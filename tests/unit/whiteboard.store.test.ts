/**
 * Prueba del módulo Pizarra contra Redis real (REDIS_URL del .env): páginas, trazos por página,
 * marca de cambios, autoridad de dibujo y validación del grosor.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { redis } from "../../src/lib/redis.js";
import { prisma } from "../../src/lib/prisma.js";
import { StrokeSchema, type Stroke } from "../../src/modules/whiteboard/whiteboard.schemas.js";
import * as store from "../../src/modules/whiteboard/whiteboard.store.js";
import { holdsPencil, isBoardModerator, pencilKey } from "../../src/modules/whiteboard/whiteboard.pencil.js";

const session = `test-${randomUUID()}`;
const stroke = (id: string, width = 4, tool: Stroke["tool"] = "pen"): Stroke => ({
  id,
  authorId: "u1",
  tool,
  color: "#0f172a",
  width,
  points: [{ x: 1, y: 1 }],
});

describe("whiteboard (Redis real)", () => {
  test("acepta colores hexadecimales y valida el punto del bote", () => {
    const bucket = { ...stroke("fill"), tool: "bucket", color: "#ab12Ef" };
    assert.ok(StrokeSchema.safeParse(bucket).success);
    assert.ok(!StrokeSchema.safeParse({ ...bucket, color: "red" }).success);
    assert.ok(!StrokeSchema.safeParse({ ...bucket, color: "#11223344" }).success);
    assert.ok(!StrokeSchema.safeParse({ ...bucket, points: [] }).success);
    assert.ok(StrokeSchema.safeParse({ ...bucket, fillMask: "0:2,a:3", fillAnchorId: "shape", fillAnchorPoint: { x: 10, y: 20 } }).success);
    assert.ok(!StrokeSchema.safeParse({ ...bucket, fillMask: "zzzzzz:1" }).success);
    assert.ok(!StrokeSchema.safeParse({ ...bucket, fillMask: "0:4,2:3" }).success);
    assert.ok(StrokeSchema.safeParse({ ...stroke("chalk"), brushStyle: "chalk" }).success);
    assert.ok(!StrokeSchema.safeParse({ ...stroke("chalk"), brushStyle: "unknown" }).success);
  });

  test("recupera un relleno con color personalizado", async () => {
    const tempSession = `test-bucket-${randomUUID()}`;
    try {
      const bucket = StrokeSchema.parse({ ...stroke("fill"), tool: "bucket", color: "#ab12ef" });
      assert.equal(await store.putStroke(tempSession, store.DEFAULT_PAGE_ID, bucket), true);
      const recovered = (await store.boardContent(tempSession)).pages[0].strokes[0];
      assert.equal(recovered?.tool, "bucket");
      assert.equal(recovered?.color, "#ab12ef");
      assert.deepEqual(recovered?.points, [{ x: 1, y: 1 }]);
    } finally {
      const keys = await redis.keys(`whiteboard:${tempSession}:*`);
      if (keys.length) await redis.del(...keys);
    }
  });
  test("valida texto y símbolos matemáticos con una posición", () => {
    const text = { ...stroke("texto"), tool: "text", text: "x² + y² = z²" };
    assert.ok(StrokeSchema.safeParse(text).success);
    assert.ok(!StrokeSchema.safeParse({ ...text, text: " " }).success);
    assert.ok(!StrokeSchema.safeParse({ ...text, points: [] }).success);
  });

  test("acepta y conserva el relleno de una figura", () => {
    const shape = StrokeSchema.parse({ ...stroke("figura"), tool: "rectangle", points: [{ x: 1, y: 2 }, { x: 30, y: 40 }], fill: true });
    assert.equal(shape.fill, true);
    assert.ok(!StrokeSchema.safeParse({ ...shape, fill: "true" }).success);
  });

  test("conserva texto y símbolos al recuperar la página", async () => {
    const tempSession = `test-text-${randomUUID()}`;
    try {
      const text = StrokeSchema.parse({ ...stroke("texto"), tool: "text", text: "∫ x² dx" });
      assert.equal(await store.putStroke(tempSession, store.DEFAULT_PAGE_ID, text), true);
      assert.equal((await store.liveState(tempSession)).strokes[0]?.text, "∫ x² dx");
    } finally {
      const keys = await redis.keys(`whiteboard:${tempSession}:*`);
      if (keys.length) await redis.del(...keys);
    }
  });

  test("actualizar una figura conserva su orden y coordenadas", async () => {
    const tempSession = `test-move-${randomUUID()}`;
    try {
      const first = StrokeSchema.parse({ ...stroke("first"), tool: "rectangle", points: [{ x: 1, y: 2 }, { x: 3, y: 4 }], fill: true });
      await store.putStroke(tempSession, store.DEFAULT_PAGE_ID, first);
      await store.putStroke(tempSession, store.DEFAULT_PAGE_ID, stroke("second"));
      await store.updateStroke(tempSession, store.DEFAULT_PAGE_ID, { ...first, points: [{ x: 21, y: 12 }, { x: 23, y: 14 }] });
      const restored = (await store.liveState(tempSession)).strokes;
      assert.deepEqual(restored.map((item) => item.id), ["first", "second"]);
      assert.deepEqual(restored[0]?.points[0], { x: 21, y: 12 });
      assert.equal(restored[0]?.fill, true);
    } finally {
      const keys = await redis.keys(`whiteboard:${tempSession}:*`);
      if (keys.length) await redis.del(...keys);
    }
  });
  after(async () => {
    const keys = await redis.keys(`whiteboard:${session}:*`);
    if (keys.length) await redis.del(...keys);
    await redis.del(pencilKey(session));
    await redis.quit();
    await prisma.$disconnect();
  });

  test("grosor: lápiz 1–32, borrador 1–64, enteros", () => {
    assert.ok(StrokeSchema.safeParse(stroke("a", 1)).success);
    assert.ok(StrokeSchema.safeParse(stroke("a", 32)).success);
    assert.ok(!StrokeSchema.safeParse(stroke("a", 33)).success);
    assert.ok(StrokeSchema.safeParse(stroke("a", 64, "eraser")).success);
    assert.ok(!StrokeSchema.safeParse(stroke("a", 65, "eraser")).success);
    assert.ok(!StrokeSchema.safeParse(stroke("a", 0)).success);
    assert.ok(!StrokeSchema.safeParse(stroke("a", 2.5)).success);
  });

  test("legacy Redis board is migrated to page one", async () => {
    const legacy = `test-legacy-${randomUUID()}`;
    try {
      await redis.hset(`whiteboard:${legacy}:strokes`, "old", JSON.stringify(stroke("old")));
      await redis.zadd(`whiteboard:${legacy}:order`, 1, "old");
      assert.deepEqual((await store.liveState(legacy)).strokes.map((item) => item.id), ["old"]);
      assert.equal(await redis.exists(`whiteboard:${legacy}:strokes`), 0);
    } finally {
      const keys = await redis.keys(`whiteboard:${legacy}:*`);
      if (keys.length) await redis.del(...keys);
    }
  });

  test("sin estado hay una página predeterminada", async () => {
    const state = await store.getPages(session);
    assert.equal(state.pages.length, 1);
    assert.equal(state.currentPageId, store.DEFAULT_PAGE_ID);
  });

  test("los trazos pertenecen a su página; agregar/cambiar/borrar página", async () => {
    await store.putStroke(session, store.DEFAULT_PAGE_ID, stroke("s1"));
    const added = await store.addPage(session, "Dos");
    assert.ok(added);
    assert.equal(added.state.currentPageId, added.page.id);
    await store.putStroke(session, added.page.id, stroke("s2"));
    assert.deepEqual((await store.listStrokes(session, store.DEFAULT_PAGE_ID)).map((s) => s.id), ["s1"]);
    assert.deepEqual((await store.liveState(session)).strokes.map((s) => s.id), ["s2"]);

    const content = await store.boardContent(session);
    assert.equal(content.version, 2);
    assert.equal(content.pages.length, 2);

    assert.equal((await store.switchPage(session, store.DEFAULT_PAGE_ID))?.currentPageId, store.DEFAULT_PAGE_ID);
    assert.equal(await store.switchPage(session, "nope"), null);

    const removed = await store.removePage(session, store.DEFAULT_PAGE_ID);
    assert.ok(removed && removed !== "last");
    assert.equal(removed.currentPageId, added.page.id);
    assert.equal(await store.removePage(session, added.page.id), "last");
    assert.equal((await store.listStrokes(session, store.DEFAULT_PAGE_ID)).length, 0);
  });

  test("al cambiar de página se descartan los trazos en curso de la anterior", async () => {
    const { currentPageId } = await store.getPages(session);
    assert.ok(store.beginStroke(session, currentPageId, stroke("live")));
    await store.addPage(session);
    assert.equal(store.getActiveStroke(session, "live"), undefined);
  });

  test("marca de cambios: se toma una sola vez", async () => {
    await store.markDirty(session);
    const claims = await Promise.all([store.claimDirty(session), store.claimDirty(session), store.claimDirty(session)]);
    assert.equal(claims.filter(Boolean).length, 1);
  });

  test("autoridad exclusiva: ni profesor ni admin dibujan con el lápiz de otra persona", async () => {
    await redis.del(pencilKey(session));
    assert.equal(await holdsPencil(session, "teacher", "teacher", "profesor"), true);
    assert.equal(await holdsPencil(session, "teacher", "admin1", "admin"), false);
    assert.equal(await holdsPencil(session, "teacher", "student", "alumno"), false);
    await redis.set(pencilKey(session), JSON.stringify({ holderId: "student", holderName: "A" }), "EX", 60);
    assert.equal(await holdsPencil(session, "teacher", "student", "alumno"), true);
    assert.equal(await holdsPencil(session, "teacher", "other", "alumno"), false);
    // Ceder el lápiz también bloquea al profesor.
    assert.equal(await holdsPencil(session, "teacher", "teacher", "profesor"), false);
    assert.equal(await holdsPencil(session, "teacher", "admin1", "admin"), false);
    await redis.set(pencilKey(session), JSON.stringify({holderId:"student",expiresAt:Date.now()-1}),"EX",60);
    assert.equal(await holdsPencil(session,"teacher","student","alumno"),false);
    assert.equal(isBoardModerator("teacher", { id: "other-prof", role: "profesor" }), false);
  });
});
