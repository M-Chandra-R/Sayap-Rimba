# ---- build the client bundle
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY index.html vite.config.js ./
COPY src ./src
COPY public ./public
# vite build, then compress models/textures and write the lite variants into dist
COPY tools/optimize-assets.mjs ./tools/
RUN npm run build

# ---- runtime: static files + WebSocket game server on one port
FROM node:22-alpine AS server
WORKDIR /app
ENV NODE_ENV=production PORT=7777 DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY src/shared ./src/shared
COPY src/heightfield.js ./src/heightfield.js
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 7777
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:7777/health || exit 1
CMD ["node", "server/index.js"]

# ---- nginx: the same build on its own port; /ws is forwarded to the game server
FROM nginx:1.27-alpine AS web
RUN apk add --no-cache openssl
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 nginx/selfsigned-cert.sh /docker-entrypoint.d/40-selfsigned-cert.sh
# a Windows checkout may have CRLF line endings, which break the shebang
RUN sed -i 's/\r$//' /docker-entrypoint.d/40-selfsigned-cert.sh
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
