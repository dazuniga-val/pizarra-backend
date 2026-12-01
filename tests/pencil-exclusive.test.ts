import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { API_URL, api, login } from "./helpers/api.js";

function next(ws: WebSocket, type: string): Promise<any> {
  return new Promise((resolve,reject) => {
    const timer=setTimeout(() => { ws.off("message",message);reject(new Error(`Falta ${type}`)); },5000);
    function message(raw: WebSocket.RawData) {
      const value=JSON.parse(raw.toString());
      if(value.type===type) { clearTimeout(timer);ws.off("message",message);resolve(value); }
    }
    ws.on("message",message);
  });
}
function send(ws: WebSocket,type:string,data:unknown) { ws.send(JSON.stringify({type,data})); }

test("lápiz exclusivo por HTTP y WS: al cederlo el docente/admin dejan de dibujar", {skip:!process.env.INNOVACION_CLASSROOM},async () => {
  const room=process.env.INNOVACION_CLASSROOM!;
  const teacher=await login("profesor.demo"),student=await login("alumno.demo"),admin=await login("admin.demo");
  const path=`/api/classrooms/${room}`;
  const pencil=(action:string,body={})=>api(`${path}/pencil/${action}`,{method:"POST",token:teacher.token,body});
  const op=(token:string,body:unknown)=>api(`${path}/whiteboard/op`,{method:"POST",token,body});
  assert.equal((await pencil("revoke")).status,200);
  const webLogin=await fetch(API_URL+"/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({login:"profesor.demo",password:process.env.DEMO_PASSWORD??"Demo1234!"})});
  const cookie=webLogin.headers.get("set-cookie")?.split(";")[0];assert.ok(cookie);
  const url=API_URL.replace(/^http/,"ws")+path+"/ws";
  const web=new WebSocket(url,{headers:{cookie}});
  const mobile=new WebSocket(url,{headers:{authorization:`Bearer ${student.token}`,"x-client":"mobile"}});
  await Promise.all([next(web,"whiteboard.state"),next(mobile,"whiteboard.state")]);
  const make=(id:string,authorId=teacher.user.id)=>({id,authorId,tool:"pen",color:"#2563eb",width:4,points:[{x:100,y:100},{x:200,y:200}]});
  try {
    const partial=make("partial-"+randomUUID());
    const started=next(mobile,"whiteboard.stroke.started");send(web,"whiteboard.stroke.started",{stroke:partial});await started;
    assert.equal((await pencil("grant",{userId:student.user.id})).status,200);
    // El docente empezó ANTES de cederlo: tampoco puede confirmar el trazo después.
    const rejectedEnd=next(web,"error");send(web,"whiteboard.stroke.ended",{strokeId:partial.id});
    assert.equal((await rejectedEnd).data.code,"pencil_required");
    const rejectedBegin=next(web,"error");send(web,"whiteboard.stroke.started",{stroke:make("denied-"+randomUUID())});
    assert.equal((await rejectedBegin).data.code,"pencil_required");
    for(const owner of [teacher,admin]) {
      const result=await op(owner.token,{operation:"commit",clientMsgId:randomUUID(),stroke:make(randomUUID(),owner.user.id)});
      assert.equal(result.status,403);assert.equal(result.body.code,"pencil_required");
    }
    const own=make("allowed-"+randomUUID(),student.user.id);
    assert.equal((await op(student.token,{operation:"commit",clientMsgId:randomUUID(),stroke:own})).status,200);
    const board=await api(`${path}/whiteboard`,{token:teacher.token});
    assert.ok(board.body.data.strokes.some((s:any)=>s.id===own.id));
    assert.ok(!board.body.data.strokes.some((s:any)=>s.id===partial.id));
    assert.equal((await op(student.token,{operation:"remove",clientMsgId:randomUUID(),strokeId:own.id})).status,200);
  } finally {
    await pencil("revoke");web.close();mobile.close();
  }
});
