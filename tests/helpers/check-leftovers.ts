/** Comprueba que las pruebas no dejaron grupos "Prueba automatizada" en la BD. Uso: npx tsx --env-file=.env tests/helpers/check-leftovers.ts */
import { prisma } from "../../src/lib/prisma.js";
const n = await prisma.group.count({ where: { name: { startsWith: "Prueba automatizada" } } });
console.log(`Grupos de prueba sobrantes: ${n}`);
await prisma.$disconnect();
process.exit(n ? 1 : 0);
