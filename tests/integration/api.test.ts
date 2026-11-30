/**
 * Pruebas de integración HTTP/WS contra la API en ejecución (npm run dev → http://localhost:4000).
 * Autenticación móvil: `X-Client: mobile` + `Authorization: Bearer`.
 * Limpieza: los grupos creados se borran físicamente con Prisma al final (la API solo archiva).
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws"; // dependencia transitiva de @fastify/websocket (permite enviar encabezados)
import { API_URL, api, apiAvailable, login } from "../helpers/api.js";
import { prisma } from "../../src/lib/prisma.js";

const createdGroupIds: string[] = [];
const tokens: Record<string, string> = {};
const users: Record<string, any> = {};
let skip: string | false = false;

const unwrap = (body: any, key: string) => body?.data?.[key] ?? body?.data;

before(async () => {
  if (!(await apiAvailable())) {
    skip = `API no disponible en ${API_URL}`;
    return;
  }
  for (const u of ["admin.demo", "profesor.demo", "alumno.demo"]) {
    const { token, user } = await login(u);
    tokens[u] = token;
    users[u] = user;
  }
});

after(async () => {
  for (const id of createdGroupIds) {
    try {
      await prisma.groupMember.deleteMany({ where: { groupId: id } });
      await prisma.group.delete({ where: { id } });
    } catch (error) {
      console.error(`No se pudo borrar el grupo de prueba ${id}:`, (error as Error).message);
    }
  }
  for (const token of Object.values(tokens)) await api("/api/auth/logout", { method: "POST", token }).catch(() => {});
  await prisma.$disconnect();
});

describe("auth", () => {
  test("login correcto devuelve token; credenciales malas → 401", async (t) => {
    if (skip) return t.skip(skip);
    const bad = await api("/api/auth/login", { method: "POST", body: { login: "alumno.demo", password: "incorrecta-123" } });
    assert.equal(bad.status, 401);
    const invalid = await api("/api/auth/login", { method: "POST", body: {} });
    assert.equal(invalid.status, 422);
  });

  test("/me con Bearer y logout invalida el token", async (t) => {
    if (skip) return t.skip(skip);
    const { token } = await login("alumno.demo");
    const me = await api("/api/auth/me", { token });
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.username, "alumno.demo");
    assert.equal((await api("/api/auth/logout", { method: "POST", token })).status, 204);
    assert.equal((await api("/api/auth/me", { token })).status, 401);
    assert.equal((await api("/api/groups/mine", { token })).status, 401);
  });

  test("sin token → 401", async (t) => {
    if (skip) return t.skip(skip);
    assert.equal((await api("/api/auth/me")).status, 401);
    // Con AUTH_DEV_USER (solo desarrollo) las rutas protegidas sin credenciales actúan como ese usuario.
    if (process.env.AUTH_DEV_USER && process.env.NODE_ENV !== "production") {
      t.diagnostic(`AUTH_DEV_USER=${process.env.AUTH_DEV_USER}: /api/groups sin token no se valida como 401`);
      return;
    }
    assert.equal((await api("/api/groups")).status, 401);
  });
});

describe("matriz de autorización", () => {
  test("alumno → 403 en /api/groups y /api/admin/dashboard", async (t) => {
    if (skip) return t.skip(skip);
    assert.equal((await api("/api/groups", { token: tokens["alumno.demo"] })).status, 403);
    assert.equal((await api("/api/admin/dashboard", { token: tokens["alumno.demo"] })).status, 403);
  });

  test("profesor → 403 en /api/student/dashboard; admin → 200 en /api/admin/dashboard", async (t) => {
    if (skip) return t.skip(skip);
    assert.equal((await api("/api/student/dashboard", { token: tokens["profesor.demo"] })).status, 403);
    assert.equal((await api("/api/admin/dashboard", { token: tokens["admin.demo"] })).status, 200);
  });

  test("profesor no puede modificar el grupo de otro profesor", async (t) => {
    if (skip) return t.skip(skip);
    const classes = await api("/api/classes", { token: tokens["alumno.demo"] });
    const foreign = (classes.body.data.classes as any[]).find((c) => c.teacher.id !== users["profesor.demo"].id);
    if (!foreign) return t.skip("No hay grupos de otro profesor visibles para el alumno demo");
    const res = await api(`/api/groups/${foreign.group.id}`, { method: "PATCH", token: tokens["profesor.demo"], body: { name: "Hackeado" } });
    assert.equal(res.status, 403);
  });
});

describe("grupos: CRUD + flujo de código de unión", () => {
  test("crear (profesor) → unirse (alumno) → aparece en miembros → baja y archivado", async (t) => {
    if (skip) return t.skip(skip);
    const prof = tokens["profesor.demo"];
    const alumno = tokens["alumno.demo"];

    assert.equal((await api("/api/groups", { method: "POST", token: prof, body: { name: "x" } })).status, 422);

    const created = await api("/api/groups", { method: "POST", token: prof, body: { name: `Prueba automatizada ${Date.now()}` } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const group = unwrap(created.body, "group");
    createdGroupIds.push(group.id);
    assert.match(group.code, /^[A-Z0-9-]{4,20}$/);

    const renamed = await api(`/api/groups/${group.id}`, { method: "PATCH", token: prof, body: { name: "Prueba automatizada (editado)" } });
    assert.equal(renamed.status, 200);
    assert.equal(unwrap(renamed.body, "group").name, "Prueba automatizada (editado)");

    assert.equal((await api("/api/groups/join", { method: "POST", token: alumno, body: { code: "ZZZZ-NOPE" } })).status, 404);
    const joined = await api("/api/groups/join", { method: "POST", token: alumno, body: { code: group.code.toLowerCase() } });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    assert.equal(unwrap(joined.body, "result").groupId ?? joined.body.data.groupId, group.id);
    assert.equal((await api("/api/groups/join", { method: "POST", token: alumno, body: { code: group.code } })).status, 409);

    const members = await api(`/api/groups/${group.id}/members`, { token: prof });
    assert.equal(members.status, 200);
    const list: any[] = Array.isArray(members.body.data) ? members.body.data : members.body.data.members;
    assert.ok(list.some((m) => m.userId === users["alumno.demo"].id));

    assert.equal((await api(`/api/groups/${group.id}/members/${users["alumno.demo"].id}`, { method: "DELETE", token: prof })).status, 204);
    const archived = await api(`/api/groups/${group.id}`, { method: "DELETE", token: prof });
    assert.equal(archived.status, 200);
    assert.equal(unwrap(archived.body, "group").status, "archived");
  });
});

describe("clases", () => {
  test("crear con fin anterior al inicio → 422", async (t) => {
    if (skip) return t.skip(skip);
    const classes = await api("/api/classes", { token: tokens["profesor.demo"] });
    const own = (classes.body.data.classes as any[]).find((c) => c.teacher.id === users["profesor.demo"].id);
    const res = await api("/api/classes", {
      method: "POST",
      token: tokens["profesor.demo"],
      body: { title: "Clase inválida", groupId: own?.group.id ?? "00000000-0000-4000-8000-000000000000", scheduledStart: "2030-01-01T10:00:00Z", scheduledEnd: "2030-01-01T09:00:00Z" },
    });
    assert.equal(res.status, 422, JSON.stringify(res.body));
    const badDate = await api("/api/classes", {
      method: "POST",
      token: tokens["profesor.demo"],
      body: { title: "Clase inválida", groupId: own?.group.id, scheduledStart: "no-es-fecha", scheduledEnd: "2030-01-01T09:00:00Z" },
    });
    assert.equal(badDate.status, 422);
  });

  test("alumno no puede crear clases → 403", async (t) => {
    if (skip) return t.skip(skip);
    const res = await api("/api/classes", { method: "POST", token: tokens["alumno.demo"], body: {} });
    assert.equal(res.status, 403);
  });
});

describe("perfil", () => {
  test("PATCH con campos de solo lectura → 422", async (t) => {
    if (skip) return t.skip(skip);
    for (const body of [{ username: "otro" }, { email: "x@y.com" }, { role: "admin" }]) {
      const res = await api("/api/profile/me", { method: "PATCH", token: tokens["alumno.demo"], body });
      assert.equal(res.status, 422, `${JSON.stringify(body)} → ${res.status}`);
    }
    const me = await api("/api/profile/me", { token: tokens["alumno.demo"] });
    assert.equal(me.body.data.role, "alumno");
  });
});

/** Aula con sesión en vivo donde el alumno demo es miembro (las crea el seed). */
async function liveClassroom(): Promise<string | null> {
  const classes = await api("/api/classes", { token: tokens["alumno.demo"] });
  const live = (classes.body.data.classes as any[]).find((c) => c.liveSessionId && c.classroomId);
  return live?.classroomId ?? null;
}

