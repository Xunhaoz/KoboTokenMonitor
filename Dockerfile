FROM node:24-bookworm-slim AS frontend-build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY frontend/ ./frontend/
RUN npm run build

FROM node:24-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl fonts-noto-cjk tini \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /usr/local/bin \
    && rm -rf /root/.cache /root/.gemini \
    && AGY_CLI_DISABLE_AUTO_UPDATE=true agy --version
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY render-dashboard.mjs usage-model.mjs ./
COPY service/ ./service/
COPY --from=frontend-build /build/frontend/dist ./frontend/dist
COPY docker/entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY docker/agy-login.sh /usr/local/bin/agy-login
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/agy-login \
    && mkdir -p /auth/.config /auth/.local/share /auth/.local/state /auth/.cache /auth/.gemini /data \
    && chown -R node:node /auth /data \
    && chmod 700 /auth
ENV NODE_ENV=production \
    HOME=/auth \
    XDG_CONFIG_HOME=/auth/.config \
    XDG_DATA_HOME=/auth/.local/share \
    XDG_STATE_HOME=/auth/.local/state \
    XDG_CACHE_HOME=/auth/.cache \
    DATA_DIR=/data \
    PORT=8080 \
    AGY_CLI_DISABLE_AUTO_UPDATE=true
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
    CMD node -e "const p=process.env.PORT||8080;fetch('http://127.0.0.1:'+p+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "service/server.mjs"]
