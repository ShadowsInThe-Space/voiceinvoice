#!/bin/sh
# Run from a Linux x64 build host with Debian/OpenSSL 3 and an installed workspace.
set -eu
cd "$(dirname "$0")/../../.."
pnpm --filter @voiceinvoice/desktop exec prisma generate
pnpm --filter '@voiceinvoice/mcp-server...' run build
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
mkdir -p "$context/apps/mcp-server/dist"
pnpm --filter @voiceinvoice/mcp-server exec esbuild dist/index.js --bundle --platform=node --target=node22 \
  --format=esm --external:../../desktop/src/generated/prisma/index.js \
  --banner:js='import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' \
  --outfile="$context/apps/mcp-server/dist/index.mjs"
client=apps/desktop/src/generated/prisma
mkdir -p "$context/$client/runtime"
for part in package.json index.js runtime/library.js schema.prisma libquery_engine-debian-openssl-3.0.x.so.node; do
  cp "$client/$part" "$context/$client/$part"
done
chmod -R a+rX "$context/apps"
cp apps/mcp-server/Dockerfile "$context/"
cd "$context"
docker build --tag "${1:-voiceinvoice-mcp:local}" .