describe("aula: lápiz, pantalla compartida y pizarrón", () => {
  test("lápiz REST: tomar mientras lo tiene el profesor → 409; solicitar encola sin duplicar", async (t) => {
    if (skip) return t.skip(skip);
    const classroomId = await liveClassroom();
    if (!classroomId) return t.skip("No hay aula en vivo para el alumno demo");
    const alumno = tokens["alumno.demo"];
    const snap = await api(`/api/classrooms/${classroomId}/pencil`, { token: alumno });
    assert.equal(snap.status, 200);
    if (snap.body.data.pencil.holderId !== null) {
      const take = await api(`/api/classrooms/${classroomId}/pencil/take`, { method: "POST", token: alumno });
      if (snap.body.data.pencil.holderId !== users["alumno.demo"].id) assert.equal(take.status, 409);
    }
    const r1 = await api(`/api/classrooms/${classroomId}/pencil/request`, { method: "POST", token: alumno });
    const r2 = await api(`/api/classrooms/${classroomId}/pencil/request`, { method: "POST", token: alumno });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r2.body.data.queue.filter((e: any) => e.userId === users["alumno.demo"].id).length, 1);
    // Limpieza: el alumno retira su propia solicitud.
    const dismiss = await api(`/api/classrooms/${classroomId}/pencil/queue/${users["alumno.demo"].id}`, { method: "DELETE", token: alumno });
    assert.equal(dismiss.status, 200, JSON.stringify(dismiss.body));
    // Otro alumno no puede revocar.
    assert.equal((await api(`/api/classrooms/${classroomId}/pencil/revoke`, { method: "POST", token: alumno })).status, 403);
  });

  test("pantalla compartida: alumno → 403", async (t) => {
    if (skip) return t.skip(skip);
    const classroomId = await liveClassroom();
    if (!classroomId) return t.skip("No hay aula en vivo para el alumno demo");
    const res = await api(`/api/classrooms/${classroomId}/screen-share/start`, { method: "POST", token: tokens["alumno.demo"], body: {} });
    assert.equal(res.status, 403);
  });

  test("pizarrón por WebSocket: trazo sin lápiz → error pencil_required", async (t) => {
    if (skip) return t.skip(skip);
    const classroomId = await liveClassroom();
    if (!classroomId) return t.skip("No hay aula en vivo para el alumno demo");
    const snap = await api(`/api/classrooms/${classroomId}/pencil`, { token: tokens["alumno.demo"] });
    if (snap.body.data.pencil.holderId === users["alumno.demo"].id) return t.skip("El alumno tiene el lápiz");

    const url = `${API_URL.replace(/^http/, "ws")}/api/classrooms/${classroomId}/ws`;
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${tokens["alumno.demo"]}` } });
    const error = await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Sin respuesta del WebSocket en 5 s")), 5000);
      ws.on("error", (e) => (clearTimeout(timer), reject(e)));
      ws.on("unexpected-response", (_req, res) => (clearTimeout(timer), reject(new Error(`Handshake ${res.statusCode}`))));
      ws.on("open", () => {
        // Se espera a recibir el estado inicial antes de dibujar.
        setTimeout(() => {
          ws.send(
            JSON.stringify({
              type: "whiteboard.stroke.started",
              data: { stroke: { id: `test-${Date.now()}`, authorId: "x", tool: "pen", color: "#0f172a", width: 2, points: [{ x: 1, y: 1 }] } },
            }),
          );
        }, 300);
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === "error") {
          clearTimeout(timer);
          resolve(msg.data);
        }
      });
    });
    ws.close();
    assert.equal(error.code, "pencil_required");
  });
});
