/**
 * Autoridad de la llamada, política de palabra y cierre automático (Redis real del .env).
 *  - isCallAuthority: profesor de la sesión y admin moderan; alumno y otro profesor no.
 *  - Token LiveKit: micrófono fuera de canPublishSources si está bloqueado; admin comparte pantalla.
 *  - Store de moderación: dar/retirar la palabra y cola de manos.
 *  - Cierre automático: agendar, cancelar y reclamar una sola vez (ZREM atómico).
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { TokenVerifier, TrackSource } from "livekit-server-sdk";
import { env } from "../../src/config/env.js";
import { redis } from "../../src/lib/redis.js";
import { prisma } from "../../src/lib/prisma.js";
import { isCallAuthority, type LiveSession } from "../../src/modules/classroom-call/classroom-call.access.js";
import { createMediaToken, publishSources } from "../../src/modules/media/media.service.js";
import * as moderation from "../../src/modules/moderation/moderation.store.js";
import { cancelAutoEnd, pendingAutoEnd, scheduleAutoEnd, sweepAutoEnd } from "../../src/modules/classes/classes.session-end.js";

const sessionId = randomUUID();
const session: LiveSession = {
  id: sessionId,
  classroomId: randomUUID(),
  startedAt: new Date(),
  capacity: 61,
  title: "Clase",
  groupCode: null,
  teacher: { id: "teacher-1", name: "Profesor" },
};
const verifier = new TokenVerifier(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);

describe("autoridad de la llamada", () => {
  test("profesor de la sesión y admin son autoridad; alumno y otro profesor no", () => {
    assert.equal(isCallAuthority({ id: "teacher-1", role: "profesor" }, "teacher-1"), true);
    assert.equal(isCallAuthority({ id: "admin-1", role: "admin" }, "teacher-1"), true);
    assert.equal(isCallAuthority({ id: "admin-1", role: "admin" }, null), true);
    assert.equal(isCallAuthority({ id: "student-1", role: "alumno" }, "teacher-1"), false);
    assert.equal(isCallAuthority({ id: "teacher-2", role: "profesor" }, "teacher-1"), false);
  });

  test("fuentes publicables: bloqueado sin micrófono; autoridad nunca bloqueada", () => {
    assert.deepEqual(publishSources(false, true), [TrackSource.CAMERA]);
    assert.deepEqual(publishSources(false, false), [TrackSource.CAMERA, TrackSource.MICROPHONE]);
    assert.ok(publishSources(true, true).includes(TrackSource.MICROPHONE));
    assert.ok(publishSources(true, false).includes(TrackSource.SCREEN_SHARE));
  });

  test("token: alumno bloqueado no publica micrófono; admin sí y comparte pantalla", async () => {
    const student = await verifier.verify((await createMediaToken(session, { id: "s1", name: "A", role: "alumno" }, true)).token);
    assert.deepEqual(student.video?.canPublishSources, ["camera"]);
    const admin = await createMediaToken(session, { id: "admin-1", name: "Admin", role: "admin" }, true);
    assert.equal(admin.micLocked, false);
    const claims = await verifier.verify(admin.token);
    assert.ok(claims.video?.canPublishSources?.includes("microphone"));
    assert.ok(claims.video?.canPublishSources?.includes("screen_share"));
    assert.equal(JSON.parse(claims.metadata ?? "{}").isAuthority, true);
  });
});

describe("palabra, manos y cierre automático (Redis real)", () => {
  before(async () => {
    await redis.connect().catch(() => undefined);
  });
  after(async () => {
    await moderation.clearModeration(sessionId);
    await redis.zrem("classroom:auto-end", sessionId);
    redis.disconnect();
    await prisma.$disconnect();
  });

  test("cola de manos en orden; dar la palabra desbloquea y baja la mano; retirarla bloquea", async () => {
    await moderation.lockMics(sessionId, ["s1", "s2"]);
    await moderation.setHand(sessionId, "s2", true, 1000);
    await moderation.setHand(sessionId, "s1", true, 2000);
    await moderation.setHand(sessionId, "s2", true, 3000); // NX: conserva su lugar
    let state = await moderation.getModerationState(sessionId);
    assert.deepEqual(state.handQueue.map((h) => h.userId), ["s2", "s1"]);

    await moderation.grantFloor(sessionId, ["s2"]);
    state = await moderation.getModerationState(sessionId);
    assert.deepEqual(state.floor, ["s2"]);
    assert.ok(!state.lockedMics.includes("s2"));
    assert.deepEqual(state.handQueue.map((h) => h.userId), ["s1"]);

    await moderation.revokeFloor(sessionId, ["s2"]);
    assert.equal(await moderation.isMicLocked(sessionId, "s2"), true);
    assert.equal(await moderation.hasFloor(sessionId, "s2"), false);
  });

  test("cierre automático: agendar, cancelar y reclamar una sola vez", async () => {
    await scheduleAutoEnd(sessionId, null, 1);
    assert.ok(await pendingAutoEnd(sessionId));
    await cancelAutoEnd(sessionId, null);
    assert.equal(await pendingAutoEnd(sessionId), null);

    await scheduleAutoEnd(sessionId, null, 1);
    const later = Date.now() + 5000;
    // Dos "instancias" revisan a la vez: solo una reclama la sesión (la sesión no existe en BD → no cierra nada).
    await Promise.all([sweepAutoEnd(null, later), sweepAutoEnd(null, later)]);
    assert.equal(await pendingAutoEnd(sessionId), null);
  });

  test("solicitudes de micrófono se conservan, cancelan y se retiran al otorgar la palabra", async () => {
    await moderation.setMicRequest(sessionId, "mic-a", true);
    await moderation.setMicRequest(sessionId, "mic-b", true);
    await moderation.setMicRequest(sessionId, "mic-a", true);
    assert.deepEqual((await moderation.getModerationState(sessionId)).micRequests, ["mic-a", "mic-b"]);
    await moderation.grantFloor(sessionId, ["mic-a"]);
    assert.deepEqual((await moderation.getModerationState(sessionId)).micRequests, ["mic-b"]);
    await moderation.setMicRequest(sessionId, "mic-b", false);
    assert.deepEqual((await moderation.getModerationState(sessionId)).micRequests, []);
  });
});
