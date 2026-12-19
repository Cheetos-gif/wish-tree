# Development images for the offline stack (compose.yaml). Nothing here is used in production:
# the deployed stack is built by CDK and Amplify. No stage copies the root .env or AWS settings
# (.dockerignore keeps them out of the build context).
#
# Every base image is pinned by its multi-architecture manifest-index digest (linux/amd64 and
# linux/arm64). Application processes run as UID/GID 1000.

# Node 22 and the pinned pnpm.
FROM node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS node-tools
RUN npm install --global --no-fund --no-audit pnpm@11.28.6 && npm cache clean --force

# The workspace's locked dependencies. Manifests come first so a source edit keeps this layer.
FROM node-tools AS node-deps
WORKDIR /workspace
RUN chown node:node /workspace
USER node
COPY --chown=1000:1000 package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=1000:1000 shared/package.json shared/
COPY --chown=1000:1000 backend/package.json backend/
COPY --chown=1000:1000 frontend/package.json frontend/
COPY --chown=1000:1000 infra/package.json infra/
RUN pnpm install --frozen-lockfile && pnpm store prune
COPY --chown=1000:1000 tsconfig.base.json ./
COPY --chown=1000:1000 shared/tsconfig.json shared/

# Go, the downloaded modules and Air. No credential files.
FROM golang:1.26.4-bookworm@sha256:b305420a68d0f229d91eb3b3ed9e519fcf2cf5461da4bef997bf927e8c0bfd2b AS go-tools
RUN groupadd --gid 1000 wish \
    && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin wish \
    && install -d -o 1000 -g 1000 /workspace /workspace/backend
ENV GOPATH=/home/wish/go \
    GOCACHE=/home/wish/.cache/go-build \
    GOTOOLCHAIN=local \
    GOFLAGS=-mod=readonly \
    PATH=/home/wish/go/bin:/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER wish
WORKDIR /workspace/backend
COPY --chown=1000:1000 backend/go.mod backend/go.sum ./
RUN go mod download && go install github.com/air-verse/air@v1.67.7

# Compiles the local API once: the fixed healthcheck/init binary, and a warm GOCACHE for Air.
FROM go-tools AS backend-bin
COPY --chown=1000:1000 backend/ /workspace/backend/
RUN CGO_ENABLED=0 go build -trimpath -o /home/wish/bin/wish-tree-local ./cmd/devserver
USER root
RUN install -m 0755 /home/wish/bin/wish-tree-local /usr/local/bin/wish-tree-local \
    && install -d -m 0700 -o 1000 -g 1000 /var/lib/wish-tree
USER wish

# Vite dev server. frontend/src and shared/src are bind-mounted read-only by compose.yaml.
# Configs are copied (owned by UID 1000) because Vite writes a temporary module beside
# vite.config.ts; changing them needs `make up` to rebuild. vite.sw.ts is the service
# worker plugin that vite.config.ts imports.
FROM node-deps AS web-dev
COPY --chown=1000:1000 frontend/index.html frontend/tsconfig.json frontend/vite.config.ts \
    frontend/vite.sw.ts frontend/postcss.config.js frontend/tailwind.config.js frontend/
COPY --chown=1000:1000 docker/local/ docker/local/
COPY --chown=1000:1000 shared/src/ shared/src/
COPY --chown=1000:1000 frontend/src/ frontend/src/
WORKDIR /workspace/frontend
EXPOSE 5173
CMD ["pnpm", "exec", "vite", "--mode", "offline"]

# The local API under Air: rebuilds to /tmp when a .go file or openapi.yaml changes.
FROM backend-bin AS api-dev
COPY --chown=1000:1000 openapi/ /workspace/openapi/
COPY --chown=1000:1000 docker/local/ /workspace/docker/local/
WORKDIR /workspace
EXPOSE 8080
CMD ["air", "-c", "/workspace/docker/local/air.toml"]

# Waits for the emulators, creates missing resources and inserts missing fixtures, then exits.
FROM node-tools AS local-init
COPY --from=backend-bin /usr/local/bin/wish-tree-local /usr/local/bin/wish-tree-local
RUN install -d -o 1000 -g 1000 /workspace \
    && install -d -m 0700 -o 1000 -g 1000 /var/lib/wish-tree
WORKDIR /workspace
COPY --chown=1000:1000 package.json ./
COPY --chown=1000:1000 docker/local/ docker/local/
COPY --chown=1000:1000 scripts/process.mjs scripts/local-init.mjs scripts/demo-wishes.mjs \
    scripts/demo-ngos.json scripts/
COPY --chown=1000:1000 scripts/demo-images/ scripts/demo-images/
USER node
CMD ["node", "scripts/local-init.mjs", "init"]

# DynamoDB Local with its data on the persistent volume at /data.
FROM amazon/dynamodb-local:3.3.0@sha256:d89f8fcc6b1a39cb35976c248ed42a28c66ae00dc043099210f5571e42648ab4 AS dynamodb-dev
USER root
RUN mkdir -p /data && chown dynamodblocal /data
USER dynamodblocal
CMD ["-jar", "DynamoDBLocal.jar", "-sharedDb", "-dbPath", "/data"]

# Everything `make check` needs: Node, Go, GCC (race detector), Git and golangci-lint.
FROM go-tools AS checks-base
USER root
COPY --from=node-tools /usr/local/bin/ /usr/local/bin/
COPY --from=node-tools /usr/local/lib/node_modules/ /usr/local/lib/node_modules/
COPY --from=node-tools /usr/local/include/node/ /usr/local/include/node/
USER wish
RUN go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0
WORKDIR /workspace
COPY --chown=1000:1000 package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=1000:1000 shared/package.json shared/
COPY --chown=1000:1000 backend/package.json backend/
COPY --chown=1000:1000 frontend/package.json frontend/
COPY --chown=1000:1000 infra/package.json infra/
RUN pnpm install --frozen-lockfile && pnpm store prune

# The locked Playwright Chromium and its Linux libraries, for the frontend browser tests.
FROM checks-base AS checks
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN pnpm --dir frontend exec playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*
USER wish
COPY --chown=1000:1000 . /workspace/
ENV CDK_DISABLE_VERSION_CHECK=true \
    AWS_CONFIG_FILE=/dev/null \
    AWS_SHARED_CREDENTIALS_FILE=/dev/null
CMD ["sh", "-c", "pnpm check && pnpm --filter @wish-tree/infra synth:check"]
