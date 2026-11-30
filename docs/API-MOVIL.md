# API para la app móvil · aulaUVEG

Guía para quien programa la app móvil contra el backend (`pizarra_backend_innovacion`). Todo lo que hace la web está disponible por **REST + JSON**. El tiempo real del aula (pizarrón, presencia, lápiz, moderación) va por **un WebSocket por clase**.

> Estado: los endpoints marcados ✅ se probaron con un token móvil contra MySQL y Redis locales (30-nov-2026). Los demás compilan y siguen el mismo contrato, pero aún no tienen prueba manual.

---

## 1. Conexión

| Ambiente | URL base |
|---|---|
| Local (docker-compose) | `http://<IP-de-tu-PC>:4000/api` (en un emulador Android: `http://10.0.2.2:4000/api`) |
| Servidor del curso | por definir |

- Todas las rutas empiezan con `/api`.
- Envía `Accept: application/json`. Usa `Content-Type: application/json` **solo cuando mandes cuerpo**: si lo mandas vacío, responde `400 bad_request`.
- Fechas en **ISO 8601 UTC** (`2026-12-01T15:00:00.000Z`). Los ids son **UUID**, salvo el de categoría de grupo, que es numérico.

### Formato de respuesta

```jsonc
// Éxito
{ "data": { ... } }          // 200 / 201
                             // 204 sin cuerpo

// Error
{ "message": "Texto para mostrar", "code": "codigo_maquina", "errors": { "campo": ["detalle"] } }
```

Decide siempre con `code`, nunca con `message`. `errors` solo viene en `422 validation`.

| HTTP | `code` típico | Qué hacer en la app |
|---|---|---|
| 400 | `bad_request` | JSON mal formado o vacío. |
| 401 | `unauthorized` | Token inválido o vencido: borra el token y manda a Login. |
| 403 | `forbidden` | El rol no tiene permiso. |
| 404 | `not_found` | El recurso no existe o no te pertenece. |
| 409 | según el módulo | Conflicto de estado (clase terminada, aula llena, lápiz ocupado…). |
| 422 | `validation` | Muestra `errors[campo]` junto a cada campo. |
| 423 / 429 | `account_locked` / `too_many_attempts` | Solo en login. |
| 500 / 503 | `server` / `unavailable` | Reintenta más tarde. |

---

## 2. Autenticación

La web usa una cookie; **la app usa un token Bearer**. Los dos apuntan a la misma sesión en Redis, así que todos los endpoints aceptan ambos.

### `POST /auth/login` ✅

Encabezado obligatorio para la app: **`X-Client: mobile`**. Sin él, el servidor responde con una cookie y no devuelve token.

```json
{ "login": "alumno.demo", "password": "********", "remember": true }
```

- `login` acepta usuario o correo.
- `remember: true` hace que la sesión dure **30 días**; sin él dura **8 horas**.

Respuesta `200`:

```json
{
  "data": {
    "user": { "id": "uuid", "name": "Alumno Demo", "username": "alumno.demo", "email": "…", "role": "alumno", "area": null },
    "token": "opaco-43-caracteres",
    "expiresIn": 2592000
  }
}
```

Errores: `401 invalid_credentials` · `422 validation` · `423 account_locked` · `429 too_many_attempts` · `503`.

A partir de aquí, envía en **cada** petición (REST y WebSocket):

```
Authorization: Bearer <token>
```

- **Guarda el token en almacenamiento seguro** (Keychain o Keystore; con Expo, `expo-secure-store`). No uses AsyncStorage sin cifrar.
- No hay *refresh token*: cuando llegue un `401`, vuelve a Login.
- `role` es `"admin" | "profesor" | "alumno"` y define qué pantallas mostrar.

| Método | Ruta | Respuesta |
|---|---|---|
| `GET` | `/auth/me` ✅ | `{ user }`: valida el token al abrir la app. |
| `POST` | `/auth/logout` | `204`: invalida el token en el servidor. Bórralo también en el dispositivo. |
| `POST` | `/auth/password/forgot` ✅ | `{ login }` → siempre `200 { ok, message }` (no revela si la cuenta existe). Límite: 3 por identificador y 10 por IP cada 15 min. Genera un token de un solo uso (30 min). |
| `POST` | `/auth/password/reset` ✅ | `{ token, password }` (mín. 8) → `200 { ok }` · `400 invalid_token` · `422`. Cierra **todas** las sesiones del usuario (los tokens móviles dejan de servir). |

