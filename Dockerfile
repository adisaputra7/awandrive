# syntax=docker/dockerfile:1
# ---------- build stage: static musl binary ----------
FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev gcc
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY public ./public
RUN cargo build --release --locked

# ---------- runtime stage: ~10 MB image ----------
FROM alpine:3.20
RUN apk add --no-cache su-exec \
  && addgroup -S awandrive && adduser -S -G awandrive -h /app awandrive
COPY --from=build /src/target/release/awandrive /usr/local/bin/awandrive
COPY deploy/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

WORKDIR /app
ENV PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data \
    DEFAULT_QUOTA_MB=5120 \
    MAX_UPLOAD_MB=1024 \
    ALLOW_REGISTRATION=true

EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1

# Starts as root only to fix ownership of the bind-mounted data folder, then drops to "awandrive".
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["awandrive"]
