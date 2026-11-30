# Operaciones confirmadas para clientes móviles

Ruta adicional: `POST /api/classrooms/:classroomId/whiteboard/op`.
Autenticación y acceso al aula idénticos al resto del módulo. Para clientes móviles:
`X-Client: mobile` y `Authorization: Bearer <token>`.

Cuerpos JSON:

```json
{"operation":"commit","clientMsgId":"UUID","stroke":{"id":"UUID","authorId":"ignorado","tool":"pen","color":"#2563eb","width":4,"points":[{"x":10,"y":20},{"x":100,"y":200}]}}
```

- `restore`: mismo cuerpo que commit, para rehacer un trazo propio.
- `remove`: `{ "operation":"remove", "clientMsgId":"UUID", "strokeId":"UUID" }`.
- Se aplican los límites de `whiteboard.schemas.ts`; al menos un punto.
- El servidor sustituye authorId por el usuario autenticado. Exige el lápiz vigente,
  respeta el cierre del pizarrón para alumnos y permite borrar/restaurar objetos propios.

Éxito: `{data:{seq,clientMsgId,operation,strokeId,duplicate,stroke?}}`.
Redis valida y aplica la operación con Lua de forma atómica. ACK conservado una hora
por sesión/usuario/clientMsgId. Un reintento idéntico devuelve la misma secuencia;
reutilizar el identificador con otro contenido devuelve 409 `idempotency_conflict`.
Se puede recuperar el ACK aunque el turno haya terminado. El ACK confirma escritura
Redis; no garantiza persistencia ante pérdida del volumen de Redis.

Errores: 401 sin sesión; 403 `pencil_required`, `stroke_forbidden`,
`whiteboard_closed`; 404 `stroke_not_found`; 409 `stroke_exists`, `board_full`,
`idempotency_conflict`; 422 validación. Errores de acceso al aula conservan su contrato.

Los previews siguen por WS `started/appended`. El commit incluye todos los puntos,
por lo que no depende de que lleguen todos los previews. Broadcast compatible con
la web: `whiteboard.stroke.restored {stroke,seq,clientMsgId}` o
`whiteboard.stroke.removed {strokeId,seq,clientMsgId}`, incluyendo al emisor.
Un ACK repetido no vuelve a difundir un evento viejo. Al reconectar se consulta el
snapshot; no existe historial durable de eventos ni outbox de difusión en esta fase.
Los mensajes WS del pizarrón se serializan por conexión para que Redis no permita
que puntos/final adelanten al inicio. Previews tardíos no sobrescriben un commit HTTP.

Pruebas contra una API ya iniciada y un aula exclusiva de QA:

```bash
INNOVACION_CLASSROOM=UUID npm test
npm run typecheck
npm run build
```

La prueba mutante se omite si no se proporciona INNOVACION_CLASSROOM. No necesita
migraciones nuevas, dependencias nuevas ni ejecutar seed sobre datos compartidos.

## Compatibilidad con páginas y versiones (integración de master)

`pageId` es opcional en las tres operaciones. Si falta se usa la página del preview
activo del autor, o la página actual. Se devuelve en el ACK y broadcast. Una página
que ya no es la actual produce 409 `page_mismatch`, comprobado atómicamente en Lua.
Las escrituras usan las mismas claves por página que WS y marcan el tablero dirty
para el autoguardado. Se conservan las reglas actuales del equipo: docente de la
sesión/admin pueden dibujar sin tener el lápiz; los alumnos requieren su turno.
Los límites de formato/grosor se heredan de `whiteboard.schemas.ts`.

## Compatibilidad con colores, relleno y estilos de trazo

`color` acepta `#RRGGBB`; `brushStyle` puede ser `pencil`, `brush`, `chalk` o `crayon` para trazos de lápiz. `bucket` representa un relleno y requiere un punto. Los rellenos web nuevos incluyen `fillMask` (intervalos en base 36 sobre la cuadrícula 1600×900) y, si corresponden a una figura, `fillAnchorId` y `fillAnchorPoint`. Los clientes deben conservar esos campos y dibujar la máscara para reproducir los rellenos. Los trazos sin esos campos siguen siendo válidos. Las operaciones confirmadas aceptan estos campos con las mismas validaciones que WebSocket y los devuelven en el ACK y el broadcast.
