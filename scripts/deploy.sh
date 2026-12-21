#!/bin/bash
set -euo pipefail

# Expects CI_REGISTRY_IMAGE, exported by the CI deploy step. The server must
# already be logged in to the registry.
IMAGE="${CI_REGISTRY_IMAGE:?CI_REGISTRY_IMAGE is required}:latest"
CONTAINER="paddle-testing"
ENV_FILE="$HOME/paddle-testing/.env"
HOST_PORT="${HOST_PORT:-3002}"

# "|| true" lets the first deploy pass when there is no container/image yet.
docker stop "$CONTAINER" || true
docker rm "$CONTAINER" || true
docker rmi "$IMAGE" || true
# The env file is optional: without PADDLE_* vars only the /tester page works.
ENV_ARGS=()
[ -f "$ENV_FILE" ] && ENV_ARGS=(--env-file "$ENV_FILE")
# -e PORT overrides any PORT in the env file so it matches the published port.
# Named volumes keep the SQLite db and webhook JSON files across deploys.
docker run -d --name "$CONTAINER" -p "$HOST_PORT:3000" --network=hana --restart=always \
  ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} -e PORT=3000 \
  -v paddle-testing-data:/app/data \
  -v paddle-testing-webhooks:/app/webhooks \
  "$IMAGE"
