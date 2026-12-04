# ==============================================================================
# Dockerfile for Smart Home Hub (Raspberry Pi 5 ARM64 & x86_64 compatible)
# Build context must be the repository root (see /docker/docker-compose.yml)
# ==============================================================================
FROM node:22-alpine

# Install native build toolchain required by better-sqlite3 on Alpine/ARM64
RUN apk add --no-cache python3 make g++ tzdata

WORKDIR /app/backend

# Copy dependency manifest and install production packages
COPY backend/package*.json ./
RUN npm install --omit=dev && npm cache clean --force

# Copy backend source and frontend static assets
COPY backend/ ./
COPY frontend/ ../frontend/

# Create persistent SQLite data directory and drop root privileges
RUN mkdir -p /app/data && chown -R node:node /app

USER node

ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/smarthome.db

EXPOSE 3000

CMD ["node", "server.js"]
