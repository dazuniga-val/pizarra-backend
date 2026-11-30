# aulaUVEG Backend — Instrucciones para Claude Code

@AGENTS.md

## Notas para Claude Code
- Responde y documenta en español; escribe los identificadores de código en inglés.
- El entorno es Windows con PowerShell; usa comandos `npm` (no yarn, pnpm ni bun).
- Antes de editar, confirma el módulo asignado y que `master` esté actualizado. No crees ramas.
- Pide autorización antes de tocar archivos compartidos (sección 9 de AGENTS.md) o de hacer commit o push.
- Para probar la API necesitas Docker Desktop abierto: `docker compose up -d mysql redis` y `npm run dev`, o todo en Docker con `docker compose up -d --build` (ver DOCKER.md). No levantes ambas formas a la vez: las dos usan el puerto 4000.
- Al terminar, ejecuta `npm run typecheck` y `npm run build`, e informa los resultados reales.
