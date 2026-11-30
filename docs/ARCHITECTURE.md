# Arquitectura del sistema · aulaUVEG

Proyecto final "Aula con pizarrón colaborativo" (Laravel Avanzado · UVEG). Este documento describe el sistema completo: web, móvil y backend. El detalle de cada módulo de la web está en `features/<module>/docs/` del repositorio del frontend. El contrato para la app móvil está en [API-MOVIL.md](API-MOVIL.md).

> Estado al 30-nov-2026. Las afirmaciones se basan en el código de `src/` y `prisma/`. Lo que aún no está decidido o implementado aparece en la sección **Decisiones pendientes**.

## 1. Componentes

```mermaid
flowchart LR
  subgraph Clientes
    WEB["Web · Next.js 16 / React 19<br/>Canvas 2D"]
    MOB["App móvil<br/>(tecnología pendiente)"]
  end
  subgraph API["Backend · Node 22 + Fastify 5 (N instancias)"]
    REST["REST /api/*<br/>Zod + requireUser(roles)"]
    HUB["classroomHub<br/>WebSocket /api/classrooms/:id/ws"]
    MODS["Módulos: auth, dashboards, groups, classes,<br/>classroom-call, whiteboard, pencil-control,<br/>moderation, screen-share, profile"]
  end
  REDIS[("Redis 7<br/>sesiones · pizarrón vivo · lápiz (Lua)<br/>presencia · moderación · pub/sub")]
  MYSQL[("MySQL 8 · Prisma 7<br/>usuarios, grupos, clases, sesiones,<br/>eventos, tableros guardados")]
  SFU["LiveKit SFU (Docker)<br/>audio y video de hasta 61"]

  WEB -- "HTTPS + cookie httpOnly" --> REST
  MOB -- "HTTPS + Bearer" --> REST
  WEB -- "WSS (cookie + Origin)" --> HUB
  MOB -- "WSS (Bearer)" --> HUB
  REST --> MODS
  HUB --> MODS
  MODS --> REDIS
  MODS --> MYSQL
  HUB <-- "pub/sub realtime:classroom:<sesión>" --> REDIS
  WEB -- "WebRTC (token de /media/token)" --> SFU
  MOB -- "WebRTC (livekit_client / @livekit/react-native)" --> SFU
  MODS -- "RoomService (expulsión)" --> SFU
```

- **Web** (`pizarra_frontend`): Next.js 16 con App Router, React 19, Tailwind 4. Cada módulo vive en `features/<module>/` con la estructura `components / hooks / services / types / utils / docs`. El pizarrón se dibuja con Canvas 2D de forma imperativa, fuera del ciclo de render de React.
- **Móvil**: la desarrolla un compañero y su tecnología **aún no está decidida**. Usa el mismo backend por REST + WebSocket con token Bearer (ver [API-MOVIL.md](API-MOVIL.md)).
- **Backend** (`pizarra_backend_innovacion`): API REST y WebSocket en una sola aplicación Fastify, sin estado propio entre peticiones. Puede correr en varias instancias porque las salas se coordinan por Redis.
- **Redis**: guarda el estado efímero y de alta frecuencia y es el bus entre instancias.
- **MySQL**: guarda los datos durables, con migraciones versionadas de Prisma.

## 2. Módulos del backend

