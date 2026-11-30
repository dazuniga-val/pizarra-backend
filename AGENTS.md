# aulaUVEG Backend — Estándar de desarrollo colaborativo

Este repositorio contiene la API de aulaUVEG. Complementa al estándar general del frontend
(`AGENTS.md` de http://172.30.1.149/practicas/pizarra_frontend.git): las reglas de módulos, roles,
seguridad, documentación y Git de ese documento aplican también aquí.

## 1. Contexto
- Repositorio: http://172.30.1.149/practicas/pizarra_backend_innovacion.git (remoto `origin`, rama `master`).
- Frontend: http://172.30.1.149/practicas/pizarra_frontend.git (Next.js 16). Lo consume con `API_BASE_URL`.
- No hay equipo de backend: **cada desarrollador implementa su módulo fullstack** (frontend en `features/<module>/` del repo del frontend y backend en `src/modules/<module>/` de este repo).
- Interfaz, documentación y mensajes de error en español; identificadores de código en inglés.
- Login aún no crea sesiones reales; en desarrollo se usa `AUTH_DEV_USER`.

## 2. Stack
| Tecnología | Versión | Uso |
|---|---|---|
| Node.js | ≥ 22 | Runtime (ESM, TypeScript `NodeNext`). |
| Fastify + @fastify/cookie | 5.12.8 / 11.1.5 | API REST bajo `/api/<recurso>`. |
| Prisma ORM + @prisma/adapter-mariadb | 7.10.1 | Esquema, migraciones versionadas y consultas a MySQL. |
| MySQL | 8.0 | Base de datos durable (`docker-compose.yml`, puerto 3307). |
| Redis + ioredis | 7 / 6.1.0 | Sesiones, caché y, en el futuro, pub/sub de tiempo real (puerto 6380). |
| Zod | 4.6.7 | Validación de entradas y variables de entorno. |
| TypeScript / tsx | 5.9.3 / 4.23.15 | Tipos y ejecución en desarrollo. |

Gestor de paquetes: **npm**. Comandos: `npm run dev`, `npm run typecheck`, `npm run build`, `npm run db:migrate -- --name <nombre>`, `npm run db:deploy`, `npm run db:seed`, `npm run db:reset`. Docker: `docker compose up -d --build` (API + MySQL + Redis) o `docker compose up -d mysql redis` con la API en el host (`npm run dev`). Guías: [README.md](README.md) y [DOCKER.md](DOCKER.md).

## 3. Responsabilidades
Los módulos y responsables son los de la tabla del estándar del frontend. Rutas de API acordadas:

| Módulo | Responsable | Prefijo de API | Estado |
|---|---|---|---|
| Dashboard Admin | Migue | `/api/admin/dashboard` | Implementado |
| Salud del servicio | Migue | `/api/health` | Implementado |
| Login | Leo | `/api/auth` | Pendiente |
| Demás módulos | Según el estándar | Por acordar | Pendiente |

## 4. Estructura
```text
prisma/
  schema.prisma         Esquema base compartido (cada dominio marcado con un comentario)
  migrations/           Migraciones SQL versionadas
  seed.ts               Datos ficticios de desarrollo
src/
  server.ts             Arranque y cierre ordenado
  app.ts                Fastify, manejo de errores y registro de módulos
  config/env.ts         Variables de entorno validadas con Zod
  lib/                  Clientes únicos: prisma.ts, redis.ts, http-errors.ts
  auth/session.ts       Lectura de sesión y `requireUser(...roles)`
  modules/<module>/     <module>.routes.ts, .service.ts, .queries.ts, .types.ts…
docker/                 mysql/init.sql (permisos de desarrollo) y api/entrypoint.sh (migraciones al arrancar)
Dockerfile              Imagen de la API
docker-compose.yml      MySQL 8, Redis 7 y la API
DOCKER.md               Guía de Docker, migraciones y conexión con el frontend
```

Capas por módulo: **routes** (HTTP, permisos, respuesta) → **service** (reglas de negocio, caché) → **queries** (Prisma/SQL). Validación de entradas con Zod antes del service. Sin dependencias circulares entre módulos: si necesitas datos de otro dominio, léelos de sus tablas y acuerda cambios con su responsable.

## 5. Contrato HTTP
- Éxito: `{ "data": … }` con campos en camelCase. Fechas en ISO 8601 UTC.
- Error: `{ "message", "code", "errors"? }` — 401 sin sesión, 403 sin permiso, 404, 422 validación (`errors` por campo), 500 (sin detalles internos).
- Cada ruta se protege con `preHandler: requireUser(...roles)`; el backend decide el alcance de los datos (nunca confiar en un rol o id enviados por el cliente).
- Los tipos de respuesta de cada módulo se duplican en el frontend (`features/<module>/types/`); cualquier cambio de contrato se hace en ambos repositorios.

## 6. Base de datos
- En MySQL, tablas, columnas y valores de enums **en español** y snake_case (`grupos.profesor_id`, `estado = 'activo'`); en el código, modelos y campos de Prisma en inglés, traducidos con `@@map` / `@map`. En SQL manual (`$queryRaw`) usa los nombres en español y siempre `Prisma.sql` con parámetros.
- Cada responsable modifica solo los modelos de su dominio y crea una **migración nueva** (`npm run db:migrate -- --name <descripcion>`). Nunca edites ni borres una migración ya subida a `master`.
- Fechas en UTC; agrupaciones por día/hora local con `TZ_OFFSET`.
- El seed solo contiene datos ficticios y nunca se ejecuta en producción.

## 7. Autenticación y seguridad
- Sesión en Redis `session:<id>` → `{ userId }` con cookie httpOnly `aula_session`. Login crea y cierra sesiones; los demás módulos solo las leen con `requireUser`.
- `AUTH_DEV_USER` solo funciona fuera de producción.
- No subas `.env`; documenta variables en `.env.example` sin valores reales. No registres cookies, contraseñas ni datos personales en logs.
- Valida toda entrada (`query`, `params`, `body`) con Zod.

## 8. Tiempo real
Aún no existe. El primer módulo que lo requiera propone una pieza compartida en este repo (WebSockets sobre Fastify, Redis pub/sub con `redis.duplicate()`) y la acuerda con los responsables del aula antes de implementarla.

## 9. Git y archivos compartidos
- Se trabaja directo sobre `master`. Antes de empezar y antes de cada push: `git pull --rebase origin master`.
- Commits pequeños con solo los archivos de tu módulo, agregados por nombre (no `git add .`). Conventional Commits en español.
- Sube solo código que pase `npm run typecheck` y `npm run build`, y cuyas migraciones se apliquen sobre una base limpia (`npm run db:reset`).
- No hagas commit ni push sin autorización. No ejecutes `git reset --hard`, `git clean -fd` ni `git push --force`.
- Archivos compartidos (explica necesidad e impacto y pide autorización antes de modificarlos): `package.json`, `package-lock.json`, `tsconfig.json`, `prisma.config.ts`, `prisma/schema.prisma` fuera de tu dominio, `prisma/migrations/` ya aplicadas, `src/app.ts`, `src/config/`, `src/lib/`, `src/auth/`, `docker-compose.yml`, `Dockerfile`, `.dockerignore`, `docker/`, `.env.example`, `.gitattributes`, `README.md`, `DOCKER.md`, `AGENTS.md` y `CLAUDE.md`.

## 10. Documentación y cierre
La documentación obligatoria de cada módulo (`ARCHITECTURE.md`, `TECHNOLOGIES.md`, `MODULE.md`) vive en `features/<module>/docs/` del repositorio del frontend e incluye su parte de backend (endpoints, tablas, migraciones, variables). Al terminar, informa los resultados reales de `npm run typecheck`, `npm run build` y de las pruebas manuales de cada endpoint (códigos 200/401/403/422).