Recuperación de contraseña: no hay servidor de correo. El enlace `${FRONT_URL}/restablecer?token=…` (`FRONT_URL`, por defecto `http://localhost:3000`) se escribe en el log de la API con `app.log.info` (mailer intercambiable en `src/modules/auth/auth.mailer.ts`). La app puede abrir ese enlace web o pedir el token y llamar a `/auth/password/reset`.

Usuarios de demostración (seed local): `admin.demo`, `profesor.demo`, `alumno.demo`. La contraseña está en `prisma/seed.ts` (`DEMO_PASSWORD`).

---

## 3. Endpoints REST por módulo

Notación de roles: **T** = cualquiera con sesión · **P** = profesor · **A** = admin · **Al** = alumno.

### 3.1 Dashboards

| Método | Ruta | Rol | Respuesta |
|---|---|---|---|
| `GET` | `/student/dashboard` | Al | `{ student, generatedAt, todayClasses[], upcomingClasses[], groups[] }` |
| `GET` | `/admin/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD` | P, A | Métricas. El profesor solo ve sus grupos. |

`StudentClass`: `{ id, title, groupId, groupName, teacherName, classroomId, startsAt, endsAt, status: "live"|"scheduled"|"finished"|"cancelled" }`. Con `status: "live"`, usa `classroomId` para entrar al aula (sección 4).

### 3.2 Grupos (`/groups`)

| Método | Ruta | Rol | Cuerpo / query | Respuesta |
|---|---|---|---|---|
| `GET` | `/groups?status=active\|archived\|all` ✅ | P, A | por defecto `active` | `Group[]` |
| `POST` | `/groups` ✅ | P, A | `{ name, categoryId? }` | `201 Group` (el código se genera solo) |
| `GET` | `/groups/categories` | T | | `{ id, name }[]` |
| `GET` | `/groups/mine` ✅ | Al | | `Group[]` del alumno |
| `POST` | `/groups/join` | Al | `{ code }`: acepta el código o un enlace que lo contenga | `{ groupId, groupName }` |
| `GET` | `/groups/:id` | dueño, A | | `Group` |
| `PATCH` | `/groups/:id` | dueño, A | `{ name?, categoryId?, status? }` | `Group` |
| `DELETE` | `/groups/:id` | dueño, A | | archiva (no borra) |
| `POST` | `/groups/:id/code/regenerate` | dueño, A | | `Group` con código nuevo |
| `GET` | `/groups/:id/members` ✅ | dueño, A | | `Member[]` |
| `POST` | `/groups/:id/members` | dueño, A | `{ email }` o `{ username }` o `{ userId }` | `201 Member` (solo usuarios con rol alumno) |
| `PATCH` | `/groups/:id/members/:userId` | dueño, A | `{ role: "alumno"\|"ayudante" }` | `Member` |
| `DELETE` | `/groups/:id/members/:userId` | dueño, A | | `204` |

```ts
Group  = { id, name, code, status: "active"|"archived", category: { id, name } | null,
           teacher: { id, name }, memberCount, createdAt, updatedAt }
Member = { userId, name, username, email, role: "alumno"|"ayudante", joinedAt }
```

Errores de `join`: `404 invalid_code` (también si el grupo está archivado) · `409 already_member` · `409 group_full` (máximo 60 alumnos).

### 3.3 Clases (`/classes`)

Una **clase** es la sesión de videollamada con pizarrón. Un **aula** (`classroomId`) es el salón donde ocurre.

| Método | Ruta | Rol | Cuerpo / query | Respuesta |
|---|---|---|---|---|
| `GET` | `/classes?from&to&groupId` ✅ | T | fechas ISO, opcionales | `{ classes: Class[] }`. El profesor ve las de sus grupos, el alumno las de sus grupos y el admin todas. |
| `POST` | `/classes` | P, A | `{ title, groupId, classroomId?, scheduledStart, scheduledEnd, accessMode?: "group"\|"code" }` | `201 Class` |
| `GET` | `/classes/:classId` | T | | `Class` |
| `PATCH` | `/classes/:classId` | P, A | mismos campos sin `groupId` (solo si está programada) | `Class` |
| `POST` | `/classes/:classId/cancel` | P, A | | `Class` |
| `POST` | `/classes/:classId/open` | P, A | | `Class` con `liveSessionId`: abre la sesión en vivo |
| `POST` | `/classes/:classId/close` | P, A | | `Class`: termina la sesión y avisa por WS `class.closed` |
| `GET` | `/classes/:classId/boards` | T | | `SavedBoard[]` |
| `POST` | `/classes/join` ✅ | T | `{ code }` | `{ classId, classroomId, title, status }`: canjea el código de una clase con `accessMode: "code"` (programada o abierta). Da acceso al aula durante 24 h aunque no seas del grupo. Si `status` es `"open"`, entra con `classroomId` (sección 4). Errores: `404 invalid_code` · `409 invalid_status`. |

