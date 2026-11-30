# Guía: levantar el backend con Docker y conectarlo al frontend

Esta guía explica, paso a paso, cómo poner en marcha el backend de aulaUVEG (Node.js + Fastify + Prisma + MySQL 8 + Redis 7) desde su carpeta propia y cómo conectarlo con el frontend (Next.js).

| Repositorio | Carpeta local | Remoto |
|---|---|---|
| Backend | `D:\Users\mohernandez\develops\UVEG\curso-laravel\backend` | `http://172.30.1.149/practicas/pizarra_backend_innovacion.git` |
| Frontend | `D:\Users\mohernandez\develops\UVEG\curso-laravel\frontend` | `http://172.30.1.149/practicas/pizarra_frontend.git` |

Todos los comandos están escritos para **PowerShell** en Windows.

---

## 1. Requisitos

| Herramienta | Versión | Comprobación |
|---|---|---|
| Docker Desktop (con WSL 2) | Compose v2 | `docker version` y `docker compose version` |
| Node.js | 22 o superior | `node -v` |
| npm | 10 o superior | `npm -v` |

> Docker Desktop debe estar **abierto y con el motor en marcha** (el icono de la ballena quieto en la bandeja). Si `docker version` muestra `error during connect ... dockerDesktopLinuxEngine`, el motor todavía no arranca: abre Docker Desktop, acepta cualquier aviso pendiente (licencia o WSL) y espera a que diga *Engine running*.

---

## 2. Qué contiene la configuración de Docker

| Archivo | Para qué sirve |
|---|---|
| `docker-compose.yml` | Define 3 servicios: `mysql` (MySQL 8.0), `redis` (Redis 7) y `api` (la API de Node). |
| `Dockerfile` | Construye la imagen de la API: instala dependencias, genera el cliente de Prisma y compila TypeScript. |
| `docker/api/entrypoint.sh` | Al arrancar el contenedor `api`: aplica las migraciones pendientes, carga el seed si `RUN_SEED=true` e inicia el servidor. |
| `docker/mysql/init.sql` | Se ejecuta una sola vez al crear MySQL: da permisos al usuario `aula` (necesarios para `prisma migrate dev`). |
| `.dockerignore` | Evita copiar `node_modules`, `dist`, `.env` y el cliente generado a la imagen. |

**Puertos en tu equipo (host):**

| Servicio | Puerto host | Puerto dentro de Docker | Credenciales (solo desarrollo) |
|---|---|---|---|
| API | `4000` | `4000` | — |
| MySQL | `3307` | `3306` | Base `aulauveg` · usuario `aula` / `aula_dev_password` · root `aula_dev_root` |
| Redis | `6380` | `6379` | Sin contraseña |

Se usan 3307 y 6380 para no chocar con un MySQL o Redis que ya tengas instalado (3306 y 6379).

---

## 3. Migraciones de la base de datos

La base de datos se crea **solo con las migraciones de Prisma**; no hay que importar ningún `.sql` a mano. Estos son todos los archivos involucrados:

| # | Archivo | Qué hace |
|---|---|---|
| 1 | `prisma/migrations/20261125000000_init_core_schema/migration.sql` | Crea el esquema base: 11 tablas (usuarios, categorías de grupo, grupos, miembros de grupo, aulas, clases, sesiones de clase, participantes de sesión, eventos de sesión, tableros guardados y verificaciones de salud), con índices y llaves foráneas. |
| 2 | `prisma/migrations/20261125211500_rename_schema_to_spanish/migration.sql` | Renombra tablas, columnas, índices, llaves foráneas y valores de enums al **español** (por ejemplo `study_groups` → `grupos`), sin perder datos. |
| — | `prisma/migrations/migration_lock.toml` | Indica a Prisma que el proveedor es `mysql`. No se edita. |
| — | `prisma/schema.prisma` | Esquema fuente (modelos en inglés mapeados a tablas en español). Las migraciones nuevas se generan a partir de él. |
| — | `prisma/seed.ts` | **No es una migración**: carga datos ficticios de demostración (borra y recrea su contenido). |
| — | `docker/mysql/init.sql` | **No es una migración**: solo concede permisos al crear el contenedor de MySQL. |

Prisma aplica las migraciones **en orden por nombre (fecha)** y registra cuáles ya aplicó en la tabla `_prisma_migrations`. `prisma migrate deploy` nunca vuelve a aplicar una migración registrada.

> Regla del equipo: **nunca edites una migración que ya esté en `master`**. Para cambiar la base, modifica `schema.prisma` (solo los modelos de tu dominio) y genera una migración nueva (sección 7).

---

## 4. Opción A (recomendada): todo en Docker

La API, MySQL y Redis corren en contenedores. No necesitas `npm install` en tu equipo para usar el backend.

### Paso 1. Ir a la carpeta del backend
```powershell
cd D:\Users\mohernandez\develops\UVEG\curso-laravel\backend
```

