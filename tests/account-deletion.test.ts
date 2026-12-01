/**
 * Eliminación de cuenta desde la app (Apple 5.1.1(v) / Google Play).
 * Crea un alumno desechable, borra su cuenta y comprueba que la sesión y la fila desaparecen.
 * Requiere la API en ejecución (`npm run dev`); se omite si no responde.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, apiAvailable } from "./helpers/api.js";
import { prisma } from "../src/lib/prisma.js";

let skip: string | false = false;
const unique = Date.now().toString(36);

before(async () => {
  if (!(await apiAvailable())) skip = "API no disponible";
});

after(async () => {
  // Por si una aserción falla antes del DELETE: no dejar cuentas de prueba.
  await prisma.user.deleteMany({ where: { username: { startsWith: `qa-del-${unique}` } } });
  await prisma.$disconnect();
});

describe("eliminación de cuenta", () => {
  test("DELETE /api/profile/me borra al usuario y su sesión", async (t) => {
    if (skip) return t.skip(skip);

    const registered = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: "Cuenta QA Temporal",
        username: `qa-del-${unique}`,
        email: `qa-del-${unique}@example.com`,
        password: "Temporal123",
      },
    });
    assert.equal(registered.status, 201);
    const token: string = registered.body.data.token;
    const userId: string = registered.body.data.user.id;
    assert.ok(token && userId);

    assert.equal((await api("/api/auth/me", { token })).status, 200);

    assert.equal((await api("/api/profile/me", { method: "DELETE", token })).status, 204);

    assert.equal((await api("/api/auth/me", { token })).status, 401);
    assert.equal(await prisma.user.findUnique({ where: { id: userId } }), null);
  });
});