```ts
Class = { id, title, status: "scheduled"|"open"|"closed"|"cancelled", accessMode: "group"|"code",
          accessCode: string|null /* solo P/A */, scheduledStart, scheduledEnd, group: { id, code, name },
          classroomId, teacher: { id, name }, liveSessionId, savedBoards }
SavedBoard = { id, title, sessionId, createdAt, createdBy: { id, name } }
```

Errores: `422` (fechas: el fin debe ser posterior al inicio) · `403` (el grupo no es tuyo) · `409 invalid_status` · `409 no_classroom` · `409 classroom_busy`.

### 3.5 Aulas (`/classrooms`)

Catálogo de aulas (`src/modules/classrooms`). Comparte el prefijo con Llamada, Pizarrón, Moderación, Lápiz y Pantalla (`/classrooms/:classroomId/<acción>`).

| Método | Ruta | Rol | Cuerpo / query | Respuesta |
|---|---|---|---|---|
| `GET` | `/classrooms?groupId` ✅ | T | `groupId` opcional | `{ classrooms: Classroom[] }`: admin todas; profesor y alumno las de sus grupos. |
| `GET` | `/classrooms/:id/info` ✅ | T | | `{ classroom }` · `403` · `404` |
| `POST` | `/classrooms` ✅ | A | `{ name, capacity?=61, groupId? }` | `201 { classroom }` |
| `PATCH` | `/classrooms/:id` ✅ | A | `{ name?, capacity?, groupId? }` | `{ classroom }` |

```ts
Classroom = { id, name, capacity, group: { id, code, name } | null,
              liveSession: { id, classId, title, startedAt } | null }
```

### 3.4 Perfil (`/profile`)

| Método | Ruta | Rol | Cuerpo | Respuesta |
|---|---|---|---|---|
| `GET` | `/profile/me` ✅ | T | | `Profile` |
| `PATCH` | `/profile/me` ✅ | T | `{ name?, area?, preferences? }` | `Profile` |
| `PUT` | `/profile/me/avatar` | T | `{ image: "<base64 o data:image/...;base64,...>" }`: PNG, JPG o WEBP, máximo 2 MB | `Profile` |
| `DELETE` | `/profile/me/avatar` | T | | `204` |
| `GET` | `/profile/me/avatar` | T | | La imagen binaria: requiere el mismo `Authorization` |

```ts
Profile = { id, name, username, email, role, area, avatarUrl: string|null, createdAt,
            preferences: { theme: "light"|"dark"|"system", language: "es"|"en", notifications: boolean,
                           cameraDeviceId: string|null, micDeviceId: string|null } }
```

- `username`, `email` y `role` son de solo lectura: si los mandas, responde `422`.
- Para mostrar el avatar en un `<Image>`, pasa el encabezado `Authorization`. La URL sola no basta porque requiere sesión.

---

## 4. Entrar a una clase en vivo (aula)

Flujo recomendado:

```
1. GET  /classrooms/:classroomId/session   → valida el acceso sin entrar (pantalla "lobby")
2. POST /classrooms/:classroomId/join      → registra la asistencia y valida el cupo
3. WS   /classrooms/:classroomId/ws        → tiempo real (sección 5)
   POST /classrooms/:classroomId/media/token → audio y video con LiveKit (sección 4.3)
4. GET  /classrooms/:classroomId/whiteboard, /pencil, /moderation, /screen-share → estado inicial
5. POST /classrooms/:classroomId/leave     → al salir (204)
```

