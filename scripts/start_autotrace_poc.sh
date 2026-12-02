#!/usr/bin/env bash
# Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
# or more contributor license agreements. Licensed under the Elastic License 2.0.
set -eu
umask 077

# Host instrumentation can emit process warnings that terminate Kibana build tools.
# Cover both injector-based launches and Node shells that already preload the SDK.
export OTEL_INJECTOR_DISABLED=true
export OTEL_SDK_DISABLED=true
# Kibana's monitoring collection reads OTLP destinations even with SDK injection disabled.
for otlp_option in ${!OTEL_EXPORTER_OTLP_@}; do
  unset "$otlp_option"
done

repo=$(cd "$(dirname "$0")/.." && pwd)
state=${AUTOTRACE_STATE_DIR:-"${XDG_STATE_HOME:-$HOME/.local/state}/kibana-autotrace-poc"}
start_local=${START_LOCAL_SCRIPT:-"$repo/../start-local/start-local.sh"}
mkdir -p "$state"
cd "$state"
if [[ ! -f "$start_local" && -z ${START_LOCAL_SCRIPT:-} ]]; then
  revision=1c0992fbdb675fbb3c23f575f2d73f3a6c5e96c4
  start_local="$state/start-local-$revision.sh"
  if [[ ! -f "$start_local" ]]; then
    (
      download=$(mktemp "$state/.start-local.XXXXXXXX")
      trap 'rm -f -- "$download"' EXIT
      curl -fsSL --retry 3 "https://raw.githubusercontent.com/elastic/start-local/$revision/start-local.sh" -o "$download"
      echo "13bcea1207aa2b2cf7a184a9d02ab9ca41fed9d9e6d2474f7ce8a5011f2770c9  $download" | sha256sum --check -
      mv "$download" "$start_local"
    )
  fi
fi
if [[ ! -r "$start_local" ]]; then
  echo "Cannot read the start-local script at $start_local" >&2
  exit 1
fi
compose=(docker compose -p kibana-autotrace-poc -f docker-compose.yml -f autotrace.yml)
# Load the checked-out start-local generators without installing its stock Kibana.
source <(sed -e 's/\r$//' -e '/^# Trap ctrl-c/,$d' "$start_local")
export ES_LOCAL_DIR=autotrace-poc
agent_version=${AUTOTRACE_AGENT_VERSION:-9.5.4}
parse_args --edot -v "$agent_version"
startup
if [[ ! -f .env ]]; then
  generate_passwords
  create_env_file
  sed -i 's/^ES_LOCAL_PORT=9200$/ES_LOCAL_PORT=19200/' .env
fi
if [[ ! -f docker-compose.yml ]]; then
  create_docker_compose_file
fi
# Load generated alphanumeric credentials without printing them.
source ./.env
required_node=$(tr -d '[:space:]v' < "$repo/.nvmrc")
if ! command -v node >/dev/null || [[ $(node --version) != "v$required_node" ]]; then
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) echo "Unsupported Ubuntu architecture: $(uname -m)" >&2; exit 1 ;;
  esac
  distribution="node-v${required_node}-linux-${arch}"
  if [[ ! -x "$state/$distribution/bin/node" ]]; then
    (
      staging=$(mktemp -d "$state/.node-install.XXXXXXXX")
      trap 'rm -rf -- "$staging"' EXIT
      cd "$staging"
      archive="$distribution.tar.gz"
      base_url="https://nodejs.org/dist/v$required_node"
      echo "Downloading Node $required_node for $arch..."
      curl -fsSL --retry 3 -O "$base_url/$archive"
      curl -fsSL --retry 3 -O "$base_url/SHASUMS256.txt"
      awk -v file="$archive" '$2 == file {print}' SHASUMS256.txt | sha256sum --check -
      tar -xzf "$archive"
      mv -T "$distribution" "$state/$distribution"
    )
  fi
  export PATH="$state/$distribution/bin:$PATH"
fi
stack_version=$(node -p 'require(process.argv[1]).version' "$repo/package.json")
export AUTOTRACE_ES_IMAGE="${AUTOTRACE_ES_IMAGE:-docker.elastic.co/elasticsearch/elasticsearch:${stack_version}-SNAPSHOT}"
if [[ ${1:-} == stop ]]; then
  "${compose[@]}" stop
  exit
fi

cat > autotrace.yml <<'YAML'
services:
  elasticsearch:
    image: ${AUTOTRACE_ES_IMAGE}
  kibana_settings:
    image: ${AUTOTRACE_ES_IMAGE}
  kibana:
    profiles: [stock-kibana]
  edot-collector:
    image: docker.elastic.co/elastic-agent/elastic-agent:${ES_LOCAL_VERSION}
    entrypoint: [/usr/share/elastic-agent/elastic-agent]
    command: ["otel", "--config=/etc/otelcol-contrib/config.yaml"]
    ports: !override
      - "127.0.0.1:4317:4317"
      - "127.0.0.1:4318:4318"
      - "127.0.0.1:4320:4320"
YAML
"${compose[@]}" config --quiet
if [[ ${1:-} == check ]]; then exit; fi
cd "$repo"
required_pnpm=$(node -p "require('./package.json').packageManager")
if ! command -v pnpm >/dev/null || [[ $(pnpm --version) != "${required_pnpm#pnpm@}" ]]; then
  mkdir -p "$state/bin"
  corepack enable --install-directory "$state/bin" pnpm
  export PATH="$state/bin:$PATH"
fi
node scripts/kbn bootstrap
cd "$state"
if ! "${compose[@]}" up -d --wait elasticsearch edot-collector; then
  docker inspect --format 'Elasticsearch: status={{.State.Status}} exit={{.State.ExitCode}} OOMKilled={{.State.OOMKilled}} memory_limit_bytes={{.HostConfig.Memory}}' "$ES_LOCAL_CONTAINER_NAME" >&2 || true
  exit 1
fi
"${compose[@]}" run --rm --no-deps kibana_settings
cat > kibana.yml <<YAML
server.port: 5601
mockIdpPlugin.enabled: false
elasticsearch.hosts: ["http://127.0.0.1:${ES_LOCAL_PORT}"]
elasticsearch.username: kibana_system
elasticsearch.password: "${KIBANA_LOCAL_PASSWORD}"
xpack.encryptedSavedObjects.encryptionKey: "${KIBANA_ENCRYPTION_KEY}"
xpack.spaces.defaultSolution: oblt
YAML
echo "Once Kibana is ready, open http://localhost:5601/app/apm/settings/autotrace"
echo "Login: elastic. The ES_LOCAL_PASSWORD is in $state/.env"
cd "$repo"
optimizer_args=()
bundle=target/public/bundles/kibana.bundle.js
if [[ -f "$bundle" ]] && ! grep -qF '__kbnPluginsLoaded' "$bundle"; then
  echo "Rebuilding the incomplete Kibana browser bundle with the optimizer cache disabled."
  optimizer_args+=(--no-cache)
fi
exec node scripts/kibana --dev --no-base-path "${optimizer_args[@]}" --config "$state/kibana.yml"
