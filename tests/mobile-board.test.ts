import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { API_URL, api, login } from "./helpers/api.js";

// Aula exclusiva de QA: nunca modifica una clase compartida si no se proporciona UUID.
test("operaciones móviles: permisos, ACK atómico, reintentos, borrado y restauración", {
  skip: !process.env.INNOVACION_CLASSROOM,
}, async () => {
  const room = process.env.INNOVACION_CLASSROOM!;
  const teacher = await login("profesor.demo"), student = await login("alumno.demo");
  const base = `/api/classrooms/${room}`;
  const command = (token: string, body: unknown) => api(`${base}/whiteboard/op`, { method: "POST", token, body });
  const action = (name: string, body = {}) => api(`${base}/pencil/${name}`, { method: "POST", token: teacher.token, body });
  assert.equal((await action("revoke")).status, 200);
  const stroke = { id: `qa-${randomUUID()}`, authorId: "spoof", tool: "pen", color: "#2563eb", width: 4,
    points: [{ x: 12, y: 20 }, { x: 400, y: 220 }] };
  const body = { operation: "commit", clientMsgId: randomUUID(), stroke };
  assert.equal((await api(`${base}/whiteboard/op`, { method: "POST", body })).status, 401);
  assert.equal((await command(teacher.token, { operation: "commit" })).status, 422);
  assert.equal((await command(student.token, body)).body.code, "pencil_required");
  const results = await Promise.all(Array.from({ length: 8 }, () => command(teacher.token, body)));
  for (const r of results) {
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.seq, results[0]!.body.data.seq);
    assert.equal(r.body.data.stroke.authorId, teacher.user.id);
  }
  assert.equal(results.filter(r => !r.body.data.duplicate).length, 1);
  const state = await api(`${base}/whiteboard`, { token: teacher.token });
  assert.equal(results[0]!.body.data.pageId, state.body.data.currentPageId);
  assert.ok(state.body.data.strokes.some((s: any) => s.id === stroke.id), "REST y snapshot deben compartir la página Redis");
  const wrongPage = await command(teacher.token, { operation: "commit", clientMsgId: randomUUID(), pageId: "pagina-inexistente", stroke: { ...stroke, id: randomUUID() } });
  assert.equal(wrongPage.status, 409);
  assert.equal(wrongPage.body.code, "page_mismatch");

  assert.equal((await command(teacher.token, { ...body, stroke: { ...stroke, width: 8 } })).body.code, "idempotency_conflict");
  assert.equal((await command(teacher.token, { ...body, clientMsgId: randomUUID() })).body.code, "stroke_exists");
  const participant = new WebSocket(`${API_URL.replace(/^http/, "ws")}${base}/ws`, { headers: { authorization: `Bearer ${student.token}`, "x-client": "mobile" } });
  try {
    await new Promise<void>((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error("Alumno no conectado")),5000);
      participant.on("message", raw => { if (JSON.parse(raw.toString()).type === "whiteboard.state") { clearTimeout(timer);resolve(); } });
      participant.on("error", error => { clearTimeout(timer);reject(error); });
    });
    assert.equal((await action("grant", { userId: student.user.id })).status, 200);
    assert.equal((await command(teacher.token, { ...body, clientMsgId: randomUUID(), stroke: { ...stroke, id: randomUUID() } })).body.code,"pencil_required");
    assert.equal((await command(student.token, { operation: "remove", clientMsgId: randomUUID(), strokeId: stroke.id })).body.code, "stroke_forbidden");
    const own = { ...stroke, id: `qa-${randomUUID()}` };
    const put = await command(student.token, { operation: "commit", clientMsgId: randomUUID(), stroke: own });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.data.stroke.authorId, student.user.id);
    for (const operation of ["remove", "restore", "remove"]) {
      const result = await command(student.token, { operation, clientMsgId: randomUUID(), ...(operation === "remove" ? { strokeId: own.id } : { stroke: own }) });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.ok(result.body.data.seq > put.body.data.seq);
    }
  } finally {
    participant.close();
    await action("revoke");
    const cleanup = await command(teacher.token, { operation: "remove", clientMsgId: randomUUID(), strokeId: stroke.id });
    assert.equal(cleanup.status, 200);
  }
});
