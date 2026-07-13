# ─── Stage 1: Build ───────────────────────────────────────────────────────────
#
# Uses a full Node image to compile TypeScript and generate the Prisma client.
# Nothing from this stage reaches production except the compiled output.
FROM node:20-alpine AS builder

WORKDIR /app

# Copy dependency manifests first — Docker layer-caches node_modules unless
# package.json or package-lock.json changes, avoiding redundant npm installs.
COPY package*.json ./
COPY prisma ./prisma/

# Install ALL dependencies (including devDependencies — we need tsc, ts-node-dev)
RUN npm ci

# Generate Prisma client (baked into node_modules for the runtime stage)
RUN npx prisma generate

# Copy source and compile TypeScript → dist/
COPY tsconfig.json ./
COPY src ./src/
RUN npm run build

# ─── Stage 2: Runtime ─────────────────────────────────────────────────────────
#
# Slim image — only production artifacts, no devDependencies, no source .ts files.
# Smaller image = faster pulls, smaller attack surface.
FROM node:20-alpine AS runtime

WORKDIR /app

# Only copy production dependency manifests
COPY package*.json ./
COPY prisma ./prisma/

# Install ONLY production dependencies (no TypeScript, ts-node-dev, etc.)
RUN npm ci --omit=dev

# Copy the generated Prisma client from the build stage
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma/client ./node_modules/@prisma/client

# Copy compiled JavaScript output
COPY --from=builder /app/dist ./dist/

# Expose the application port
EXPOSE 3000

# Docker HEALTHCHECK — Docker engine will mark the container unhealthy if this
# fails, enabling orchestrators (ECS, K8s) to restart or replace it automatically.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

# Run as a non-root user for security best practices
USER node

# Run database migration then start the server.
# Using shell form so environment variables are expanded at runtime.
CMD npx prisma migrate deploy && node dist/server.js
