FROM node:20-alpine

WORKDIR /app

# su-exec dipakai entrypoint untuk menurunkan hak akses root -> user awandrive
RUN apk add --no-cache su-exec \
  && addgroup -S awandrive && adduser -S awandrive -G awandrive

COPY package.json ./
COPY src ./src
COPY public ./public
COPY deploy/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
  && mkdir -p /app/data/uploads \
  && chown -R awandrive:awandrive /app

ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data
ENV DEFAULT_QUOTA_MB=5120
ENV MAX_UPLOAD_MB=1024
ENV ALLOW_REGISTRATION=true

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

VOLUME ["/app/data"]

# Container dimulai sebagai root hanya untuk memperbaiki izin folder data,
# kemudian server Node.js dijalankan sebagai user non-root "awandrive".
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
