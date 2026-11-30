# Imagen de DESARROLLO de la API de aulaUVEG (Node 22 + Fastify + Prisma 7).
# Incluye las dependencias de desarrollo (prisma CLI y tsx) para aplicar migraciones y correr el seed
# dentro del contenedor. Para producción se debe preparar una imagen aparte (sin devDependencies ni seed).

FROM node:22-bookworm-slim

# OpenSSL lo requiere el motor de esquemas de Prisma (migraciones).
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 1) Dependencias. `npm ci` ejecuta `postinstall` → `prisma generate`, por eso el esquema va antes.
#    tsconfig.json también: Prisma lee su `moduleResolution` (NodeNext) para generar imports `.js`;
#    sin él genera imports `.ts` y el código compilado en dist/ no arranca.
COPY package.json package-lock.json prisma.config.ts tsconfig.json ./
COPY prisma ./prisma
RUN npm ci

# 2) Código fuente y compilación a dist/.
COPY src ./src
RUN npm run build

# 3) Arranque: migraciones pendientes → seed opcional → servidor.
COPY docker/api/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh && chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 4000
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "dist/src/server.js"]
