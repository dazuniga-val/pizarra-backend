/**
 * Verificación rápida de LiveKit (desarrollo): crea, lista y borra una sala con RoomServiceClient.
 * Uso: npx tsx --env-file=.env scripts/livekit-check.ts
 */
import { RoomServiceClient } from "livekit-server-sdk";
import { env } from "../src/config/env.js";

const host = env.LIVEKIT_API_URL || env.LIVEKIT_URL.replace(/^ws/, "http");
const client = new RoomServiceClient(host, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
const room = await client.createRoom({ name: "aulauveg-healthcheck", emptyTimeout: 10 });
console.log(`Sala creada: ${room.name} (máx. ${room.maxParticipants})`);
console.log("Salas:", (await client.listRooms()).map((r) => r.name).join(", "));
console.log("Participantes:", (await client.listParticipants(room.name)).length);
await client.deleteRoom(room.name);
console.log("Sala borrada. LiveKit OK en", host);
process.exit(0);
