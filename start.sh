#!/usr/bin/env bash
# Run the Call Copilot stack from one terminal:
#   - Python pyannote diarization sidecar (if its venv exists)
#   - Node backend (Express + WebSocket)
#   - Vite dev server (React frontend)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
cd "$ROOT"

DIAR_DIR="$ROOT/server/diarization"
DIAR_PYTHON="$DIAR_DIR/.venv/bin/python"
DIAR_IMPORT_ERROR=""

# uv owns the sidecar's Python (3.14, from server/diarization/.python-version)
# and its venv. An unrelated activated venv would make uv warn and is never
# what we want here.
unset VIRTUAL_ENV UV_PROJECT_ENVIRONMENT

# Reject an old interpreter or stale packages without changing the environment.
# Invoke it directly rather than through `source activate`, which can hide a
# broken venv behind a pyenv shim.
diar_venv_is_healthy() {
  DIAR_IMPORT_ERROR=""
  if [[ ! -x "$DIAR_PYTHON" ]]; then
    DIAR_IMPORT_ERROR="venv python is missing or not executable"
    return 1
  fi
  if ! "$DIAR_PYTHON" -I -c 'import sys; sys.exit("%d.%d" % sys.version_info[:2] != sys.argv[1])' "$(cat "$DIAR_DIR/.python-version")"; then
    DIAR_IMPORT_ERROR="venv Python does not match .python-version"
    return 1
  fi
  if ! uv sync --check --locked --offline --no-python-downloads --no-cache --project "$DIAR_DIR" >/dev/null 2>&1; then
    DIAR_IMPORT_ERROR="cannot verify venv against uv.lock; check uv and rerun --install"
    return 1
  fi
  local err
  if ! err="$("$DIAR_PYTHON" -c "import numpy, fastapi, dotenv, pyannote.audio, parakeet_mlx" 2>&1)"; then
    DIAR_IMPORT_ERROR="$(printf '%s\n' "$err" | grep -E '^(ImportError|ModuleNotFoundError)' | tail -1 || true)"
    if [[ -z "$DIAR_IMPORT_ERROR" ]]; then
      DIAR_IMPORT_ERROR="$(printf '%s\n' "$err" | tail -1 || true)"
    fi
    return 1
  fi
  return 0
}

ENV_FILE="$ROOT/server/.env"
ENV_TEMPLATE="$ROOT/server/.env.example"

# Replace the `NAME=` line in a dotenv file. Values are validated by the
# caller, so they need no quoting in the dotenv file.
set_env_value() {
  local file="$1" name="$2"
  ENV_VALUE="$3" awk -v name="$name" '
    index($0, name "=") == 1 { print name "=" ENVIRON["ENV_VALUE"]; next }
    { print }
  ' "$file" > "$file.next"
  mv "$file.next" "$file"
}

