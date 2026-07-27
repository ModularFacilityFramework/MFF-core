#!/usr/bin/env bash
# First-time developer bootstrap for MFF-core. Run via `npm run dev:setup` from the repo root.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=========================================="
echo "MFF-core developer setup"
echo "=========================================="

if [ -f .nvmrc ]; then
  REQUIRED_NODE_MAJOR="$(cat .nvmrc | tr -d '[:space:]')"
  CURRENT_NODE_MAJOR="$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/')"
  if [ "$CURRENT_NODE_MAJOR" != "$REQUIRED_NODE_MAJOR" ]; then
    echo "WARNING: this repo targets Node ${REQUIRED_NODE_MAJOR} (.nvmrc), but 'node' on PATH is $(node -v 2>/dev/null || echo 'not found')."
    echo "  If you use nvm: run 'nvm install && nvm use' in a shell with nvm loaded, then re-run this script."
  fi
fi

echo "Node version: $(node -v 2>/dev/null || echo 'not found')"

echo ""
echo "Installing root tooling (Husky, lint-staged, ESLint, Prettier)..."
npm install

echo ""
echo "Installing backend dependencies..."
npm --prefix App_backend install

echo ""
echo "Installing frontend dependencies..."
npm --prefix App_frontend install

echo ""
echo "Initializing pre-commit hook (Husky)..."
npm run prepare

echo ""
if [ ! -f App_backend/.env ]; then
  echo "Copying App_backend/.env.example -> App_backend/.env (edit this before starting the server)"
  cp App_backend/.env.example App_backend/.env
else
  echo "App_backend/.env already exists, leaving it untouched."
fi

echo ""
echo "=========================================="
echo "Setup complete."
echo "Next steps:"
echo "  1. Edit App_backend/.env with your database, JWT, and encryption settings"
echo "     (there is only one .env in the whole app — the frontend has none, it"
echo "     fetches its runtime config from the backend's /api/config at startup)"
echo "  2. cd App_backend/install && node setup-database.js && node create-admin-user.js"
echo "  3. cd App_backend && npm start   (in one terminal)"
echo "     cd App_frontend && npm start  (in another terminal)"
echo "=========================================="
