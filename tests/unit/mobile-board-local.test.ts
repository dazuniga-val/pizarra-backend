import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildApp } from "../../src/app.js";
import { prisma } from "../../src/lib/prisma.js";
import { redis } from "../../src/lib/redis.js";
import { sessionKey } from "../../src/auth/session.js";

const teacherId = randomUUID();
const studentId = randomUUID();
const groupId = randomUUID();
const classroomId = randomUUID();
const classId = randomUUID();
const liveId = randomUUID();
const teacherToken = randomUUID();
const studentToken = randomUUID();
let app: Awaited<ReturnType<typeof buildApp>> | undefined;

after(async () => {
  await app?.close();
  const keys = await redis.keys(`whiteboard:${liveId}:*`);
  if (keys.length) await redis.del(...keys);
  await redis.del(sessionKey(teacherToken), sessionKey(studentToken));
  await prisma.scheduledClass.deleteMany({ where: { id: classId } });
  await prisma.classroom.deleteMany({ where: { id: classroomId } });
  await prisma.group.deleteMany({ where: { id: groupId } });
  await prisma.user.deleteMany({ where: { id: { in: [teacherId, studentId] } } });
  await redis.quit();
  await prisma.$disconnect();
});

test("operaciones móviles confirman colores, pinceles y rellenos en la página compartida", async () => {
  for (const [id, role] of [[teacherId, "profesor"], [studentId, "alumno"]] as const) {
    await prisma.user.create({ data: { id, name: "Prueba móvil", username: `test-${id}`, email: `${id}@example.invalid`, passwordHash: "test", role } });
  }
  await prisma.group.create({ data: { id: groupId, name: "Grupo de prueba", code: teacherId.slice(0, 16), teacherId } });
  await prisma.groupMember.create({ data: { groupId, userId: studentId } });
  await prisma.classroom.create({ data: { id: classroomId, name: "Aula de prueba", groupId } });
  await prisma.scheduledClass.create({ data: { id: classId, title: "Clase de prueba", groupId, classroomId, createdById: teacherId, status: "open", scheduledStart: new Date() } });
  await prisma.classSession.create({ data: { id: liveId, classId, classroomId, startedById: teacherId, startedAt: new Date() } });
  await redis.set(sessionKey(teacherToken), JSON.stringify({ userId: teacherId }), "EX", 120);
  await redis.set(sessionKey(studentToken), JSON.stringify({ userId: studentId }), "EX", 120);
  app = await buildApp();
  const url = `/api/classrooms/${classroomId}/whiteboard/op`;
  const headers = { authorization: `Bearer ${teacherToken}` };
  const stroke = { id: "chalk-test", authorId: "client", tool: "pen", brushStyle: "chalk", color: "#ab12ef", width: 8, points: [{ x: 20, y: 40 }] };
  const payload = { operation: "commit", clientMsgId: randomUUID(), pageId: "p1", stroke };
  const first = await app.inject({ method: "POST", url, headers, payload });
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().data.stroke.authorId, teacherId);
  assert.equal(first.json().data.stroke.brushStyle, "chalk");
  const repeated = await app.inject({ method: "POST", url, headers, payload });
  assert.equal(repeated.json().data.duplicate, true);
  assert.equal(repeated.json().data.seq, first.json().data.seq);

  const denied = await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${studentToken}` }, payload: { ...payload, clientMsgId: randomUUID(), stroke: { ...stroke, id: "student-test" } } });
  assert.equal(denied.statusCode, 403);
  const bucket = { ...stroke, id: "bucket-test", tool: "bucket", brushStyle: undefined, fillMask: "0:2,a:3", fillAnchorId: "shape-id", fillAnchorPoint: { x: 20, y: 40 }, color: "#123abc" };
  const fill = await app.inject({ method: "POST", url, headers, payload: { operation: "commit", clientMsgId: randomUUID(), pageId: "p1", stroke: bucket } });
  assert.equal(fill.statusCode, 200, fill.body);
  const board = await app.inject({ method: "GET", url: `/api/classrooms/${classroomId}/whiteboard`, headers });
  assert.equal(board.statusCode, 200);
  assert.deepEqual(board.json().data.strokes.map((entry: { id: string; color: string }) => [entry.id, entry.color]), [["chalk-test", "#ab12ef"], ["bucket-test", "#123abc"]]);
  assert.equal(board.json().data.strokes[1].fillMask, "0:2,a:3");
  assert.equal(board.json().data.strokes[1].fillAnchorId, "shape-id");
});
