import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../../src/lib/prisma.js";
import { redis } from "../../src/lib/redis.js";
import { endIfLastAuthorityLeaves, authorityConnected } from "../../src/modules/classes/classes.session-end.js";

const userId = randomUUID();
const groupId = randomUUID();
const classroomId = randomUUID();
const classId = randomUUID();
const sessionId = randomUUID();
const otherId = randomUUID();
const presenceKey = `classroom:${sessionId}:presence`;
const connectionsKey = `classroom:${sessionId}:connections`;
const actor = { id: userId, name: "Docente de prueba", role: "profesor" as const };

after(async () => {
  await redis.del(presenceKey, connectionsKey);
  await redis.zrem("classroom:auto-end", sessionId);
  await prisma.scheduledClass.deleteMany({ where: { id: classId } });
  await prisma.classroom.deleteMany({ where: { id: classroomId } });
  await prisma.group.deleteMany({ where: { id: groupId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await redis.quit();
  await prisma.$disconnect();
});

test("salir conserva la clase si queda una autoridad y la cierra al salir la última", async () => {
  await prisma.user.create({ data: { id: userId, name: actor.name, username: `test-${userId}`, email: `${userId}@example.invalid`, passwordHash: "test", role: "profesor" } });
  await prisma.group.create({ data: { id: groupId, name: "Grupo de prueba", code: userId.slice(0, 16), teacherId: userId } });
  await prisma.classroom.create({ data: { id: classroomId, name: "Aula de prueba", groupId } });
  await prisma.scheduledClass.create({ data: { id: classId, title: "Clase de prueba", groupId, classroomId, createdById: userId, status: "open", scheduledStart: new Date() } });
  await prisma.classSession.create({ data: { id: sessionId, classId, classroomId, startedById: userId, startedAt: new Date() } });
  await prisma.sessionParticipant.create({ data: { sessionId, userId, joinedAt: new Date() } });

  const person = (id: string, role: string) => JSON.stringify({ id, role, name: "Prueba" });
  await redis.hset(presenceKey, userId, person(userId, "profesor"), otherId, person(otherId, "admin"));
  await redis.hset(connectionsKey, userId, 1);
  assert.equal(await endIfLastAuthorityLeaves(null, sessionId, { id: randomUUID(), name: "Alumno de prueba", role: "alumno" }), false);
  assert.equal(await endIfLastAuthorityLeaves(null, sessionId, actor), false);
  assert.equal((await prisma.classSession.findUniqueOrThrow({ where: { id: sessionId } })).endedAt, null);

  await redis.hdel(presenceKey, otherId);
  await redis.hset(connectionsKey, userId, 2);
  assert.equal(await endIfLastAuthorityLeaves(null, sessionId, actor), false);
  await redis.hset(connectionsKey, userId, 1);
  assert.equal(await authorityConnected(sessionId, null), true);
  assert.equal(await endIfLastAuthorityLeaves(null, sessionId, actor), true);
  assert.ok((await prisma.classSession.findUniqueOrThrow({ where: { id: sessionId } })).endedAt);
  assert.equal((await prisma.scheduledClass.findUniqueOrThrow({ where: { id: classId } })).status, "closed");
  assert.ok((await prisma.sessionParticipant.findUniqueOrThrow({ where: { sessionId_userId: { sessionId, userId } } })).leftAt);
});
