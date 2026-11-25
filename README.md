# aulaUVEG — Backend (server/)

API REST en Node.js para aulaUVEG. Cada desarrollador agrega aquí el backend de su módulo (trabajo fullstack).

| Pieza | Tecnología | Versión |
|---|---|---|
| Runtime | Node.js | ≥ 22 (probado con 22.17) |
| HTTP | Fastify | 5.12.8 |
| Base de datos | MySQL 8.0 con Prisma ORM 7 (adaptador `@prisma/adapter-mariadb`) | 7.10.1 |
| Caché y sesiones | Redis 7 con ioredis | 6.1.0 |
| Validación | Zod | 4.6.7 |
| Lenguaje | TypeScript (ESM, `NodeNext`) | 5.9.3 |

## Puesta en marcha

```bash
# 1. Servicios (desde la raíz del repositorio): MySQL en 3307 y Redis en 6380
docker compose up -d

# 2. Backend
cd server
copy .env.example .env      # PowerShell: Copy-Item .env.example .env
npm install                 # también ejecuta `prisma generate`
npm run db:deploy           # aplica las migraciones
npm run db:seed             # datos ficticios de demostración (opcional)
npm run dev                 # http://localhost:4000
```

Para que el frontend use la API, crea `.env.local` en la raíz con `API_BASE_URL=http://localhost:4000` y reinicia `npm run dev`. Sin esa variable, el Dashboard Admin usa sus mocks.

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
server/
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
    modules/
      health/               GET /api/health y registro periódico de salud
      admin-dashboard/      GET /api/admin/dashboard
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
- `src/auth/session.ts` solo **lee** sesiones. Crear y cerrar sesiones (`POST /api/auth/login`, `/logout`) corresponde al módulo Login.
- Solo en desarrollo, `AUTH_DEV_USER` permite usar la API sin cookie actuando como ese usuario. Se ignora con `NODE_ENV=production`.

## Variables de entorno

Ver [.env.example](.env.example). Ninguna lleva valores reales de producción en el repositorio.
