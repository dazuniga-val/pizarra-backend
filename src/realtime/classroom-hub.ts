import { randomUUID } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { WebSocket } from "@fastify/websocket";
import type { Redis } from "ioredis";
import { redis } from "../lib/redis.js";
import type { ClientMessage, RealtimeClient, ServerMessage } from "./realtime.types.js";

/**
 * PIEZA COMPARTIDA de tiempo real del aula (AGENTS.md §9). Propuesta desde Llamada/Pizarra (Leo);
 * Control del lápiz, Moderación y Compartir pantalla registran aquí sus manejadores.
 *
 * - Una conexión WebSocket por pestaña y aula; las salas se identifican por la sesión de clase.
 * - La difusión pasa por Redis pub/sub (`redis.duplicate()`), así varias instancias del servidor
 *   comparten las salas. Si Redis falla, se entrega solo a los clientes de esta instancia.
 * - Los módulos registran manejadores por tipo de mensaje (`dominio.acción`) y ganchos de entrada/salida.
 */

type MessageHandler = (client: RealtimeClient, data: unknown) => Promise<void> | void;
type LifecycleHook = (client: RealtimeClient) => Promise<void> | void;

const CHANNEL_PREFIX = "realtime:classroom:";
const INSTANCE_ID = randomUUID();

type Envelope = { origin: string; sessionId: string; exceptConnectionId?: string; message: ServerMessage };

class ClassroomHub {
  private rooms = new Map<string, Set<RealtimeClient>>();
  private handlers = new Map<string, MessageHandler>();
  private joinHooks: LifecycleHook[] = [];
  private leaveHooks: LifecycleHook[] = [];
  private subscriber: Redis | null = null;
  private log: FastifyBaseLogger | null = null;

  /** Conecta el suscriptor de Redis. Se llama una vez al registrar las rutas de tiempo real. */
  async start(log: FastifyBaseLogger) {
    this.log = log;
    if (this.subscriber) return;
    const subscriber = redis.duplicate();
    this.subscriber = subscriber;
    subscriber.on("pmessage", (_pattern, _channel, raw) => this.deliverFromRedis(raw));
    try {
      await subscriber.psubscribe(`${CHANNEL_PREFIX}*`);
    } catch (error) {
      log.warn({ err: error }, "Tiempo real sin Redis pub/sub: solo se difunde dentro de esta instancia.");
    }
  }

  async stop() {
    for (const room of this.rooms.values()) for (const client of room) client.socket.close(1001, "Servidor detenido");
    await this.subscriber?.quit().catch(() => undefined);
    this.subscriber = null;
  }

  on(type: string, handler: MessageHandler) {
    if (this.handlers.has(type)) throw new Error(`Manejador de tiempo real duplicado: ${type}`);
    this.handlers.set(type, handler);
  }

  onJoin(hook: LifecycleHook) {
    this.joinHooks.push(hook);
  }

  onLeave(hook: LifecycleHook) {
    this.leaveHooks.push(hook);
  }

  /** Registra el socket en la sala, ejecuta los ganchos de entrada y atiende sus mensajes. */
  async attach(socket: WebSocket, client: Omit<RealtimeClient, "socket" | "connectionId">) {
    const realtimeClient: RealtimeClient = { ...client, socket, connectionId: randomUUID() };
    const room = this.rooms.get(client.sessionId) ?? new Set<RealtimeClient>();
    room.add(realtimeClient);
    this.rooms.set(client.sessionId, room);

    // Los mensajes se procesan en orden por conexión.
    let queue = Promise.resolve();
    socket.on("message", (raw: Buffer) => {
      queue = queue.then(() => this.handleRaw(realtimeClient, raw.toString())).catch(() => undefined);
    });
    socket.on("close", () => {
      queue = queue.then(() => this.detach(realtimeClient)).catch(() => undefined);
    });

    for (const hook of this.joinHooks) await this.safe(() => hook(realtimeClient), "onJoin");
  }

  private async detach(client: RealtimeClient) {
    const room = this.rooms.get(client.sessionId);
    room?.delete(client);
    if (room && room.size === 0) this.rooms.delete(client.sessionId);
    for (const hook of this.leaveHooks) await this.safe(() => hook(client), "onLeave");
  }

  private async handleRaw(client: RealtimeClient, raw: string) {
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      return this.sendError(client, "invalid_message", "Mensaje con formato inválido.");
    }
    if (!message || typeof message.type !== "string") {
      return this.sendError(client, "invalid_message", "Mensaje sin tipo.");
    }
    if (message.type === "ping") return this.send(client, { type: "pong", data: null, sentAt: Date.now() });

    const handler = this.handlers.get(message.type);
    if (!handler) return this.sendError(client, "unknown_type", `Tipo de mensaje no soportado: ${message.type}`);
    await this.safe(() => handler(client, message.data), message.type, client);
  }

  /** ¿Cuántas conexiones de este usuario hay en la sala, en esta instancia? */
  localConnectionsOf(sessionId: string, userId: string): number {
    let count = 0;
    for (const client of this.rooms.get(sessionId) ?? []) if (client.user.id === userId) count++;
    return count;
  }

  /**
   * Cierra las conexiones de un usuario en la sala, en esta instancia (Moderación: expulsión).
   * Antes de cerrar envía `finalMessage` por la misma conexión para que el cliente sepa el motivo.
   */
  closeUser(sessionId: string, userId: string, code: number, reason: string, finalMessage?: ServerMessage) {
    for (const client of this.rooms.get(sessionId) ?? []) {
      if (client.user.id !== userId) continue;
      if (finalMessage) this.send(client, finalMessage);
      client.socket.close(code, reason);
    }
  }

  send(client: RealtimeClient, message: ServerMessage) {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(message));
  }

  sendError(client: RealtimeClient, code: string, message: string) {
    this.send(client, { type: "error", data: { code, message }, sentAt: Date.now() });
  }

  /** Difunde a toda la sala (todas las instancias), opcionalmente excepto la conexión emisora. */
  async broadcast(sessionId: string, message: ServerMessage, exceptConnectionId?: string) {
    const envelope: Envelope = { origin: INSTANCE_ID, sessionId, exceptConnectionId, message };
    try {
      if (!this.subscriber || this.subscriber.status !== "ready") throw new Error("pub/sub no disponible");
      await redis.publish(`${CHANNEL_PREFIX}${sessionId}`, JSON.stringify(envelope));
    } catch {
      this.deliverLocal(envelope);
    }
  }

  private deliverFromRedis(raw: string) {
    try {
      this.deliverLocal(JSON.parse(raw) as Envelope);
    } catch {
      // Mensaje de otra versión o corrupto: se ignora.
    }
  }

  private deliverLocal({ sessionId, exceptConnectionId, message }: Envelope) {
    const payload = JSON.stringify(message);
    for (const client of this.rooms.get(sessionId) ?? []) {
      if (client.connectionId === exceptConnectionId) continue;
      if (client.socket.readyState === client.socket.OPEN) client.socket.send(payload);
    }
  }

  private async safe(fn: () => Promise<void> | void, label: string, client?: RealtimeClient) {
    try {
      await fn();
    } catch (error) {
      this.log?.error({ err: error, label }, "Error en manejador de tiempo real");
      if (client) this.sendError(client, "server", "No se pudo procesar el mensaje.");
    }
  }
}

export const classroomHub = new ClassroomHub();