| Módulo | Prefijo / canal | Responsabilidad | Estado |
|---|---|---|---|
| health | `GET /api/health` | Estado de MySQL y Redis, con monitor periódico | Implementado |
| auth | `/api/auth` (`login`, `logout`, `me`) | Sesión en Redis. Cookie para la web y token Bearer para la app (`X-Client: mobile`). Bloqueo por intentos fallidos | Implementado |
| admin-dashboard | `/api/admin/dashboard` | Indicadores: globales para admin, solo de sus grupos para el profesor | Implementado |
| student-dashboard | `/api/student/dashboard` | Clases de hoy y próximas, y grupos del alumno | Implementado |
| groups | `/api/groups` | CRUD de grupos, miembros, categorías, código de inscripción, `POST /join` y `/mine` | Implementado |
| classes | `/api/classes` | Programación de clases (`clases_programadas`) y modo de acceso | Implementado |
| classroom-call | `/api/classrooms/:id/session · join · leave · ws` | Sesión en vivo, aforo (60 alumnos + profesor), presencia y conexión WebSocket | Implementado (audio/video por el módulo media) |
| whiteboard | eventos `whiteboard.*`, `GET /:id/whiteboard`, `POST /:id/whiteboard/save` | Trazos en tiempo real, borrar/rehacer, guardar en MySQL | Implementado |
| pencil-control | eventos `pencil.*`, `/:id/pencil/*` | Un solo poseedor del lápiz, cola de solicitudes, otorgar y revocar | Implementado |
| moderation | eventos `moderation.*`, `GET /:id/moderation` | Expulsar, bloquear micrófono (individual o a todos), permiso de pizarrón. Además transmite fotogramas de pantalla (`screenshare.*`) | Implementado |
| screen-share | `/:id/screen-share` (`start`, `stop`, `token`) | Estado de "pantalla compartida"; `token` delega en media | Implementado |
| media | `/api/classrooms/:id/media/token` | Token JWT de LiveKit (sala = sesión, identidad = usuario; pantalla solo el profesor). Al expulsar, retira al usuario de la sala | Implementado |
| profile | `/api/profile/me`, avatar | Datos propios, preferencias y avatar (máx. 2 MB) | Implementado |
| users (admin) | — | Alta, baja y edición de usuarios | **No existe en el backend** |
| catálogo de aulas / reportes | — | CRUD de `salones` y reportes exportables | **No existe en el backend** |

Cada módulo sigue las capas `routes` (HTTP, permisos) → `service` (reglas) → `queries`/`store` (Prisma o Redis). Las entradas se validan con Zod y los errores tienen la forma `{ message, code, errors? }`.

Vocabulario acordado por el equipo: **aula = salón** (registro físico o lógico de `salones`) y **clase = la videollamada** (una `clase_programada` con sus `sesiones_clase`).

## 3. Tiempo real

- **Un WebSocket por pestaña y aula**: `GET /api/classrooms/:classroomId/ws`. Antes del *upgrade* se valida la sesión, que el usuario pueda entrar a esa aula y el `Origin`.
- **Mensajes** con la forma `{ type: "dominio.acción", data }`. El servidor reenvía `{ type, data, senderId, senderRole, sentAt }` y el emisor siempre lo pone el servidor, nunca el cliente. Hay `ping`/`pong` para mantener viva la conexión.
- **classroomHub** (`src/realtime/classroom-hub.ts`) es la pieza compartida. Los módulos se registran con `classroomHub.on(tipo, handler)` y usan los ganchos `onJoin`/`onLeave` para mandar el estado inicial y limpiar. Para difundir usan `broadcast(sessionId, msg)`.
- **Varias instancias**: cada difusión se publica en Redis (`realtime:classroom:<sesión>`) con el id de la instancia. Todas las instancias se suscriben con `psubscribe` a través de `redis.duplicate()` y entregan el mensaje a sus clientes locales. Si Redis no responde, el mensaje solo llega a los clientes de la instancia local (modo degradado que queda registrado en el log).
- `maxPayload` del WebSocket: 256 KB.

## 4. Estado de alta frecuencia y datos durables

| Dato | Dónde | Por qué |
|---|---|---|
| Sesiones de login `session:<id>` | Redis con TTL de 8 h o 30 días | Lectura en cada petición y expiración automática |
| Trazos en curso | Memoria de la instancia del emisor | Se reciben cada ~150 ms y son transitorios |
| Trazos terminados `whiteboard:<sesión>:{strokes,order,seq}` | Redis (HASH + ZSET + contador), TTL 24 h | Compartidos entre instancias y escritos con mucha frecuencia |
| Lápiz `pencil:<sesión>` y cola `pencilq:<sesión>` | Redis + Lua | Exclusión atómica entre instancias |
| Presencia y moderación | Redis con TTL de 12 h | Estado de la clase en vivo |
| Usuarios, grupos, miembros, salones, clases, sesiones, participantes, eventos | MySQL | Datos de negocio y auditoría |
| Tableros guardados `tableros_guardados.contenido` | MySQL (JSON) | Conservación permanente del pizarrón |