# Create server/.env from the template on first install and, if a terminal
# is attached, offer to fill in API keys. Never touches an existing .env.
setup_server_env() {
  if [[ -f "$ENV_FILE" ]]; then
    echo "server/.env already exists; leaving it unchanged."
    return 0
  fi
  # Keep both the draft and any in-progress rewrite inside a private directory.
  ENV_TMP_DIR="$(mktemp -d "$ENV_FILE.XXXXXX")"
  trap 'rm -f "$ENV_TMP_DIR/draft" "$ENV_TMP_DIR/draft.next"; rmdir "$ENV_TMP_DIR"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  local tmp="$ENV_TMP_DIR/draft"
  (umask 077 && cat "$ENV_TEMPLATE" > "$tmp")

  if [[ -t 0 ]]; then
    echo ""
    echo "Creating server/.env. Every key is optional: without keys the app"
    echo "uses mock analysis and local transcription, and diarization stays off."
    echo "You can also enter keys later in the app's Keys dialog."
    local answer
    read -r -p "Add API keys to server/.env now? [y/N] " answer
    if [[ "$answer" =~ ^[Yy] ]]; then
      echo "Press Enter to skip a key. Input is hidden."
      local entry name label value
      for entry in \
        "HF_TOKEN|Hugging Face token (diarization; accept https://hf.co/pyannote/speaker-diarization-3.1 first)" \
        "DEEPGRAM_API_KEY|Deepgram API key (live transcription)" \
        "OPENAI_API_KEY|OpenAI API key (analysis)" \
        "ANTHROPIC_API_KEY|Anthropic API key (Claude models)" \
        "XAI_API_KEY|xAI API key (Grok)"; do
        name="${entry%%|*}"
        label="${entry#*|}"
        read -r -s -p "  $label: " value
        echo ""
        value="${value#"${value%%[![:space:]]*}"}"
        value="${value%"${value##*[![:space:]]}"}"
        if [[ -z "$value" ]]; then
          continue
        fi
        if [[ ! "$value" =~ ^[A-Za-z0-9._:-]+$ ]]; then
          echo "    Skipped $name: unexpected characters. Edit server/.env by hand to set it." >&2
          continue
        fi
        (umask 077 && set_env_value "$tmp" "$name" "$value")
        echo "    Saved $name."
      done
    fi
  else
    echo "No terminal attached; created server/.env from the template without keys."
  fi
  mv "$tmp" "$ENV_FILE"
  rmdir "$ENV_TMP_DIR"
  trap - EXIT HUP INT TERM
  echo "Wrote server/.env (readable only by you; gitignored)."
}

# Prints the offending process (if any) and the commands to inspect/kill it.
# Returns 1 if the port is occupied, 0 if free or unknown (lsof missing).
require_port_free() {
  local port="$1" label="$2"
  if ! command -v lsof >/dev/null 2>&1; then
    return 0
  fi
  local info
  info="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$info" ]]; then
    echo "" >&2
    echo "Port $port ($label) is already in use:" >&2
    echo "$info" >&2
    echo "" >&2
    echo "  Find it again:  lsof -nP -iTCP:$port -sTCP:LISTEN" >&2
    echo "  Kill it:        kill <PID>        (or: kill -9 <PID>)" >&2
    return 1
  fi
  return 0
}

if [[ "${1:-}" == "--install" || "${1:-}" == "-i" ]]; then
  setup_server_env
  if [[ ! -f client/.env ]]; then
    cp client/.env.example client/.env
  fi
  # Use the locked native binaries. A blanket rebuild can fetch Node headers
  # even when better-sqlite3 already includes the correct prebuild.
  for project in server client; do
    (cd "$project" && npm ci --ignore-scripts && npm rebuild esbuild --offline)
  done
  if ! command -v uv >/dev/null 2>&1; then
    echo "uv is required for the pyannote sidecar. Install it with 'brew install uv'" >&2
    echo "(or see https://docs.astral.sh/uv/), then re-run $0 --install." >&2
    exit 1
  fi
  echo ""
  echo "Syncing the pyannote sidecar's Python environment with uv..."
  # --locked: install exactly what uv.lock pins, and fail if pyproject.toml
  # changed without re-running `uv lock`. uv fetches Python 3.14 if needed and
  # rebuilds .venv if it was made with another interpreter.
  uv sync --locked --project "$DIAR_DIR"
  if ! diar_venv_is_healthy; then
    echo "Diarization venv failed validation after sync:" >&2
    echo "  ${DIAR_IMPORT_ERROR:-unknown import error}" >&2
    exit 1
  fi
fi

if [[ ! -d server/node_modules ]]; then
  echo "server/node_modules missing. Run: $0 --install" >&2
  exit 1
fi
if [[ ! -d client/node_modules ]]; then
  echo "client/node_modules missing. Run: $0 --install" >&2
  exit 1
fi

