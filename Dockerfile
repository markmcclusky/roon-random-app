# Roon Random Album - web server image
#
#   docker build -t roon-random-album .
#   docker run -p 3000:3000 -e ROON_HOST=<core-ip> -v roon-random-data:/data roon-random-album
#
# See DOCKER.md for details.

ARG NODE_VERSION=22

# ---- Dependencies (production only; Electron is a devDependency) ----
FROM node:${NODE_VERSION}-slim AS deps

# The node-roon-api packages install from GitHub. The lockfile records them
# as SSH URLs, so rewrite those to HTTPS (public repos, no keys needed).
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ---- Runtime ----
FROM node:${NODE_VERSION}-slim

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# .dockerignore limits this to the web server, shared modules and renderer
COPY . .

# Run as the unprivileged "node" user; /data holds config and the Roon token
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server/index.js"]
