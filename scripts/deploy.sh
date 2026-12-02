#!/usr/bin/env bash
# Build the bot image and recreate the container on the self-hosted runner.
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_TARGET="${PWD}/.env"
DEFAULT_ENV_FILE="/opt/discord-manager-bot/.env"
CLEAN_ENV=0

cleanup() {
  if [[ "${CLEAN_ENV}" == "1" && -n "${GITHUB_ACTIONS:-}" ]]; then
    rm -f "$ENV_TARGET"
  fi
}
trap cleanup EXIT

copy_env() {
  local src="$1"
  cp "$src" "$ENV_TARGET"
  chmod 600 "$ENV_TARGET"
  CLEAN_ENV=1
  echo "Using env file: ${src}"
}

reject_unsafe_value() {
  local key="$1"
  local value="$2"
  if [[ "$value" == *$'\n'* || "$value" == *$'\r'* || "$value" == *'"'* || "$value" == *'\'* ]]; then
    echo "${key} contains a quote, backslash, or newline. Put that setting in ${DEFAULT_ENV_FILE} instead." >&2
    exit 1
  fi
}

quote_env() {
  printf '"%s"' "$1"
}

write_secret_env() {
  if [[ -z "${DISCORD_TOKEN:-}" ]]; then
    echo "DISCORD_TOKEN is empty. Create ${DEFAULT_ENV_FILE} or set the GitHub Actions secret." >&2
    exit 1
  fi
  if [[ -z "${DISCORD_GUILD_ID:-}" ]]; then
    echo "DISCORD_GUILD_ID is empty. Create ${DEFAULT_ENV_FILE} or set the GitHub Actions secret." >&2
    exit 1
  fi
  if [[ -z "${CHANNEL_IMAGE:-}${CHANNEL_VIDEO:-}${CHANNEL_LINK:-}${CHANNEL_FILE:-}${CHANNEL_TEXT:-}" ]]; then
    echo "Set at least one CHANNEL_IMAGE, CHANNEL_VIDEO, CHANNEL_LINK, CHANNEL_FILE, or CHANNEL_TEXT secret." >&2
    exit 1
  fi
  local key
  for key in DISCORD_TOKEN DISCORD_GUILD_ID CHANNEL_IMAGE CHANNEL_VIDEO CHANNEL_LINK CHANNEL_FILE CHANNEL_TEXT SOURCE_CHANNELS DELETE_ORIGINAL ROUTE_PLAIN_TEXT EMBED_WAIT_MS LOG_LEVEL; do
    reject_unsafe_value "$key" "${!key:-}"
  done
  umask 077
  {
    printf 'DISCORD_TOKEN=%s\n' "$(quote_env "${DISCORD_TOKEN}")"
    printf 'DISCORD_GUILD_ID=%s\n' "$(quote_env "${DISCORD_GUILD_ID}")"
    printf 'CHANNEL_IMAGE=%s\n' "$(quote_env "${CHANNEL_IMAGE:-}")"
    printf 'CHANNEL_VIDEO=%s\n' "$(quote_env "${CHANNEL_VIDEO:-}")"
    printf 'CHANNEL_LINK=%s\n' "$(quote_env "${CHANNEL_LINK:-}")"
    printf 'CHANNEL_FILE=%s\n' "$(quote_env "${CHANNEL_FILE:-}")"
    printf 'CHANNEL_TEXT=%s\n' "$(quote_env "${CHANNEL_TEXT:-}")"
    printf 'SOURCE_CHANNELS=%s\n' "$(quote_env "${SOURCE_CHANNELS:-}")"
    printf 'DELETE_ORIGINAL=%s\n' "$(quote_env "${DELETE_ORIGINAL:-}")"
    printf 'ROUTE_PLAIN_TEXT=%s\n' "$(quote_env "${ROUTE_PLAIN_TEXT:-}")"
    printf 'EMBED_WAIT_MS=%s\n' "$(quote_env "${EMBED_WAIT_MS:-}")"
    printf 'LOG_LEVEL=%s\n' "$(quote_env "${LOG_LEVEL:-}")"
  } > "$ENV_TARGET"
  chmod 600 "$ENV_TARGET"
  CLEAN_ENV=1
  echo "Wrote .env from GitHub Actions secrets."
}

raw_value() {
  local key="$1"
  local line value first last
  line=$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "$ENV_TARGET" | tail -n 1 || true)
  value="${line#*=}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  if [[ ${#value} -ge 2 ]]; then
    first="${value:0:1}"
    last="${value: -1}"
    if [[ "$first" == "$last" && ( "$first" == '"' || "$first" == "'" ) ]]; then
      value="${value:1}"
      value="${value%?}"
    fi
  fi
  printf '%s' "$value"
}

require_nonempty() {
  local key="$1"
  if [[ -z "$(raw_value "$key")" ]]; then
    echo "${key} is missing or empty in the env file." >&2
    exit 1
  fi
}

if [[ -n "${SERVER_ENV_FILE:-}" ]]; then
  if [[ ! -f "$SERVER_ENV_FILE" ]]; then
    echo "SERVER_ENV_FILE does not exist: ${SERVER_ENV_FILE}" >&2
    exit 1
  fi
  copy_env "$SERVER_ENV_FILE"
elif [[ -f "$DEFAULT_ENV_FILE" ]]; then
  copy_env "$DEFAULT_ENV_FILE"
else
  write_secret_env
fi

require_nonempty DISCORD_TOKEN
require_nonempty DISCORD_GUILD_ID

destination_found=0
for key in CHANNEL_IMAGE CHANNEL_VIDEO CHANNEL_LINK CHANNEL_FILE CHANNEL_TEXT; do
  if [[ -n "$(raw_value "$key")" ]]; then
    destination_found=1
  fi
done
if [[ "$destination_found" -ne 1 ]]; then
  echo "Set at least one of CHANNEL_IMAGE, CHANNEL_VIDEO, CHANNEL_LINK, CHANNEL_FILE, CHANNEL_TEXT." >&2
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  compose=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  compose=(docker-compose)
else
  echo "Docker Compose is not installed. Install the Docker Compose plugin." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Cannot talk to Docker. Install Docker and add the runner user to the docker group, then restart the runner service." >&2
  exit 1
fi

echo "Building and recreating discord-manager-bot"
"${compose[@]}" -p discord-manager-bot up -d --build --force-recreate --remove-orphans
"${compose[@]}" -p discord-manager-bot ps
docker image prune -f >/dev/null
echo "Deploy finished"
