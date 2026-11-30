/**
 * Prueba de concurrencia del Control del lápiz (sin framework de pruebas).
 * Ejecutar con Redis levantado:
 *   npx tsx scripts/pencil-concurrency.ts            (usa REDIS_URL o redis://localhost:6379)
 * Sale con código 1 si alguna regla falla.
 */
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import * as store from "../src/modules/pencil-control/pencil-control.store.js";

const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1, lazyConnect: true });
let failures = 0;
function check(label: string, ok: boolean) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  if (!ok) failures++;
}

async function main() {
  await redis.connect();
  const session = `test-${randomUUID()}`;
  const teacher = { id: "teacher", name: "Profesor" };
  const students = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, name: `Alumno ${i}` }));

  // 1. Con la clave ausente lo tiene el profesor: ningún alumno puede tomarlo.
  const blocked = await Promise.all(students.map((s) => store.takePencil(redis, session, teacher.id, s)));
  check("sin clave (profesor por defecto) nadie lo toma", blocked.every((r) => r === null));

  // 2. El profesor lo suelta → LIBRE.
  check("el profesor suelta (implícito) → libre", (await store.releasePencil(redis, session, teacher.id, teacher.id)) !== null);

  // 3. 50 alumnos lo intentan a la vez: exactamente uno gana.
  const results = await Promise.all(students.map((s) => store.takePencil(redis, session, teacher.id, s)));
  const winners = results.filter((r) => r !== null);
  check(`toma concurrente: 1 ganador (obtenidos ${winners.length})`, winners.length === 1);
  const winner = winners[0]!;
  const loser = students.find((s) => s.id !== winner.holderId)!;

  // 4. Solo el dueño renueva/suelta.
  check("otro no renueva", (await store.renewPencil(redis, session, teacher.id, loser)) === null);
  check("otro no suelta", (await store.releasePencil(redis, session, teacher.id, loser.id)) === null);
  check("el dueño renueva", (await store.renewPencil(redis, session, teacher.id, { id: winner.holderId!, name: "" })) !== null);

  // 5. Desconexión sin regla por defecto: el profesor (implícito) no libera; el dueño sí.
  check("dueño suelta → libre", (await store.releasePencil(redis, session, teacher.id, winner.holderId!, false)) !== null);
  check("estado libre persistido", (await store.readPencil(redis, session))?.holderId === null);

  // 6. Revocar devuelve al profesor (clave ausente).
  await store.grantPencil(redis, session, loser);
  await store.revokePencil(redis, session);
  check("revocar → clave ausente (profesor)", (await store.readPencil(redis, session)) === null);

  // 7. Caducidad: con TTL corto la clave desaparece → vuelve al profesor.
  await store.grantPencil(redis, session, loser);
  await redis.pexpire(store.pencilKey(session), 50);
  await new Promise((r) => setTimeout(r, 120));
  check("caducidad → profesor", (await store.readPencil(redis, session)) === null);

  // 8. Cola: ZADD NX conserva el primer turno.
  const adds = await Promise.all([...students, ...students].map((s) => store.enqueue(redis, session, s)));
  check("cola sin duplicados", adds.filter(Boolean).length === students.length && (await store.listQueue(redis, session)).length === students.length);
  await store.dequeue(redis, session, students[0]!.id);
  check("descartar solicitud", (await store.listQueue(redis, session)).length === students.length - 1);

  await redis.del(store.pencilKey(session), store.queueKey(session), store.queueNamesKey(session));
}

main()
  .catch((error) => {
    console.error("No se pudo ejecutar (¿Redis disponible?):", error instanceof Error ? error.message : error);
    failures++;
  })
  .finally(async () => {
    redis.disconnect();
    process.exit(failures ? 1 : 0);
  });
