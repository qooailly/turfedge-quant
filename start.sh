#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -d "frontend/dist" ]; then
  echo "[TurfEdge] Building frontend bundle..."
  (cd frontend && npm install && npm run build)
fi

export TURFEDGE_ADMIN_TOKEN="${TURFEDGE_ADMIN_TOKEN:-turfedge-local-admin}"
echo "[TurfEdge] Starting FastAPI + SPA on http://127.0.0.1:8000"
echo "[TurfEdge] Admin token for sync/lock/settle: ${TURFEDGE_ADMIN_TOKEN}"
exec python3 -m uvicorn backend.api:app --host 0.0.0.0 --port 8000
