# syntax=docker/dockerfile:1

# Node.js 24 (Krypton), exact 24.24.0, pinned by the multi-arch index digest.
# The same pin NerdGram1337 uses. Digest checked 2026-12-18 against
# node:24.24.0-bookworm-slim. Bump it with the Dependabot docker entry.
ARG TARGETARCH
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

# Dependency install scripts never run, here or anywhere else (see .npmrc).
# ssh2 then uses its pure-JavaScript crypto, and its optional native
# cpu-features add-on is not built. Every package NerdPoll needs at runtime is
# plain JavaScript.

# Production dependencies only. The runtime image copies this tree, not the
# build stage's devDependencies.
FROM ${NODE_IMAGE} AS server-deps
WORKDIR /src
ENV npm_config_ignore_scripts=true \
    npm_config_fund=false \
    npm_config_audit=false \
    npm_config_update_notifier=false
COPY server/package.json server/package-lock.json server/.npmrc server/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --prefix server

# Client and server builds. TypeScript, Vite, and the test tools stay here.
FROM ${NODE_IMAGE} AS build
WORKDIR /src
ENV npm_config_ignore_scripts=true \
    npm_config_fund=false \
    npm_config_audit=false \
    npm_config_update_notifier=false
COPY package.json .npmrc ./
COPY client/package.json client/package-lock.json client/.npmrc client/
COPY server/package.json server/package-lock.json server/.npmrc server/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --prefix client && npm ci --prefix server
COPY client client
COPY server server
# The guides behind the Docs button. Vite builds them into the interface.
COPY docs docs
COPY README.md CHANGELOG.md SECURITY.md ./
RUN npm run build --prefix client \
 && npm run build --prefix server

# What the polling agent for network devices runs on (docs/agent.md): Node.js
# for x86-64 and the libraries it loads, whatever this image is built for.
# Nothing runs in this stage, so it needs no emulation. The list is
# RUNTIME_FILES in server/src/agent/package.ts; agentPackage.test.ts compares them.
FROM --platform=linux/amd64 ${NODE_IMAGE} AS agent-node
FROM scratch AS agent-runtime
COPY --from=agent-node /bin/dash /bin/
COPY --from=agent-node \
  /lib/x86_64-linux-gnu/libc.so.6 \
  /lib/x86_64-linux-gnu/libdl.so.2 \
  /lib/x86_64-linux-gnu/libgcc_s.so.1 \
  /lib/x86_64-linux-gnu/libm.so.6 \
  /lib/x86_64-linux-gnu/libnss_dns.so.2 \
  /lib/x86_64-linux-gnu/libnss_files.so.2 \
  /lib/x86_64-linux-gnu/libpthread.so.0 \
  /lib/x86_64-linux-gnu/libresolv.so.2 \
  /lib/x86_64-linux-gnu/
COPY --from=agent-node /lib64/ld-linux-x86-64.so.2 /lib64/
COPY --from=agent-node /usr/lib/x86_64-linux-gnu/libstdc++.so.6 /usr/lib/x86_64-linux-gnu/
COPY --from=agent-node /usr/local/LICENSE /usr/local/
COPY --from=agent-node /usr/local/bin/node /usr/local/bin/
COPY --from=agent-node /usr/share/doc/libc6/copyright /usr/share/doc/libc6/
COPY --from=agent-node /usr/share/doc/libstdc++6/copyright /usr/share/doc/libstdc++6/
COPY --from=agent-node /usr/share/doc/dash/copyright /usr/share/doc/dash/

# The x86-64 image is that runtime itself. Only the image for ARM carries it.
FROM scratch AS agent-for-amd64
FROM agent-runtime AS agent-for-arm64
FROM agent-for-${TARGETARCH} AS agent-files

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

# No apt packages. NerdPoll starts no child processes (ssh2 is pure JavaScript),
# so there is nothing for an init to reap, and Node handles SIGTERM itself:
# the server stops the scheduler, cancels running scans, and closes the
# database. Node carries its own CA store for HTTPS to NerdGram.

# The process runs as uid 1001. /data holds the database, the secret key (unless
# NERDPOLL_SECRET_KEY is set), and the one-time initial admin password file.
RUN groupadd --gid 1001 nerdpoll \
 && useradd --uid 1001 --gid 1001 --home-dir /tmp --no-create-home --shell /usr/sbin/nologin nerdpoll \
 && mkdir -p /data \
 && chown 1001:1001 /data \
 && chmod 700 /data

# Layout matches REPO_ROOT (server/dist -> /app): package.json for the version,
# client/dist for the UI.
COPY --link --from=server-deps /src/server/node_modules /app/server/node_modules
COPY --link --from=build /src/server/package.json /app/server/package.json
COPY --link --from=build /src/server/dist /app/server/dist
COPY --link --from=build /src/client/dist /app/client/dist
COPY --link --from=build /src/package.json /app/package.json
COPY --link LICENSE /app/LICENSE

# The process can read the application. It cannot change it.
RUN chmod -R a-w /app \
 && chmod -R a+rX /app

# Last, so the step above does not store it a second time. Root owns it.
COPY --link --from=agent-files / /app/agent-runtime/

ARG NERDPOLL_COMMIT=
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8790 \
    NERDPOLL_DATA_DIR=/data \
    NERDPOLL_INSTALL=docker \
    NERDPOLL_COMMIT=${NERDPOLL_COMMIT} \
    HOME=/tmp \
    TMPDIR=/tmp

LABEL org.opencontainers.image.title="NerdPoll1337" \
      org.opencontainers.image.description="Network discovery and polling engine for the NetworkNerd1337 ecosystem" \
      org.opencontainers.image.licenses="LicenseRef-MITNC-1.1" \
      org.opencontainers.image.url="https://github.com/NetworkNerd1337/nerdpoll1337" \
      org.opencontainers.image.source="https://github.com/NetworkNerd1337/nerdpoll1337" \
      org.opencontainers.image.revision="${NERDPOLL_COMMIT}"

USER nerdpoll
EXPOSE 8790
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "server/dist/cli/health.js"]

# node:sqlite still prints an experimental notice in Node 24.
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "server/dist/index.js"]