| Método | Ruta | Rol | Respuesta |
|---|---|---|---|
| `GET` | `/classrooms/:id/session` ✅ | T | `{ session }` |
| `POST` | `/classrooms/:id/join` | T | `{ session, participants[] }` |
| `POST` | `/classrooms/:id/leave` | T | `204` |
| `GET` | `/classrooms/:id/whiteboard` | T | `{ strokes[], pencil }` (lienzo lógico de 1600×900) |
| `POST` | `/classrooms/:id/whiteboard/save` | P, A | `{ title? }` → guarda el tablero |
| `GET` | `/classrooms/:id/moderation` | T | `{ whiteboardOpen, screenShare, lockedMics[] }` |

```ts
Session     = { id, classroomId, subjectCode, subjectName, teacher: { id, name }, status: "live",
                startedAt, studentCapacity, connectedStudents }
Participant = { id, name, role, micOn, camOn, handRaised, connection: "online"|"reconnecting"|"offline" }
```

Errores de acceso: `404 not_found` · `403 forbidden` (no es de tu grupo, o te expulsaron) · `409 ended` (no hay clase en vivo) · `409 full` (61 personas).

### 4.1 Control del lápiz (REST) ✅

Solo quien tiene el lápiz puede dibujar. El servidor rechaza cualquier trazo ajeno.

| Método | Ruta | Quién | Respuesta / error |
|---|---|---|---|
| `GET` | `/classrooms/:id/pencil` ✅ | T | `{ pencil, queue }` |
| `POST` | `/classrooms/:id/pencil/request` ✅ | T | `{ queue }`: pide el turno |
| `POST` | `/classrooms/:id/pencil/take` ✅ | T | `{ pencil }` · `409 pencil_busy` |
| `POST` | `/classrooms/:id/pencil/release` | quien lo tiene | `{ pencil }` · `409 pencil_not_holder` |
| `POST` | `/classrooms/:id/pencil/renew` | quien lo tiene | `{ pencil }`: **llámalo cada 20 s** mientras lo tengas |
| `POST` | `/classrooms/:id/pencil/grant` | P | `{ userId }` → `{ pencil }` · `403 pencil_forbidden` |
| `POST` | `/classrooms/:id/pencil/revoke` | P | `{ pencil }`: vuelve al profesor |
| `DELETE` | `/classrooms/:id/pencil/queue/:userId` | P | `{ queue }` |

```ts
Pencil     = { holderId: string|null, holderName: string|null, expiresAt: number|null /* epoch ms */ }
QueueEntry = { userId, userName, requestedAt /* epoch ms */ }
```

Reglas:
- **Sin dueño explícito**, el lápiz es del profesor.
- `holderId: null` significa **libre**, y cualquiera puede tomarlo.
- Si quien lo tiene **no lo renueva en 60 s** o se desconecta, el lápiz vuelve al profesor.

### 4.2 Compartir pantalla (REST) ✅

| Método | Ruta | Quién | Respuesta |
|---|---|---|---|
| `GET` | `/classrooms/:id/screen-share` ✅ | T | `{ screenShare: { active, presenterId, presenterName, startedAt } }` |
| `POST` | `/classrooms/:id/screen-share/start` | profesor de la sesión | `{ screenShare }` · otro rol: `403 forbidden` ✅ |
| `POST` | `/classrooms/:id/screen-share/stop` | profesor de la sesión | `{ screenShare }` |
| `POST` | `/classrooms/:id/screen-share/token` | T | Igual que `POST /classrooms/:id/media/token` (sección 4.3) |

Hay **una sola** implementación: la de Moderación. Estos endpoints son una fachada REST sobre el mismo estado que `moderation.state.screenShare` (también en `GET /classrooms/:id/moderation`); `start`/`stop` difunden `moderation.state` a la sala. Las **imágenes** solo viajan por WebSocket: para **ver** la pantalla escucha `screenshare.frame` y, para transmitir, envía `screenshare.frame` (sección 5.3). Al entrar con la pantalla activa recibes el último cuadro.

### 4.3 Audio y video (LiveKit) ✅

| Método | Ruta | Quién | Respuesta |
|---|---|---|---|
| `POST` | `/classrooms/:id/media/token` | T (no expulsado) | `{ url, token, room, micLocked }` · `403 kicked` · `409 ended` |

