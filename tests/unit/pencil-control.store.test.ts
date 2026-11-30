/**
 * Prueba unitaria del store del Control del lápiz contra Redis real (REDIS_URL del .env).
 * Equivale a scripts/pencil-concurrency.ts pero con node:test.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import * as store from "../../src/modules/pencil-control/pencil-control.store.js";

const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1, lazyConnect: true });
const session = `test-${randomUUID()}`;
const teacher = { id: "teacher", name: "Profesor" };
const students = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, name: `Alumno ${i}` }));

describe("pencil-control.store (Redis real)", () => {
  before(async () => {
    await redis.connect();
  });
  after(async () => {
    await redis.del(store.pencilKey(session), store.queueKey(session), store.queueNamesKey(session));
    redis.disconnect();
  });

  test("sin clave lo tiene el profesor: ningún alumno puede tomarlo", async () => {
    const results = await Promise.all(students.map((s) => store.takePencil(redis, session, teacher.id, s)));
    assert.ok(results.every((r) => r === null));
  });

  let winnerId = "";
  let loser = students[0]!;

  test("50 tomas concurrentes → exactamente 1 ganador", async () => {
    assert.notEqual(await store.releasePencil(redis, session, teacher.id, teacher.id), null);
    const results = await Promise.all(students.map((s) => store.takePencil(redis, session, teacher.id, s)));
    const winners = results.filter((r) => r !== null);
    assert.equal(winners.length, 1);
    winnerId = winners[0]!.holderId!;
    loser = students.find((s) => s.id !== winnerId)!;
  });

  test("solo el dueño renueva y suelta", async () => {
    assert.equal(await store.renewPencil(redis, session, teacher.id, loser), null);
    assert.equal(await store.releasePencil(redis, session, teacher.id, loser.id), null);
    assert.notEqual(await store.renewPencil(redis, session, teacher.id, { id: winnerId, name: "" }), null);
    assert.notEqual(await store.releasePencil(redis, session, teacher.id, winnerId, false), null);
    assert.equal((await store.readPencil(redis, session))?.holderId, null);
  });

  test("revocar devuelve el lápiz al profesor (clave ausente)", async () => {
    await store.grantPencil(redis, session, loser);
    await store.revokePencil(redis, session);
    assert.equal(await store.readPencil(redis, session), null);
  });

  test("al caducar vuelve al profesor", async () => {
    await store.grantPencil(redis, session, loser);
    await redis.pexpire(store.pencilKey(session), 50);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(await store.readPencil(redis, session), null);
  });

  test("cola sin duplicados y descarte", async () => {
    const adds = await Promise.all([...students, ...students].map((s) => store.enqueue(redis, session, s)));
    assert.equal(adds.filter(Boolean).length, students.length);
    assert.equal((await store.listQueue(redis, session)).length, students.length);
    await store.dequeue(redis, session, students[0]!.id);
    assert.equal((await store.listQueue(redis, session)).length, students.length - 1);
  });
});
