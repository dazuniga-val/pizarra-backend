# Justificación de tecnologías · aulaUVEG

Para cada componente se indica qué problema resuelve, con qué criterios se eligió, qué alternativas se consideraron, sus ventajas y límites, y cómo se relaciona con los requisitos (61 cámaras, pizarrón en tiempo real, lápiz único, persistencia y render en menos de 150 ms). Cada componente está marcado como **Decidido** o **Pendiente**. Las versiones son las de `package.json`.

Criterios comunes: (1) cumplir los requisitos de tiempo real; (2) que el equipo ya conozca la herramienta (TypeScript en todo el proyecto); (3) madurez y documentación; (4) que funcione en Docker local; (5) costo cero para el curso.

## 1. Backend — Decidido

| Pieza | Problema | Alternativas | Ventajas | Límites |
|---|---|---|---|---|
| **Node.js 22 + TypeScript 5.9** | Muchas conexiones WebSocket simultáneas con E/S intensiva | Laravel (PHP), Go | E/S sin bloqueo; un solo lenguaje con la web; tipos compartibles | Un solo hilo: el trabajo pesado de CPU bloquea el bucle (aquí no lo hay) |
| **Fastify 5** | HTTP y WebSocket en el mismo proceso | Express, NestJS, Laravel + Reverb | Rápido, con plugins oficiales (`@fastify/websocket`, `cookie`, `cors`) y hooks `preHandler` para permisos | Ecosistema más pequeño que Express |
| **Prisma 7 + MySQL 8** | Datos durables, relacionales y con migraciones versionadas | TypeORM, Drizzle, PostgreSQL | Esquema declarativo, cliente tipado, migraciones SQL revisables, `@@map` para tablas en español | Consultas complejas requieren `$queryRaw` |
| **Redis 7 + ioredis** | Sesiones, estado de alta frecuencia, exclusión atómica del lápiz y bus entre instancias | Memoria del proceso, MySQL, NATS | Operaciones en submilisegundos, TTL nativo, scripts Lua atómicos, pub/sub | Volátil (se mitiga con AOF) y punto único de falla |
| **Zod 4** | Validar cada entrada, incluidas las operaciones de dibujo | Joi, JSON Schema de Fastify | Esquemas con tipos inferidos; los mismos límites que usa la web | Validar en tiempo de ejecución tiene un costo, aunque bajo |

Por qué no Laravel, aunque el curso lo sea: el proyecto exige WebSocket con estado compartido de baja latencia. El equipo eligió un stack TypeScript único para web, backend y posiblemente móvil. Esta decisión debe defenderse en la presentación como una desviación consciente.

## 2. Tiempo real — Decidido: WebSocket propio + Redis pub/sub

- **Problema**: difundir trazos, lápiz, presencia y moderación a 61 clientes con baja latencia y en varias instancias.
- **Alternativas**: Socket.IO (agrega su propio protocolo y *fallbacks* que no se necesitan), SSE (solo va del servidor al cliente), Pusher/Ably (servicio de pago externo), WebRTC DataChannel (complejo para N a N).
- **Ventajas**: protocolo mínimo `{type, data}`, un solo socket por pestaña compartido por todos los módulos y escalado horizontal con Redis.
- **Límites**: la reconexión y el orden de los mensajes los resuelve cada cliente. No hay entrega garantizada: el estado se reconstruye con los snapshots de `onJoin`.
- **Relación con los 150 ms**: un salto por WebSocket en red local tarda unos pocos ms. El cliente agrupa los puntos cada 150 ms, así que la latencia de extremo a extremo queda en ≈ lote + red + render.

## 3. Web — Decidido

| Pieza | Por qué | Alternativas | Límites |
|---|---|---|---|
| **Next.js 16 (App Router) + React 19** | Rutas por rol, Server Components para los dashboards y el estándar ya establecido del equipo | Vite + React SPA, Angular | El prerender exige cuidado con valores dinámicos (se corrigió `Date.now` en `/clases`) |
| **Tailwind 4** | Estilos consistentes sin hojas CSS por módulo | CSS Modules, MUI | Las clases en el marcado se vuelven largas |
| **Canvas 2D imperativo** | Dibujar miles de puntos sin re-renderizar React | SVG, librerías (Konva, Fabric, tldraw) | Sin accesibilidad nativa; la detección de clics es manual |

**Reto de los 150 ms**: el modelo de trazos vive fuera de React (`StrokeStore`). El render es bajo demanda con `requestAnimationFrame`, los trazos terminados se guardan en un *bitmap* de caché, se ajusta el DPR y `ResizeObserver` reacciona a cambios de tamaño. `RenderMetricsPanel` mide el tiempo del evento a la pintura. La evidencia está en `features/whiteboard/docs/` del frontend. Con SVG o con un estado de React por punto, el tiempo de render crece con la cantidad de nodos.

## 4. Móvil — Pendiente (a cargo de un compañero)

Criterios: (1) captura de cámara y WebRTC con SDK de SFU; (2) Canvas fluido con gestos táctiles; (3) reutilizar TypeScript y los tipos del contrato; (4) curva de aprendizaje; (5) compilar para Android e iOS.

| Candidato | A favor | En contra |
|---|---|---|
| **React Native + Expo** | TypeScript (mismo lenguaje y tipos que la web), `react-native-skia` para el canvas, SDK de LiveKit, Expo facilita la compilación | WebRTC requiere *development build* (no funciona en Expo Go) |
| **Flutter** | Render propio de alto rendimiento (`CustomPainter`), SDK de LiveKit | Dart: no se comparten tipos ni lógica; otro lenguaje para el equipo |

Recomendación (no vinculante): React Native + Expo, por la afinidad con TypeScript. Sea cual sea la elección, el contrato ya existe y se probó con un token móvil: [API-MOVIL.md](API-MOVIL.md) (Bearer, REST y el mismo WebSocket).

## 5. Video — Decisión tomada: LiveKit (SFU autoalojado)

- **Problema**: 60 alumnos + profesor con cámara encendida. En una malla P2P cada cliente subiría 60 flujos, lo que es inviable.
- **Opciones**:
  - **LiveKit** (elegido): SFU open source en Go, autohospedable en Docker, simulcast y *dynacast*, SDKs para web, RN y Flutter, tokens JWT que firma nuestro backend.
  - **mediasoup**: librería Node muy eficiente, pero hay que construir la señalización y el cliente.
  - **Jitsi**: completo, pero menos fácil de integrar como componente.
  - **Servicios gestionados** (Daily, Agora, Twilio): rápidos de integrar, pero con costo y dependencia del proveedor.
- **Criterio decisivo**: escala a 61 con simulcast (cada cliente se suscribe a miniaturas de baja resolución y a la imagen del profesor en alta), costo cero y la posibilidad de compartir pantalla por la misma vía (sustituiría a los fotogramas por WebSocket).
- **Estado**: implementado. Servicio `livekit` (imagen `livekit/livekit-server`, config `docker/livekit/livekit.yaml`, puertos 7880 ws · 7881 tcp · 7882 udp). Backend: `livekit-server-sdk` en `src/modules/media` (`POST /api/classrooms/:id/media/token`; `screen-share/token` devuelve el mismo token). Web: `livekit-client` en `features/classroom-call` (hook `useLiveKitRoom`). Móvil: `livekit_client` (Flutter) o `@livekit/react-native`.

## 6. Infraestructura

Docker Compose con MySQL 8 (puerto 3307), Redis 7 (6380, AOF) y la API (4000). Ver [../DOCKER.md](../DOCKER.md).
