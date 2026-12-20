# syntax=docker/dockerfile:1

# ---- Stage 1: Build frontend (dist/) and bundle gateway (server.js) ----
FROM node:22-slim AS builder

WORKDIR /app

# Install all dependencies (including Vite & esbuild for build)
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copy project source (secrets excluded via .dockerignore)
COPY . .

# Build React/Vite bundle into dist/ and compile server.ts into pure ESM server.js
# Compiling server.js guarantees compatibility across all Node 22.x minor versions.
RUN npm run build && \
    npx esbuild server.ts \
      --bundle \
      --platform=node \
      --format=esm \
      --packages=external \
      --outfile=server.js

# ---- Stage 2: Production runtime with Node.js + Python 3 ----
FROM node:22-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    PYTHON_BACKEND_PORT=8001 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHON_BIN=/usr/bin/python3

# Install Python 3 runtime and CA certificates for outbound HTTPS (SkyLink / Gemini APIs)
RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Install production Node dependencies only
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && \
    npm cache clean --force

# Copy built assets, bundled gateway, and pure-stdlib Python simulation backend
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/server.js ./server.js
COPY --from=builder --chown=node:node /app/python_backend ./python_backend
COPY --from=builder --chown=node:node /app/metadata.json ./metadata.json

# Run as unprivileged user
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