### Paso 2. Construir y levantar los tres servicios
```powershell
docker compose up -d --build
```
- La primera vez descarga las imágenes `mysql:8.0`, `redis:7-alpine` y `node:22-bookworm-slim`, y construye `aulauveg-api:dev` (puede tardar varios minutos).
- La API espera a que MySQL y Redis estén *healthy*. Al arrancar ejecuta `prisma migrate deploy`, que **aplica las dos migraciones** de la sección 3.

### Paso 3. Verificar que todo está arriba
```powershell
docker compose ps
```
Los tres servicios deben aparecer `running (healthy)`. Para ver el registro de la API, incluidas las migraciones:
```powershell
docker compose logs -f api
```
Deberías ver `Aplicando migraciones pendientes...`, `All migrations have been successfully applied` (o `No pending migrations to apply`) y `Server listening at http://0.0.0.0:4000`. Sal con `Ctrl + C` (el contenedor sigue corriendo).

### Paso 4. Cargar los datos de demostración (recomendado la primera vez)
```powershell
docker compose exec api npx tsx prisma/seed.ts
```
Crea usuarios, grupos, clases y sesiones ficticias. Usuarios del seed (contraseña `Demo1234!`): `admin.demo`, `profesor.demo` y `alumno.demo`.
> Alternativa: `$env:RUN_SEED="true"; docker compose up -d` carga el seed **en cada arranque** de la API (borra y recrea los datos de demostración). Para desactivarlo, cierra la terminal o ejecuta `Remove-Item Env:RUN_SEED` y vuelve a hacer `docker compose up -d`.

### Paso 5. Probar la API
```powershell
Invoke-RestMethod http://localhost:4000/api/health
```
Respuesta esperada: `ok: True`, `database: True` y `redis: True`.
```powershell
Invoke-RestMethod "http://localhost:4000/api/admin/dashboard?from=2026-11-01&to=2026-11-30" | ConvertTo-Json -Depth 3
```
Debe responder `{ "data": { ... } }`. Sin cookie de sesión, la API actúa como `admin.demo` gracias a `AUTH_DEV_USER` (solo en desarrollo).

### Paso 6. Comprobar las tablas creadas (opcional)
```powershell
docker compose exec mysql mysql -uaula -paula_dev_password aulauveg -e "SHOW TABLES; SELECT migration_name, finished_at FROM _prisma_migrations;"
```
Debes ver las 11 tablas en español (`usuarios`, `grupos`, `aulas`, `clases`, `sesiones_clase`…) y las dos migraciones con fecha en `finished_at`.

---

## 5. Opción B: API en tu equipo, MySQL y Redis en Docker

Útil mientras desarrollas el backend (recarga automática con `tsx watch`).

```powershell
cd D:\Users\mohernandez\develops\UVEG\curso-laravel\backend
```
```powershell
docker compose up -d mysql redis
```
```powershell
Copy-Item .env.example .env
```
```powershell
npm install
```
```powershell
npm run db:deploy
```
```powershell
npm run db:seed
```
```powershell
npm run dev
```
- `npm install` también ejecuta `prisma generate` (crea el cliente en `src/generated/prisma`).
- `.env` apunta a `localhost:3307` (MySQL) y `localhost:6380` (Redis). No lo subas a Git.
- **No levantes a la vez el contenedor `api` y `npm run dev`**: ambos usan el puerto 4000. Si el contenedor está corriendo, detenlo con `docker compose stop api`.

---

## 6. Conectar el frontend con el backend

El frontend llama a la API **desde el servidor de Next.js** (no desde el navegador), usando la variable `API_BASE_URL`. Por eso no hace falta configurar CORS.

### Paso 1. Variable de entorno del frontend
En la raíz del frontend debe existir `.env.local` con:
```dotenv
API_BASE_URL=http://localhost:4000
```
- Ya está creado en `D:\Users\mohernandez\develops\UVEG\curso-laravel\frontend\.env.local`. Si no existe, créalo:
```powershell
Set-Content -Path D:\Users\mohernandez\develops\UVEG\curso-laravel\frontend\.env.local -Value "API_BASE_URL=http://localhost:4000"
```
- **No** uses el prefijo `NEXT_PUBLIC_`: la URL solo la usa el servidor de Next.
- `.env.local` está ignorado por Git; cada integrante debe crear el suyo.
- Si el backend corre en otro equipo de la red, usa su IP: `API_BASE_URL=http://<IP-del-equipo>:4000` (y abre el puerto 4000 en su firewall).

### Paso 2. Arrancar el frontend (con el backend ya levantado)
```powershell
cd D:\Users\mohernandez\develops\UVEG\curso-laravel\frontend
```
```powershell
npm run dev
```
Next.js solo lee `.env.local` al arrancar: **si cambias la variable, reinicia `npm run dev`**.