- `url`: servidor LiveKit (`ws://localhost:7880` en desarrollo; desde un emulador o teléfono usa la IP del equipo y ajusta `rtc.node_ip` en `docker/livekit/livekit.yaml`). `room` = id de la sesión en vivo.
- La **identidad** en LiveKit es el **id del usuario**: empareja las pistas remotas con `Participant.id`. `metadata` = `{ role, isTeacher }`.
- Permisos: suscribirse a todo; publicar `camera`; `microphone` para la autoridad o cuando se concede la palabra; `screen_share` para profesor de la sesión o admin. El token dura 2 h (LiveKit lo renueva mientras sigues conectado).
- `micLocked: true` (o el evento `moderation.muted`): mantén el micrófono silenciado. Al expulsarte, el servidor te saca de la sala de LiveKit y ya no emite tokens (`403 kicked`).
- SDKs: Flutter `livekit_client`; React Native `@livekit/react-native` + `livekit-client`. Activa `adaptiveStream` y `dynacast` y publica la cámara con simulcast (61 personas).

```dart
final room = Room(roomOptions: const RoomOptions(adaptiveStream: true, dynacast: true));
await room.connect(data['url'], data['token']);
await room.localParticipant?.setCameraEnabled(true);
await room.localParticipant?.setMicrophoneEnabled(!data['micLocked']);
```

---

## 5. WebSocket del aula

```
ws://<host>:4000/api/classrooms/:classroomId/ws
Authorization: Bearer <token>
```

- **Manda el token como encabezado**, no en la URL (las URLs quedan en los logs). React Native acepta headers: `new WebSocket(url, undefined, { headers: { Authorization: "Bearer …" } })`. Con Flutter: `IOWebSocketChannel.connect(url, headers: {...})`.
- La conexión aplica las mismas reglas que `join` (cupo, expulsión, clase en vivo). Si no cumple, el *handshake* responde 401, 403, 404 o 409.
- Mensajes máximos de **256 KB**.
- **Reconexión:** si se cae, reconecta con espera exponencial (1 s, 2 s, 4 s… hasta 30 s). Al reconectar, el servidor vuelve a mandar el estado completo.

### 5.1 Formato

```jsonc
// Cliente → servidor
{ "type": "dominio.accion", "data": { ... } }

// Servidor → cliente
{ "type": "dominio.evento", "data": { ... }, "senderId": "uuid", "senderRole": "profesor", "sentAt": 1796071234412 }

// Error dirigido solo a ti
{ "type": "error", "data": { "code": "pencil_busy", "message": "…" } }
```

### 5.2 Al conectarte recibes

`participants.snapshot` · `whiteboard.state` · `pencil.changed` · `pencil.queue.changed` · `moderation.state` (incluye `screenShare`) · `screenshare.frame` (último cuadro, si hay pantalla compartida).

### 5.3 Eventos

| Módulo | Cliente → servidor | Servidor → sala |
|---|---|---|
| Llamada | `participant.update { micOn?, camOn?, handRaised? }` | `participants.snapshot` · `participant.joined` · `participant.left` · `participant.updated` |
| Pizarrón (requiere el lápiz) | `whiteboard.stroke.started { stroke }` · `whiteboard.stroke.appended { strokeId, points[] }` · `whiteboard.stroke.ended { strokeId }` · `whiteboard.stroke.removed { strokeId }` · `whiteboard.stroke.restored { strokeId }` · `whiteboard.cleared` | Los mismos eventos con el emisor · `whiteboard.state` |
| Lápiz | `pencil.request` · `pencil.take` · `pencil.release` · `pencil.renew` · `pencil.grant { userId }` · `pencil.revoke` · `pencil.queue.dismiss { userId }` | `pencil.changed` · `pencil.queue.changed` · `pencil.renewed` (solo a ti) |
| Moderación (solo profesor) | `moderation.mic.lock { userId }` · `moderation.mic.unlock { userId }` · `moderation.mic.lock_all` · `moderation.mic.unlock_all` · `moderation.kick { userId }` · `moderation.whiteboard.set { open }` | `moderation.state` · `moderation.muted { userIds }` · `moderation.kicked { userId }` |
| Pantalla compartida (solo profesor) | `screenshare.start` · `screenshare.stop` · `screenshare.frame { data: "data:image/jpeg\|webp;base64,…", width, height }` (máximo 1 cuadro cada 150 ms, ≤ 240 000 caracteres) | `moderation.state` (campo `screenShare`) · `screenshare.frame { data, width, height, capturedAt }` · error `not_sharing` |
| Clases | | `class.closed { classId, sessionId, endedAt }`: cierra la pantalla del aula |

Formato del trazo (el servidor descarta lo que no cumpla):