## 5. Persistencia del pizarrón

1. Al entrar, el cliente recibe `whiteboard.state` con los trazos terminados que hay en Redis.
2. Cada trazo se envía como `stroke.started` → `stroke.appended` (lotes de puntos cada ~150 ms) → `stroke.ended`. Al terminar se guarda en Redis y su orden queda fijado por el contador.
3. Borrar, deshacer y rehacer (`stroke.removed/restored`, `cleared`) modifican el estado de Redis y se difunden a la sala.
4. `POST /api/classrooms/:id/whiteboard/save` (solo profesor o admin) guarda una instantánea en MySQL. `GET /:id/whiteboard` devuelve el estado.
5. Riesgo: si Redis se reinicia durante una clase, se pierde lo que no se guardó. Redis corre con `appendonly yes` y el profesor puede guardar cuando quiera. El autoguardado de versiones está implementado; la recuperación del estado vivo tras pérdida de Redis requiere validación.

## 6. Algoritmo del lápiz

- Clave `pencil:<sesión>`:
  - **Sin clave**: el lápiz lo tiene el profesor de la sesión (valor por defecto, y también cuando caduca el TTL).
  - `{holderId, expiresAt}`: lo tiene ese usuario, con TTL `PX 60 s`. El cliente lo renueva con `pencil.renew`.
  - `{holderId:null}`: el lápiz está libre y cualquiera de la sala puede tomarlo (TTL de 12 h).
- **Tomar, renovar, soltar y otorgar** se hacen con scripts Lua (`redis.eval`), así que leer el poseedor y escribirlo es una sola operación atómica. Si dos alumnos intentan tomarlo a la vez, solo uno lo consigue aunque estén en instancias distintas.
- **Recuperación al desconectarse**: el gancho `onLeave` libera el lápiz si lo tenía el usuario que salió. Si la instancia se cae y el gancho no llega a ejecutarse, el TTL de 60 s caduca y el lápiz vuelve al profesor.
- **Cola** de solicitudes en un ZSET ordenado por hora, con un HASH de nombres. El profesor otorga, revoca o descarta solicitudes.
- **Integración con el pizarrón**: `whiteboard.pencil.ts` rechaza cualquier operación de dibujo de quien no tenga el lápiz o el permiso de moderación.
- Prueba de concurrencia: `scripts/pencil-concurrency.ts` lanza tomas simultáneas contra Redis y comprueba que haya un solo ganador.

## 7. Permisos por rol

| Acción | admin | profesor | alumno |
|---|---|---|---|
| Dashboard admin | Global | Solo sus grupos | 403 |
| Dashboard alumno | 403 | 403 | Sí |
| Crear, editar o archivar grupos y gestionar miembros | Sí | Sus grupos | No |
| Unirse a un grupo con código (`/groups/join`) | No | No | Sí |
| Programar clases | Sí | Sí | No |
| Entrar a una clase (`join`, `ws`) | Sí | La suya | Si es miembro o el modo de acceso lo permite, hasta 60 alumnos |
| Dibujar en el pizarrón | Con lápiz | Por defecto | Solo con el lápiz o con permiso de moderación |
| Guardar el pizarrón | Sí | Sí | No |
| Otorgar o revocar el lápiz | Sí | Sí | Solo pedirlo, tomarlo si está libre o soltarlo |
| Moderar (expulsar, micrófono, pizarrón) | Sí | Profesor de la sesión | No |
| Compartir pantalla | — | Profesor de la sesión | No |
| Perfil propio | Sí | Sí | Sí |

Todas las rutas usan `requireUser(...roles)`. El alcance de los datos lo decide el backend a partir de la sesión y nunca a partir de ids o roles enviados por el cliente.

## 8. Autenticación y seguridad

