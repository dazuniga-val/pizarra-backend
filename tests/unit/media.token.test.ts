/** Prueba unitaria del token de LiveKit (módulo media): permisos por rol y sala = sesión. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { TokenVerifier } from "livekit-server-sdk";
import { env } from "../../src/config/env.js";
import { createMediaToken } from "../../src/modules/media/media.service.js";
import type { LiveSession } from "../../src/modules/classroom-call/classroom-call.access.js";

const session: LiveSession = {
  id: "11111111-1111-1111-1111-111111111111",
  classroomId: "22222222-2222-2222-2222-222222222222",
  startedAt: new Date(),
  capacity: 61,
  title: "Clase",
  groupCode: null,
  teacher: { id: "teacher-1", name: "Profesor" },
};
const verifier = new TokenVerifier(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);

describe("media token", () => {
  test("el alumno con la palabra publica cámara y micrófono, no pantalla", async () => {
    const result = await createMediaToken(session, { id: "student-1", name: "Alumno", role: "alumno" }, false);
    assert.equal(result.room, session.id);
    assert.equal(result.micLocked, false);
    const claims = await verifier.verify(result.token);
    assert.equal(claims.sub, "student-1");
    assert.equal(claims.video?.room, session.id);
    assert.equal(claims.video?.canSubscribe, true);
    assert.deepEqual(claims.video?.canPublishSources, ["camera", "microphone"]);
  });

  test("el profesor de la sesión además comparte pantalla", async () => {
    const result = await createMediaToken(session, { id: "teacher-1", name: "Profesor", role: "profesor" }, false);
    const claims = await verifier.verify(result.token);
    assert.ok(claims.video?.canPublishSources?.includes("screen_share"));
    assert.equal(JSON.parse(claims.metadata ?? "{}").isTeacher, true);
  });
});
