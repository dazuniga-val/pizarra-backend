# Funcionalidades adicionales identificadas · aulaUVEG

Funcionalidades que el enunciado no pide de forma explícita, pero que hacen falta para que el aula con pizarrón sea usable, segura y demostrable.

| # | Funcionalidad | Propósito | Justificación | Alcance | Estado |
|---|---|---|---|---|---|
| 1 | **Login con roles** (admin, profesor, alumno) | Identificar a cada participante | El control del lápiz y la moderación dependen de saber quién es quién | `/api/auth` login, logout, me; bloqueo e intentos (423/429); "recordarme" de 30 días | Implementado |
| 2 | **Autenticación Bearer para móvil** | Que la app móvil use la misma API | Una app nativa no maneja bien las cookies de terceros | `X-Client: mobile` → token; Bearer en REST y WS | Implementado y probado |
| 3 | **Recuperación de contraseña** | Que el usuario recupere su cuenta sin ayuda | Requisito básico de cualquier sistema con login | Solicitar enlace, token de un solo uso, nueva contraseña | **Pendiente** (no hay endpoints) |
| 4 | **Grupos con código de inscripción** | Saber qué alumnos pueden entrar a qué clase | El aforo de 60 y los permisos requieren una lista de miembros | CRUD de grupos, categorías, miembros, `POST /groups/join`, regenerar código | Implementado |
| 5 | **Programación de clases** | Calendario de videollamadas con modo de acceso | Una clase en vivo (sesión) nace de una clase programada | `/api/classes` | Implementado |
| 6 | **Sala de espera (lobby)** | Probar cámara y micrófono antes de entrar y ver el aforo | Evita entrar con dispositivos mal configurados y respeta el límite de 60 | `features/classroom-lobby` + `GET session` / `POST join` | Implementado (web) |
| 7 | **Moderación** | Que el profesor controle la clase | Con 60 alumnos hacen falta expulsar, silenciar y controlar el pizarrón | Expulsar, bloquear micrófono (individual o a todos), permiso de pizarrón | Implementado |
| 8 | **Cola de solicitudes del lápiz** | Pedir el lápiz de forma ordenada | Complementa el requisito de tomar y soltar el lápiz con justicia y control del profesor | ZSET por sesión, otorgar, revocar, descartar | Implementado |
| 9 | **Compartir pantalla (fotogramas)** | El profesor muestra material | Es habitual en una clase; mientras no haya SFU se usan fotogramas por WS con límite de frecuencia | `screenshare.start/frame/stop` en moderación; `screen-share` guarda el estado y el futuro token | Parcial: se decidió mantener los fotogramas en moderación y no duplicarlos |
| 10 | **Guardar el pizarrón** | Conservar el trabajo de la clase | Lo pide la persistencia, pero el guardado manual y por título es una decisión de producto | `POST /whiteboard/save` → `tableros_guardados` | Implementado; guardado automático pendiente |
| 11 | **Perfil y preferencias** | Nombre, área, avatar y preferencias | El avatar identifica a cada participante en la cuadrícula de 61 | `/api/profile/me`, avatar de máx. 2 MB | Implementado |
| 12 | **Dashboards por rol** | Página de inicio útil para cada rol | Lleva a la clase de hoy y muestra indicadores al profesor o admin | `/api/admin/dashboard`, `/api/student/dashboard` | Implementado |
| 13 | **Administración de usuarios** | Alta, baja y edición de cuentas por el admin | Hoy los usuarios solo se crean con el seed | CRUD de usuarios, roles y estado | **Pendiente** (no hay módulo) |
| 14 | **Catálogo de aulas (salones)** | Dar de alta las aulas donde ocurren las clases | El modelo `Classroom` existe, pero no tiene API de gestión | CRUD de `salones` | **Pendiente** |
| 15 | **Reportes** | Asistencia y uso por clase o grupo | `participantes_sesion` y `eventos_sesion` ya registran los datos | Consultas y exportación | **Pendiente** (solo hay indicadores en el dashboard) |
| 16 | **Salud del servicio** | Monitorear MySQL y Redis | Diagnóstico durante la demo y en despliegue | `GET /api/health` y monitor periódico | Implementado |
| 17 | **Métricas de render** | Comprobar el reto de los 150 ms | Da evidencia medible del requisito | `RenderMetricsPanel` en la web | Implementado (web) |
