FROM rust:1.99-bookworm AS builder

WORKDIR /build
COPY Cargo.toml Cargo.toml
COPY migrations migrations
COPY src src

RUN cargo build --release

FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        libgomp1 \
        libssl3 \
        libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /build/target/release/broadsheet-api /usr/local/bin/broadsheet-api

ENV BIND_ADDR=0.0.0.0:8080
ENV RUST_LOG=broadsheet_api=info,tower_http=info

EXPOSE 8080

CMD ["broadsheet-api", "serve"]
