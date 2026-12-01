# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
# PDF Unlocker Pro — multi-stage build.
#   1. web      : Node builds the React/Vite frontend  → /web/dist
#   2. server   : Rust builds the Axum server binary    → pdf-unlocker-server
#   3. runtime  : slim Debian image serving both, as a non-root user
# Build context is the REPO ROOT (docker-compose sets `dockerfile: docker/Dockerfile`).
# ─────────────────────────────────────────────────────────────────────────────

# ── 1. Frontend ──────────────────────────────────────────────────────────────
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN npm ci 2>/dev/null || npm install
COPY web/ ./
RUN npm run build

# ── 2. Backend ───────────────────────────────────────────────────────────────
# Latest stable Rust on bookworm (glibc matches the debian:bookworm-slim runtime). A recent
# toolchain is needed because some transitive deps now require Rust edition 2024 (≥ 1.85).
FROM rust:slim-bookworm AS server
WORKDIR /app
# Corporate / intercepting-proxy support: if a root CA is dropped in `certs/` (e.g. a TLS-inspecting
# egress proxy), trust it so cargo can reach crates.io. Harmless no-op when `certs/` has no *.crt.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY certs/ /tmp/extra-certs/
# Combine the public roots with any custom CA bundle (preserving every cert in a multi-cert file)
# so cargo trusts BOTH a direct crates.io certificate and a TLS-intercepting proxy's certificate.
# Works whether or not certs/ actually contains a *.crt.
RUN cat /etc/ssl/certs/ca-certificates.crt /tmp/extra-certs/*.crt > /etc/ssl/certs/ca-bundle-all.crt 2>/dev/null \
    || cp /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-bundle-all.crt
ENV CARGO_HTTP_CAINFO=/etc/ssl/certs/ca-bundle-all.crt
# Cache the dependency compile: build a stub main against the real manifest first.
COPY Cargo.toml build.rs ./
RUN mkdir -p src/bin && \
    echo 'fn main() {}' > src/bin/server.rs && \
    echo 'fn main() {}' > src/bin/desktop.rs && \
    echo '' > src/lib.rs && \
    cargo build --release --bin pdf-unlocker-server 2>/dev/null || true
# Now the real sources.
COPY src ./src
COPY assets ./assets
# Touch so cargo recompiles the (now real) crate, then build for real.
RUN touch src/lib.rs src/bin/server.rs && \
    cargo build --release --bin pdf-unlocker-server

# ── 3. Runtime ───────────────────────────────────────────────────────────────
FROM debian:bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends wget ca-certificates qpdf \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -r -u 10001 -m -d /app appuser \
    && mkdir -p /app/storage/uploads /app/storage/outputs \
    && chown -R appuser:appuser /app/storage

COPY --from=server /app/target/release/pdf-unlocker-server /app/pdf-unlocker-server
COPY --from=web /web/dist /app/web/dist
COPY config /app/config

ENV BIND_ADDR=0.0.0.0:5080 \
    STORAGE_DIR=/app/storage \
    WEB_DIR=/app/web/dist \
    CONFIG_DEFAULTS=/app/config/pdf-unlocker.config.json \
    RUST_LOG=info

EXPOSE 5080
USER appuser

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -qO- http://127.0.0.1:5080/api/health >/dev/null 2>&1 || exit 1

CMD ["/app/pdf-unlocker-server"]