# Read only launcher settings. The backend and sidecar load their own keys.
# Parse dotenv as data, keeping exported values (including empty ones).
if [[ -f "$ENV_FILE" ]]; then
  launcher_setting() {
    (cd server && node -e '
      const values = require("dotenv").parse(require("node:fs").readFileSync(".env"));
      process.stdout.write(values[process.argv[1]] ?? "");
    ' "$1")
  }
  PORT="${PORT-$(launcher_setting PORT)}"
  CLIENT_PORT="${CLIENT_PORT-$(launcher_setting CLIENT_PORT)}"
  DIARIZATION_PORT="${DIARIZATION_PORT-$(launcher_setting DIARIZATION_PORT)}"
  OPEN_BROWSER="${OPEN_BROWSER-$(launcher_setting OPEN_BROWSER)}"
fi

DIAR_SHOULD_START=0
if [[ -d "$DIAR_DIR/.venv" ]] && diar_venv_is_healthy; then
  DIAR_SHOULD_START=1
fi

PORTS_OK=1
require_port_free "${PORT:-8878}" "backend (PORT)" || PORTS_OK=0
require_port_free "${CLIENT_PORT:-8877}" "client/vite (CLIENT_PORT)" || PORTS_OK=0
if [[ "$DIAR_SHOULD_START" -eq 1 ]]; then
  require_port_free "${DIARIZATION_PORT:-8879}" "diarization sidecar (DIARIZATION_PORT)" || PORTS_OK=0
fi
if [[ "$PORTS_OK" -eq 0 ]]; then
  echo "" >&2
  echo "Refusing to start: free the port(s) above, or override PORT/CLIENT_PORT/DIARIZATION_PORT in server/.env, then re-run $0." >&2
  exit 1
fi

SERVER_PID=""
CLIENT_PID=""
DIAR_PID=""
OPEN_PID=""

cleanup() {
  for pid in "$SERVER_PID" "$CLIENT_PID" "$DIAR_PID" "$OPEN_PID"; do
    if [[ -n "$pid" ]]; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}

trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

# 1. Python diarization sidecar (optional)
if [[ "$DIAR_SHOULD_START" -eq 1 ]]; then
  (
    cd server/diarization
    exec "$DIAR_PYTHON" service.py
  ) &
  DIAR_PID=$!
  echo "Pyannote diarization sidecar starting (PID $DIAR_PID, http://0.0.0.0:${DIARIZATION_PORT:-8879})"
elif [[ ! -d "$DIAR_DIR/.venv" ]]; then
  echo "Pyannote sidecar venv not found at server/diarization/.venv"
  echo "  Diarization will be disabled. Run: $0 --install  to set it up."
else
  echo "Pyannote sidecar venv at server/diarization/.venv failed validation:"
  echo "  ${DIAR_IMPORT_ERROR:-unknown import error}"
  echo "  Diarization will be disabled. Run: $0 --install  to resync it with uv."
fi

# 2. Node backend
( cd server && export COPILOT_LAUNCHER_PID="$$" COPILOT_SIDECAR_PID="$DIAR_PID" && exec npm run dev ) &
SERVER_PID=$!

# 3. Vite frontend.
# Vite treats PORT as its own listen port. server/.env PORT is the backend,
# so drop it in this process and pass it as BACKEND_PORT for the proxy.
(
  cd client
  backend_port="${PORT:-8878}"
  client_port="${CLIENT_PORT:-8877}"
  unset PORT
  export BACKEND_PORT="$backend_port"
  export CLIENT_PORT="$client_port"
  exec npm run dev
) &
CLIENT_PID=$!

echo ""
echo "Call Copilot:"
echo "  server PID $SERVER_PID  ->  http://0.0.0.0:${PORT:-8878}"
echo "  client PID $CLIENT_PID  ->  http://0.0.0.0:${CLIENT_PORT:-8877}"
if [[ -n "$DIAR_PID" ]]; then
  echo "  diar   PID $DIAR_PID   ->  http://0.0.0.0:${DIARIZATION_PORT:-8879}"
fi
echo ""
echo "Press Ctrl+C to stop."
echo ""

if [[ "${OPEN_BROWSER:-1}" != "0" ]] && command -v open >/dev/null 2>&1; then
  (
    app_url="http://localhost:${CLIENT_PORT:-8877}"
    api_url="http://localhost:${PORT:-8878}/health"
    for _ in {1..60}; do
      if curl -s -o /dev/null --max-time 5 "$app_url" &&
         curl -s -o /dev/null --max-time 5 "$api_url"; then
        open "$app_url"
        exit 0
      fi
      sleep 0.5
    done
    echo "Browser not opened: servers were not ready in time. Visit $app_url" >&2
  ) &
  OPEN_PID=$!
fi

while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$CLIENT_PID" 2>/dev/null; do
  sleep 0.3
done
cleanup
