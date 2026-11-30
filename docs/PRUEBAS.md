# Evidencia de pruebas

Fecha de ejecución: 2026-11-30. Entorno: Windows 11, Node 22.13.1, API en `tsx watch` (http://localhost:4000), MySQL en localhost:3307 y Redis en localhost:6380, con los datos del seed.
No se agregaron dependencias: se usa `node:test` + `node:assert`. El backend corre TypeScript con `tsx` y el frontend con `node --experimental-strip-types`.

## Backend

### Cómo se ejecuta

```bash
npm run dev            # en otra terminal: la API debe estar corriendo para las pruebas de integración
npm test               # tsx --env-file=.env --test --test-concurrency=1 "tests/**/*.test.ts"
npm run test:unit      # solo las unitarias (requieren Redis, no la API)
npx tsx --env-file=.env scripts/pencil-concurrency.ts   # script original de concurrencia
npx tsx --env-file=.env tests/helpers/check-leftovers.ts # comprueba que no quedaron grupos de prueba
```

### Archivos

| Archivo | Tipo | Qué cubre |
|---|---|---|
| `tests/unit/pencil-control.store.test.ts` | Unitaria (Redis real) | Store del lápiz: 50 tomas concurrentes dan 1 ganador; solo el dueño renueva o suelta; revocar o caducar devuelve el lápiz al profesor; la cola no admite duplicados |
| `tests/integration/api.test.ts` | Integración HTTP + WS | Auth, matriz de autorización, CRUD de grupos con código de unión, validación de clases, perfil de solo lectura, lápiz por REST, pantalla compartida y pizarrón por WS |
| `tests/helpers/api.ts` | Utilidad | `fetch` con `X-Client: mobile` y `Bearer`, login de usuarios demo |
| `tests/helpers/check-leftovers.ts` | Utilidad | Verifica que no quedaron grupos de prueba en la BD |

### Resultado real (`npm test`)

```
# Subtest: auth
    ok 1 - login correcto devuelve token; credenciales malas → 401
    ok 2 - /me con Bearer y logout invalida el token
    ok 3 - sin token → 401
# Subtest: matriz de autorización
    ok 1 - alumno → 403 en /api/groups y /api/admin/dashboard
    ok 2 - profesor → 403 en /api/student/dashboard; admin → 200 en /api/admin/dashboard
    ok 3 - profesor no puede modificar el grupo de otro profesor
# Subtest: grupos: CRUD + flujo de código de unión
    ok 1 - crear (profesor) → unirse (alumno) → aparece en miembros → baja y archivado
# Subtest: clases
    ok 1 - crear con fin anterior al inicio → 422
    ok 2 - alumno no puede crear clases → 403
# Subtest: perfil
    ok 1 - PATCH con campos de solo lectura → 422
# Subtest: aula: lápiz, pantalla compartida y pizarrón
    ok 1 - lápiz REST: tomar mientras lo tiene el profesor → 409; solicitar encola sin duplicar
    ok 2 - pantalla compartida: alumno → 403
    ok 3 - pizarrón por WebSocket: trazo sin lápiz → error pencil_required
# Subtest: pencil-control.store (Redis real)
    ok 1..6 (sin clave → profesor; 50 concurrentes → 1 ganador; solo dueño; revocar; caducidad; cola)
# tests 19 · pass 19 · fail 0 · skipped 0 · duration_ms ≈ 7000
```

`scripts/pencil-concurrency.ts`: las 12 comprobaciones `OK` (incluida `toma concurrente: 1 ganador (obtenidos 1)`), código de salida 0.
`check-leftovers.ts`: `Grupos de prueba sobrantes: 0`.

### Limpieza de datos

- **Grupo de prueba**: la API solo lo archiva (borrado lógico). Al terminar la suite, el `after()` borra físicamente con Prisma los grupos creados y sus miembros.
- **Solicitud de lápiz**: se retira con `DELETE /pencil/queue/:userId`.
- **Tokens**: se cierran con `/logout`.
- **Lo que no se borra**: los intentos de login fallidos de `alumno.demo` que quedan en el contador de bloqueo (Redis). Expiran solos y son pocos (1 por corrida), así que no llegan al bloqueo.

### Hallazgos y observaciones

1. **`AUTH_DEV_USER=admin.demo` en `.env`**: sin credenciales, las rutas protegidas responden como admin (`GET /api/groups` sin token → 200). Es intencional para desarrollo (`env.ts` lo desactiva en producción), pero impide probar el 401 sin token en local. La prueba lo detecta y lo deja como diagnóstico. Un token **inválido** sí devuelve 401. Esto se comprobó tras el logout: no cae al usuario de desarrollo.
2. **Durante la sesión, la API se cayó un rato (ECONNREFUSED)**: el `tsx watch` se reinició mientras otros agentes editaban el código. Las pruebas de integración se saltan con aviso si la API no responde.
3. No se encontraron fallos funcionales en el código de la aplicación dentro del alcance probado.

### Limitaciones

- **WebSocket**: el `WebSocket` global de Node 22 no permite enviar encabezados (`Authorization`). Por eso se usa el paquete `ws`, que ya está instalado como dependencia transitiva de `@fastify/websocket`. No se añadió a `package.json`: si cambia esa dependencia, habrá que declararlo como `devDependency`.
- **Datos del seed**: las pruebas de aula usan las sesiones en vivo del seed. Si no hay aula en vivo para `alumno.demo`, se saltan (`skip`).
- **Concurrencia en el lápiz por REST**: no se probó con varios alumnos reales. Sí está cubierta a nivel de store con 50 tomas simultáneas.
- **Suite secuencial**: se ejecuta con `--test-concurrency=1` porque comparte los usuarios demo.

### Pendiente

- Pruebas de moderación (expulsar, silenciar), avatar (`PUT /api/profile/me/avatar`) y dashboards con aserciones de contenido.
- La toma real del lápiz y el dibujo autorizado por WS (profesor concede → alumno dibuja → los demás reciben `whiteboard.stroke.started`).
- Integración continua (CI) con servicios MySQL y Redis efímeros.

## Frontend (`pizarra_frontend`)

```bash
npm test   # node --experimental-strip-types --no-warnings --import ./tests/register.mjs --test "tests/**/*.test.ts"
```

`tests/register.mjs` y `tests/resolve-hooks.mjs` son un resolvedor sin dependencias: añaden el alias `@/` y los imports sin extensión.

Resultado real: **19 tests, 19 pass, 0 fail** (~0,9 s).

| Archivo | Qué cubre |
|---|---|
| `tests/unit/join-code.test.ts` | `extractJoinCode`: código directo, `?codigo=`/`?code=`, código al final de la ruta, entradas inválidas |
| `tests/unit/validate-credentials.test.ts` | `normalizeLogin`, `validateCredentials` (usuario/correo, longitudes) |
| `tests/unit/groups.test.ts` | `groupHref`, `buildInviteLink` (ida y vuelta con `extractJoinCode`), `formatDate` en zona CDMX |
| `tests/unit/render-metrics.test.ts` | `RenderMetrics`: intervalos, corte por pausa > 500 ms, p95, ventana móvil, latencia separada, reset |

**Reto de 150 ms**: el protocolo de medición está en `pizarra_frontend/docs/MEDICION-150MS.md`. La medición headless no se hizo: haría falta Playwright o Puppeteer, que no se pueden instalar. Ahí queda el protocolo manual y la plantilla de resultados.
