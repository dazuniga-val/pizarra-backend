# aulaUVEG — Backend

API REST en Node.js para aulaUVEG, en su propio repositorio (`pizarra_backend_innovacion`), separado del frontend (`pizarra_frontend`). Cada desarrollador agrega aquí el backend de su módulo (trabajo fullstack).

> Guía detallada de Docker, migraciones y conexión con el frontend: [DOCKER.md](DOCKER.md).

| Pieza | Tecnología | Versión |
|---|---|---|
| Runtime | Node.js | ≥ 22 (probado con 22.17) |
| HTTP | Fastify | 5.12.8 |
| Base de datos | MySQL 8.0 con Prisma ORM 7 (adaptador `@prisma/adapter-mariadb`) | 7.10.1 |
| Caché y sesiones | Redis 7 con ioredis | 6.1.0 |
| Validación | Zod | 4.6.7 |
| Lenguaje | TypeScript (ESM, `NodeNext`) | 5.9.3 |

## Puesta en marcha

**Opción A — todo en Docker (API + MySQL + Redis):**

```bash
docker compose up -d --build        # aplica las migraciones al arrancar la API
docker compose exec api npx tsx prisma/seed.ts   # datos ficticios (opcional)
# API en http://localhost:4000
```

**Opción B — API en tu equipo, MySQL y Redis en Docker:**

```bash
docker compose up -d mysql redis livekit   # MySQL 3307, Redis 6380, LiveKit 7880 (+7881 tcp, 7882 udp)
copy .env.example .env              # PowerShell: Copy-Item .env.example .env
npm install                         # también ejecuta `prisma generate`
npm run db:deploy                   # aplica las migraciones
npm run db:seed                     # datos ficticios de demostración (opcional)
npm run dev                         # http://localhost:4000
```

Para que el frontend use la API, crea `.env.local` en la raíz del **repositorio del frontend** con:

```env
NEXT_PUBLIC_API_URL=http://localhost:4000   # navegador: REST y WebSocket del aula
API_BASE_URL=http://localhost:4000          # Server Components (dashboards)
```

Después reinicia su `npm run dev` (http://localhost:3000). Sin esas variables, los módulos usan sus mocks. `CORS_ORIGIN` en el `.env` del backend debe incluir `http://localhost:3000`.

## Documentación del proyecto

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): componentes, tiempo real, persistencia, lápiz, permisos, seguridad, riesgos y decisiones pendientes.
- [docs/TECNOLOGIAS.md](docs/TECNOLOGIAS.md): justificación de tecnologías (backend, web, móvil, tiempo real, video).
- [docs/FUNCIONALIDADES-ADICIONALES.md](docs/FUNCIONALIDADES-ADICIONALES.md): funcionalidades adicionales identificadas.
- [docs/API-MOVIL.md](docs/API-MOVIL.md): contrato para la app móvil (Bearer, REST, WebSocket).
- [docs/REGISTRO-IA.md](docs/REGISTRO-IA.md): registro de uso de IA.
- Prueba de concurrencia del lápiz: `npx tsx --env-file=.env scripts/pencil-concurrency.ts`.

Usuarios del seed (contraseña `Demo1234!`): `admin.demo`, `profesor.demo`, `alumno.demo`.

## Scripts

| Script | Qué hace |
|---|---|
| `npm run dev` | Servidor con recarga automática (`tsx watch`) |
| `npm run build` / `npm start` | Compila a `dist/` y ejecuta |
| `npm run typecheck` | Verifica tipos |
| `npm run db:migrate -- --name <nombre>` | Crea y aplica una migración nueva a partir de `schema.prisma` |
| `npm run db:deploy` | Aplica migraciones pendientes (sin crear nuevas) |
| `npm run db:seed` | Borra y recarga los datos de demostración (nunca en producción) |
| `npm run db:reset` | Borra la base, reaplica migraciones y corre el seed |

## Estructura

