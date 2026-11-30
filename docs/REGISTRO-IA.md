# Registro de uso de IA · aulaUVEG

Herramienta: **Claude Code** (CLI de Anthropic; modelo Claude Opus), usada en los dos repositorios (`pizarra_backend_innovacion` y `pizarra_frontend`). Cada entrada indica qué contexto se le dio, qué propuso la IA, qué decidieron las personas, qué se corrigió y cómo se verificó. **[Humano]** marca los puntos donde hubo aprobación o decisión humana.

Reglas de uso: la IA trabaja con los `AGENTS.md` de los dos repos como estándar. No hace commit ni push sin autorización y no modifica archivos compartidos sin justificarlo.

---

## Sesión del 30-nov-2026

### 1. Verificación inicial del estado
- **Contexto**: `AGENTS.md` (tabla de módulos y responsables), `src/modules/*`, `features/*` y el enunciado del proyecto final.
- **Propuesta de la IA**: comparar la tabla de módulos con el código real. Encontró que la tabla del `AGENTS.md` del backend estaba desactualizada (Login aparece como "Pendiente" aunque ya existe) y que faltaban groups, profile, classes, screen-share y pencil, además del transporte de video.
- **Verificación**: lectura de las rutas registradas en `src/app.ts`.

### 2. Planeación con agentes en paralelo
- **Propuesta de la IA**: lanzar agentes de planeación por módulo para diseñar el trabajo sin pisarse en archivos compartidos.
- **[Humano]**: el usuario aprobó hacer un commit por módulo.
- **[Humano]**: el usuario fijó el vocabulario **aula = salón** y **clase = videollamada**.
- **[Humano]**: el usuario indicó que la app móvil es responsabilidad de un compañero. La IA solo documenta el contrato ([API-MOVIL.md](API-MOVIL.md)) y no elige la tecnología.

### 3. Autenticación Bearer para móvil
- **Propuesta de la IA**: `X-Client: mobile` en el login devuelve `token`. `requireUser` acepta `Authorization: Bearer` además de la cookie, y los dos apuntan a la misma sesión de Redis.
- **Verificación**: login móvil y endpoints marcados con ✅ en API-MOVIL.md, probados con un token contra MySQL y Redis locales.

### 4. Implementación por agentes en paralelo
- Agentes separados implementaron: **groups** (CRUD, código de inscripción, join); **profile + lobby** (perfil, avatar, sala de espera); **classes + screen-share**; **pencil-control** (Lua, TTL, cola, `onLeave`).
- Cada agente se limitó a su módulo. Los cambios en archivos compartidos (`app.ts`, `schema.prisma`) los integró el agente líder.

### 5. Revisión del agente líder: correcciones
| Problema detectado | Corrección |
|---|---|
| Lint `react-hooks/set-state-in-effect` en componentes nuevos | Se movió el estado derivado fuera de los efectos |
| Prerender de `/clases` fallaba por usar `Date.now()` en render | El cálculo pasó a hacerse en el cliente o en tiempo de petición |
| El manejador de errores convertía 4xx de Fastify en 500 | Se respeta `statusCode` < 500 de `FastifyError` en `app.ts` |
| El WebSocket rechazaba a la app móvil por no traer `Origin` | `assertAllowedOrigin`: si hay `Origin`, debe estar en `CORS_ORIGIN`; sin `Origin` (móvil con Bearer) se acepta, salvo en producción |
| Fotogramas de pantalla duplicados entre moderation y screen-share | **Decisión**: se quedan en moderación (`screenshare.*`); screen-share solo guarda el estado y el futuro token del SFU |

### 6. Migraciones y pruebas de humo
- Se aplicaron `20261201000100_groups_member_role`, `..._user_profile` y `..._classes_access` con `npm run db:deploy`, y luego el seed.
- Pruebas de humo de los endpoints (200/401/403/422) y de `typecheck`/`build`.

### 7. Agente de pruebas
- Un agente se encargó de las pruebas y la evidencia (por ejemplo `scripts/pencil-concurrency.ts` para la atomicidad del lápiz). **Pendiente**: ninguno de los dos repos tiene un script `npm test`, así que la evidencia hoy es manual o con scripts sueltos.

### 8. Documentación de entrega
- La IA redactó `docs/ARCHITECTURE.md`, `TECNOLOGIAS.md`, `FUNCIONALIDADES-ADICIONALES.md`, este registro y la sección "Cómo ejecutar" de los dos README, a partir del código y la documentación existentes.
- **[Humano]**: falta que el equipo revise y apruebe estos textos antes de entregar.

---

## Plantilla para nuevas entradas

```
### <fecha> · <tema>
- Contexto dado:
- Propuesta de la IA:
- Decisión humana:
- Correcciones:
- Verificación (comando / prueba / resultado):
```
