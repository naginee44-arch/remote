FROM node:24-slim

WORKDIR /app

# Build Admin Web UI
COPY web/package*.json ./web/
RUN cd web && npm ci
COPY web ./web
RUN cd web && npm run build

# Build Central Server
COPY server/package*.json ./server/
RUN cd server && npm ci
COPY server ./server
RUN cd server && npm run build && npm prune --omit=dev

WORKDIR /app/server
ENV PORT=8080
EXPOSE 8080

CMD ["node", "dist/index.js"]