```text
backend/
  Dockerfile                Imagen de desarrollo de la API
  docker-compose.yml        MySQL 8, Redis 7 y API
  docker/api/entrypoint.sh  Migraciones (+ seed opcional) al arrancar el contenedor
  prisma/
    schema.prisma           Esquema base compartido (ver comentarios por dominio)
    migrations/             Migraciones SQL versionadas (no editar las ya aplicadas)
    seed.ts                 Datos ficticios
  prisma.config.ts          Conexión y rutas de Prisma 7
  docker/mysql/init.sql     Permisos de desarrollo (shadow database)
  src/
    server.ts               Arranque, cierre ordenado y monitor de salud
    app.ts                  Fastify, manejo de errores y registro de módulos
    config/env.ts           Variables de entorno validadas con Zod
    lib/                    prisma.ts, redis.ts, http-errors.ts (únicos por proceso)
    auth/session.ts         Lectura de la sesión desde Redis + `requireUser(...roles)`
    realtime/               COMPARTIDO: WebSocket del aula (salas, manejadores por tipo, Redis pub/sub)
    modules/
      health/               GET /api/health y registro periódico de salud
      admin-dashboard/      GET /api/admin/dashboard (Migue)
      auth/                 POST /api/auth/login · register (alumnos) · logout · GET me (Leo)
      classroom-call/       /api/classrooms/:id/session · join · leave · ws (Leo)
      whiteboard/           Eventos del pizarrón · /api/classrooms/:id/whiteboard · save (Leo)
    generated/prisma/       Cliente generado (ignorado por Git)
```

## Convenciones para agregar un módulo

1. Crea `src/modules/<module>/` con `<module>.routes.ts` y la lógica separada (`.service.ts`, `.queries.ts`…).
2. Regístralo en `src/app.ts` con el prefijo `/api/<recurso>` (archivo compartido: coordina el cambio).
3. Protege cada ruta con `preHandler: requireUser(...roles)`; el backend decide el alcance de los datos.
4. Valida entradas con Zod y responde errores con `HttpError` (`{ message, code, errors? }`).
5. Nombres: en MySQL todo va **en español** y snake_case (tablas, columnas y valores de enums: `grupos.profesor_id`, `estado = 'activo'`); en el código, los modelos y campos de Prisma van en inglés y se traducen con `@@map` / `@map`:
   ```prisma
   model Group {
     teacherId String      @map("profesor_id")
     status    GroupStatus @default(active) @map("estado")
     @@map("grupos")
   }
   enum GroupStatus {
     active   @map("activo")
     archived @map("archivado")
   }
   ```
   Con el cliente escribes `prisma.group.findMany({ where: { status: "active" } })`; en `$queryRaw` usas los nombres reales: `SELECT … FROM grupos WHERE estado = 'activo'`.
6. Cambios de base de datos: edita `schema.prisma` **en tu dominio** y genera una migración nueva con
   `npm run db:migrate -- --name <descripcion>`. Nunca edites una migración ya subida a `master`.
7. Usa los clientes compartidos de `src/lib/`; no crees conexiones propias. Para pub/sub de Redis usa `redis.duplicate()`.

## Autenticación (contrato con Login)

- Cookie httpOnly `SESSION_COOKIE_NAME` (por defecto `aula_session`) con un id opaco.
- Redis `session:<id>` → `{"userId":"<uuid>"}` con TTL igual a la duración de la sesión.
- `src/auth/session.ts` solo **lee** sesiones. Las crea y cierra el módulo Login (`src/modules/auth`: `POST /api/auth/login`, `/logout`, `GET /me`).
- El navegador llama a la API directamente (CORS con credenciales para `CORS_ORIGIN`).

## Tiempo real del aula (pieza compartida)

- Un WebSocket por aula y pestaña: `GET /api/classrooms/:classroomId/ws` (sesión, autorización del aula y origen permitido).
- Mensajes `{ type: "dominio.acción", data }`. El servidor responde con `{ type, data, senderId, senderRole, sentAt }`; el emisor lo pone el servidor.
- Para que otro módulo del aula (lápiz, moderación, pantalla) use la sala, debe:
  - registrar su manejador con `classroomHub.on("<tipo>", handler)`;
  - usar `classroomHub.onJoin` y `onLeave` para el estado inicial;
  - difundir con `classroomHub.broadcast(sessionId, mensaje)`.
- Coordinación entre instancias: Redis pub/sub (`realtime:classroom:<sesión>`).
- Solo en desarrollo, `AUTH_DEV_USER` permite usar la API sin cookie actuando como ese usuario. Se ignora con `NODE_ENV=production`.

## Variables de entorno

Ver [.env.example](.env.example). Ninguna lleva valores reales de producción en el repositorio.