```ts
Stroke = { id: string /* máx. 64 */, authorId: string,
           tool: "pen"|"eraser"|"line"|"rectangle"|"ellipse"|"text"|"bucket",
           color: string /* hexadecimal #RRGGBB */, width: number /* entero: 1-32; borrador: 1-64 */,
           points: { x: number, y: number }[] /* máx. 5000 por trazo, 500 por evento */,
           text?: string, fill?: boolean }
```

Las coordenadas van en el **lienzo lógico de 1600×900**. Escálalas al tamaño de la pantalla del teléfono.

`bucket` contiene exactamente un punto inicial. Se envía como `whiteboard.stroke.restored { stroke, pageId }`, en el orden de las demás operaciones. Los rellenos nuevos guardan `fillMask`, con intervalos en base 36 sobre la cuadrícula de 1600×900; los campos opcionales `fillAnchorId` y `fillAnchorPoint` permiten desplazarla junto con una figura. `brushStyle` indica el estilo del lápiz. Para deshacer se elimina el identificador de la operación. Los clientes móviles deben implementar estos campos y colores hexadecimales antes de usar tableros que los contengan; el contrato completo de confirmación está en `src/modules/whiteboard/MOBILE.md`.

Si recibes `moderation.kicked` con tu `userId`, cierra el aula: el servidor rechazará que vuelvas a entrar a esa sesión.

---

## 6. Rendimiento del pizarrón (reto de 150 ms)

- Agrupa los puntos y manda `whiteboard.stroke.appended` cada **~50 ms** mientras se dibuja. No mandes un mensaje por punto.
- Dibuja en un *canvas* nativo (Skia en React Native, `CustomPainter` en Flutter) y repinta con `requestAnimationFrame` o el equivalente.
- Para la evidencia del reto, mide el intervalo entre repintados en el dispositivo y, por separado, la latencia (`Date.now() - sentAt`).

---

## 7. Lo que la app NO puede hacer todavía

| Falta | Impacto |
|---|---|
| Notificaciones push | No existen (no hay registro de token del dispositivo). |

---

## 8. Probar rápido con curl

```bash
A=http://localhost:4000/api
T=$(curl -s -X POST $A/auth/login -H 'content-type: application/json' -H 'X-Client: mobile' \
     -d '{"login":"alumno.demo","password":"<DEMO_PASSWORD>"}' | jq -r .data.token)
curl -s $A/student/dashboard -H "Authorization: Bearer $T" | jq
```

## Actualización: pizarrón y control de clase

El profesor de la sesión y los administradores pueden enviar `whiteboard.page.add`, `whiteboard.page.switch { pageId }` y `whiteboard.page.remove { pageId }`. El servidor difunde `whiteboard.page.added`, `whiteboard.page.switched` y `whiteboard.page.removed` con páginas, página actual y trazos. Incluye `pageId` en los eventos de dibujo para detectar cambios de página. `POST /classrooms/:id/whiteboard/save` acepta `scope` (`all` o `page`) y `pageId` opcional. `GET /classrooms/:id/whiteboard/versions` y `/versions/:versionId` consultan versiones automáticas para profesor o admin.

Los alumnos ingresan sin la palabra. Levantan la mano con `participant.update`; la autoridad usa `moderation.floor.grant`, `moderation.floor.revoke` y `moderation.hand.lower` con `{ userId }`. `moderation.state` incluye `floor` y `handQueue`. `POST /classrooms/:id/end` finaliza la sesión. Los eventos `class.ending`, `class.ending_cancelled` y `class.closed` informan sobre el cierre.

La app debe pedir confirmación antes de `POST /classrooms/:id/leave`. Si sale deliberadamente el último profesor o administrador conectado, el servidor finaliza la sesión y difunde `class.closed`; si queda otra persona con cualquiera de esos roles, la clase continúa. Ante una desconexión inesperada se mantiene el plazo de reconexión configurado antes del cierre automático.

Para mover una figura o texto, el cliente autorizado envía `whiteboard.stroke.move { strokeId, position: { x, y }, pageId }`, donde `position` es la nueva posición del primer punto. El servidor valida permisos y coordenadas, conserva el orden de dibujo y difunde `whiteboard.stroke.moved { stroke, pageId }` a toda la sala. En rectángulos y elipses, `stroke.fill` indica si la figura está rellena; su ausencia significa contorno. Las versiones anteriores del cliente deben actualizarse para mostrar texto y este evento de movimiento.
