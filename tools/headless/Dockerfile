FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-cjk fonts-liberation tini && apt-get clean
WORKDIR /opt/handnote
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && npm cache clean --force
COPY dist/ ./dist/
ENV HANDNOTE_CHROMIUM=/usr/bin/chromium HOME=/tmp HANDNOTE_BACKUP_DIR=/state
USER node
ENTRYPOINT ["/usr/bin/tini", "--", "node", "dist/server.js", "--vault", "/vault"]