### Paso 3. Verificar la conexión
1. Abre `http://localhost:3000/dashboard-admin`.
2. Con la API activa, los datos salen de MySQL (los del seed). Si apagas la API (`docker compose stop api`) y recargas, el módulo muestra el error de conexión *"No fue posible conectar con el servidor."*. Esto confirma que está usando el backend.
3. Si quitas `API_BASE_URL` de `.env.local` y reinicias el frontend, el Dashboard Admin vuelve a sus datos de demostración (mocks).

### Endpoints disponibles hoy

| Método | Ruta | Autenticación | Uso en el frontend |
|---|---|---|---|
| GET | `/api/health` | Pública | — (diagnóstico) |
| GET | `/api/admin/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD` | Sesión (cookie `aula_session`) o `AUTH_DEV_USER` en desarrollo; roles admin y profesor | `features/admin-dashboard/services/admin-dashboard-service.ts` |

El frontend reenvía la cookie del usuario en cada petición. Mientras Login no cree sesiones reales en Redis, la API usa `AUTH_DEV_USER` (por defecto `admin.demo`). Para exigir sesión: `$env:AUTH_DEV_USER=""; docker compose up -d`.

### Cómo funciona la conexión

```mermaid
flowchart LR
  B[Navegador<br/>localhost:3000] --> N[Servidor Next.js<br/>features/*/services]
  N -- "fetch API_BASE_URL + cookie" --> A[API Fastify<br/>localhost:4000]
  A --> M[(MySQL 8<br/>localhost:3307)]
  A --> R[(Redis 7<br/>localhost:6380)]
```

---

## 7. Comandos de uso diario

| Acción | Comando (en la carpeta `backend`) |
|---|---|
| Levantar todo | `docker compose up -d` |
| Reconstruir la API tras cambiar código o dependencias | `docker compose up -d --build api` |
| Ver registros | `docker compose logs -f api` |
| Detener (conserva los datos) | `docker compose down` |
| **Borrar todo**, incluida la base (vuelve a migrar al levantar) | `docker compose down -v` |
| Aplicar migraciones nuevas en Docker | `docker compose restart api` (el arranque ejecuta `migrate deploy`) o `docker compose exec api npx prisma migrate deploy` |
| Recargar datos de demostración | `docker compose exec api npx tsx prisma/seed.ts` |
| Crear una migración nueva (en tu equipo, opción B) | `npm run db:migrate -- --name <descripcion>` |
| Borrar la base, reaplicar migraciones y el seed (opción B) | `npm run db:reset` |
| Consola de MySQL | `docker compose exec mysql mysql -uaula -paula_dev_password aulauveg` |
| Consola de Redis | `docker compose exec redis redis-cli` |

**Flujo para cambiar la base de datos:** edita `prisma/schema.prisma` → `npm run db:migrate -- --name <descripcion>` (con la opción B; crea `prisma/migrations/<fecha>_<descripcion>/migration.sql` y la aplica) → sube esa carpeta a Git → tus compañeros la aplican con `docker compose restart api` o `npm run db:deploy`.

---

## 8. Solución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| `error during connect ... dockerDesktopLinuxEngine` | El motor de Docker no está corriendo | Abre Docker Desktop y espera *Engine running* |
| `port is already allocated` (3307, 6380 o 4000) | Otro proceso usa el puerto | `Get-NetTCPConnection -LocalPort 4000` para identificarlo; detén ese proceso o cambia el puerto host en `docker-compose.yml` (y en `.env` / `API_BASE_URL`) |
| La API reinicia en bucle | Falló una migración o la conexión | `docker compose logs api` |
| `P1001: Can't reach database server` (opción B) | MySQL no ha terminado de iniciar | Espera a que `docker compose ps` muestre `healthy` |
| `/api/admin/dashboard` responde 401 | Sin cookie y `AUTH_DEV_USER` vacío o sin seed | Carga el seed (paso 4) y deja `AUTH_DEV_USER=admin.demo` |
| El frontend sigue mostrando mocks | Falta `API_BASE_URL` o no reiniciaste Next | Revisa `.env.local` y reinicia `npm run dev` |
| `entrypoint.sh: not found` al construir | El script tiene finales de línea CRLF | El `Dockerfile` los convierte con `sed`; `.gitattributes` fuerza LF en `*.sh` |
| Quiero empezar con la base vacía | — | `docker compose down -v` y `docker compose up -d --build` |

---

## 9. Seguridad

- Las credenciales de `docker-compose.yml` y `.env.example` son **solo de desarrollo local**. En otros entornos se definen fuera del repositorio.
- `AUTH_DEV_USER` se ignora con `NODE_ENV=production`; nunca lo uses fuera de desarrollo.
- La imagen del `Dockerfile` es de **desarrollo** (incluye `prisma` CLI, `tsx` y el seed). Para producción se debe preparar una imagen aparte.
- No subas `.env` ni `.env.local` a Git (ambos están ignorados).
