#!/bin/sh
# Punto de entrada del contenedor de la API.
set -e

echo "[entrypoint] Aplicando migraciones pendientes (prisma migrate deploy)..."
npx prisma migrate deploy

if [ "$RUN_SEED" = "true" ]; then
  echo "[entrypoint] RUN_SEED=true: cargando datos ficticios de demostración..."
  npx tsx prisma/seed.ts
fi

echo "[entrypoint] Iniciando la API en el puerto ${PORT:-4000}..."
exec "$@"
