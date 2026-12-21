#!/usr/bin/env bash
set -euo pipefail

# Parse a literal .env.deploy value without shell expansion: trim whitespace,
# tolerate CRLF, strip matching surrounding quotes or an unquoted trailing
# " # comment".
parse_env_value() {
  local value="$1"
  value="${value%$'\r'}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  if [[ ${#value} -ge 1 && ( "${value:0:1}" == '"' || "${value:0:1}" == "'" ) ]]; then
    local quote="${value:0:1}"
    local rest="${value:1}"
    if [[ "$rest" == *"$quote"* ]]; then
      value="${rest%%"$quote"*}"
    fi
  else
    value="${value%%[[:blank:]]#*}"
    value="${value%"${value##*[![:space:]]}"}"
  fi
  printf '%s' "$value"
}

# Load optional local defaults without overriding values supplied by the caller
# (for example kpin). Only the deploy-default allowlist is read: daily-secret
# selectors and arbitrary/internal variables are ignored, so prod mounts its
# Secret Manager value and dev injects the current secret via kpin.
if [[ -f .env.deploy ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" =~ ^[[:space:]]*# ]]; then
      continue
    fi
    if [[ "$line" != *=* ]]; then
      continue
    fi
    key="${line%%=*}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    case "$key" in
      PROJECT_ID | REGION | SERVICE | SERVICE_ACCOUNT | AWAIT_ARCADE_GITHUB_CLIENT_ID | AWAIT_ARCADE_REQUIRE_AUTH | AWAIT_ARCADE_DAILY_FEATURED)
        ;;
      *)
        continue
        ;;
    esac
    if [[ -z "${!key+x}" ]]; then
      export "$key=$(parse_env_value "${line#*=}")"
    fi
  done < .env.deploy
fi

PROJECT_ID="${PROJECT_ID:?set PROJECT_ID to await-arcade or await-arcade-dev}"
REGION="${REGION:-northamerica-northeast1}"
SERVICE="${SERVICE:-await-arcade-api}"
SERVICE_ACCOUNT="${SERVICE_ACCOUNT:-arcade-api@${PROJECT_ID}.iam.gserviceaccount.com}"
DAILY_SECRET_NAME="${AWAIT_ARCADE_DAILY_SECRET_NAME:-}"
DAILY_SECRET_LITERAL="${AWAIT_ARCADE_DAILY_SECRET:-}"

if [[ -n "$DAILY_SECRET_NAME" && -n "$DAILY_SECRET_LITERAL" ]]; then
  echo "error: set either AWAIT_ARCADE_DAILY_SECRET_NAME or AWAIT_ARCADE_DAILY_SECRET, not both" >&2
  exit 1
fi
if [[ "$PROJECT_ID" == "await-arcade" ]]; then
  if [[ -n "$DAILY_SECRET_LITERAL" ]]; then
    echo "error: prod deploy rejects literal AWAIT_ARCADE_DAILY_SECRET; unset it and use AWAIT_ARCADE_DAILY_SECRET_NAME=await-arcade-daily-secret" >&2
    exit 1
  fi
  if [[ -z "$DAILY_SECRET_NAME" ]]; then
    echo "error: prod deploy requires AWAIT_ARCADE_DAILY_SECRET_NAME=await-arcade-daily-secret" >&2
    exit 1
  fi
fi

ENV_VARS="AWAIT_ARCADE_PROJECT_ID=${PROJECT_ID},GOOGLE_CLOUD_PROJECT=${PROJECT_ID}"
if [[ -n "${AWAIT_ARCADE_GITHUB_CLIENT_ID:-}" ]]; then
  ENV_VARS+=",AWAIT_ARCADE_GITHUB_CLIENT_ID=${AWAIT_ARCADE_GITHUB_CLIENT_ID}"
fi
if [[ -n "${AWAIT_ARCADE_REQUIRE_AUTH:-}" ]]; then
  ENV_VARS+=",AWAIT_ARCADE_REQUIRE_AUTH=${AWAIT_ARCADE_REQUIRE_AUTH}"
fi
SECRET_REF=""
if [[ -n "$DAILY_SECRET_NAME" ]]; then
  if [[ ! "$DAILY_SECRET_NAME" =~ ^[A-Za-z0-9_-]+$ ]]; then
    echo "error: AWAIT_ARCADE_DAILY_SECRET_NAME must be a Secret Manager secret name without a version" >&2
    exit 1
  fi
  SECRET_REF="${DAILY_SECRET_NAME}:latest"
elif [[ -n "$DAILY_SECRET_LITERAL" ]]; then
  ENV_VARS+=",AWAIT_ARCADE_DAILY_SECRET=${DAILY_SECRET_LITERAL}"
else
  echo "error: set AWAIT_ARCADE_DAILY_SECRET_NAME (prod Secret Manager) or AWAIT_ARCADE_DAILY_SECRET (dev, usually injected by kpin)" >&2
  exit 1
fi
if [[ -n "${AWAIT_ARCADE_DAILY_FEATURED:-}" ]]; then
  ENV_VARS+=",AWAIT_ARCADE_DAILY_FEATURED=${AWAIT_ARCADE_DAILY_FEATURED}"
fi

DEPLOY_ARGS=(
  gcloud run deploy "$SERVICE"
  --source .
  --project "$PROJECT_ID"
  --region "$REGION"
  --service-account "$SERVICE_ACCOUNT"
  --allow-unauthenticated
  --max-instances 2
  --min-instances 0
  --memory 256Mi
  --cpu 1
  --set-env-vars "$ENV_VARS"
)
if [[ -n "$SECRET_REF" ]]; then
  DEPLOY_ARGS+=(--set-secrets "AWAIT_ARCADE_DAILY_SECRET=${SECRET_REF}")
fi
"${DEPLOY_ARGS[@]}"
