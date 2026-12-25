FROM node:22-trixie-slim AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend ./
RUN npm run build

FROM rust:1-slim-trixie AS backend
WORKDIR /src/backend
COPY backend/Cargo.toml backend/Cargo.lock ./
# Build the dependencies alone so they stay cached until Cargo.lock changes.
RUN mkdir src && echo 'fn main() {}' > src/main.rs && touch src/lib.rs \
    && cargo build --release --locked && rm -r src
COPY backend ./
COPY --from=frontend /src/frontend/dist /src/frontend/dist
RUN touch src/main.rs src/lib.rs && cargo build --release --locked

FROM debian:trixie-slim
# pg_dump and pg_restore, for backups. The version matches the database image.
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client-17 \
    && rm -rf /var/lib/apt/lists/* && install -d -o 10001 -g 10001 -m 700 /backups
COPY --from=backend /src/backend/target/release/infraplot /usr/local/bin/infraplot
USER 10001:10001
ENV INFRAPLOT_LISTEN=0.0.0.0:8200
EXPOSE 8200
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["infraplot", "healthcheck"]
ENTRYPOINT ["infraplot"]
CMD ["serve"]