- **Web**: cookie httpOnly `aula_session` con un id opaco que apunta a `session:<id>` en Redis. La API usa CORS con credenciales, limitado a `CORS_ORIGIN`.
- **Móvil**: en el login se envía `X-Client: mobile` y la respuesta trae `token`. Después se manda `Authorization: Bearer <token>` en REST y en el WebSocket. Apunta a la misma sesión de Redis.
- **CSWSH** (secuestro de WebSocket entre sitios): si la conexión trae `Origin`, este debe estar en `CORS_ORIGIN`. Si no lo trae (app móvil con Bearer), solo se acepta fuera de producción o con token. Así una página ajena no puede abrir el socket aprovechando la cookie del usuario.
- **Validación de cada operación de dibujo** (`whiteboard.schemas.ts`): las coordenadas deben ser finitas y estar dentro del tablero más un margen. Herramienta, color y grosor se eligen de listas cerradas. Hay límites de puntos por trazo y por evento y de tamaño del id. El poseedor del lápiz se comprueba en el servidor.
- Login con bloqueo (423) y límite de intentos (429). Las contraseñas se guardan con hash (`auth.password.ts`).
- `AUTH_DEV_USER` solo funciona fuera de producción.
- Los errores 4xx conservan su código. Los 5xx no exponen detalles internos (se corrigió un error que convertía 4xx en 500, ver [REGISTRO-IA.md](REGISTRO-IA.md)).
- Fotogramas de pantalla: el profesor solo puede enviar uno cada `MIN_FRAME_INTERVAL_MS` y su tamaño está limitado por `maxPayload`.

## 9. Riesgos y mitigaciones

| Riesgo | Impacto | Mitigación |
|---|---|---|
| **Video de 61 cámaras**: carga de subida y CPU en los clientes | Alto | SFU LiveKit con simulcast (180p/360p), adaptiveStream (solo se reciben los mosaicos visibles y a su tamaño) y dynacast. En producción: TLS, TURN y un servidor dimensionado |
| Una malla P2P con 61 participantes es inviable | Alto | Descartada: se usa el SFU LiveKit |
| Redis es punto único de falla (sesiones, lápiz, pizarrón, pub/sub) | Alto | AOF, healthcheck, modo degradado de una sola instancia, guardado en MySQL. En producción: Redis gestionado o Sentinel |
| Superar los 150 ms de render con muchos trazos | Medio | Lotes de 150 ms, render bajo demanda con rAF, caché de trazos terminados y `RenderMetricsPanel` para medirlo |
| Mensajes enormes o maliciosos | Medio | Zod, `maxPayload` de 256 KB, límites de puntos, emisor asignado por el servidor |
| Lápiz bloqueado si su poseedor se desconecta | Medio | `onLeave` + TTL de 60 s + revocación por el profesor |
| Fotogramas de pantalla por WebSocket saturan la sala | Medio | Límite de frecuencia. Pendiente migrarla a la pista `screen_share` de LiveKit (el token del profesor ya la permite) |
| La cobertura automatizada de integración aún es parcial | Medio | Script de concurrencia del lápiz y pruebas manuales documentadas. Pendiente agregar una suite |
| Contratos de tipos duplicados entre la web y el backend | Bajo | Regla de cambiar los dos repos a la vez (AGENTS.md §5) |

## 10. Decisiones tomadas y pendientes

**Tomadas**: Node + Fastify + Prisma + MySQL + Redis; un WebSocket propio por aula con Redis pub/sub; Canvas 2D; lápiz con Lua y TTL; cookie para la web y Bearer para el móvil; fotogramas de pantalla por el canal de moderación en lugar de duplicarlos en screen-share; aula = salón y clase = videollamada; **audio/video con LiveKit autoalojado** (servicio `livekit` de docker-compose, módulo `media`).

**Pendientes**:
- Hospedaje de LiveKit en producción (wss con TLS, TURN, claves propias) y migrar la pantalla compartida a la pista `screen_share`.
- Tecnología de la app móvil (ver [TECNOLOGIAS.md](TECNOLOGIAS.md)).
- Módulos de usuarios (admin), catálogo de aulas y reportes.
- Guardado automático periódico del pizarrón.
- Suite de pruebas automatizadas y CI.
