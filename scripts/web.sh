#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: npm run web -- <host[:port]>... [--http] [--manager <upstream>] [--default-sni <host>]"
  echo "At least one host or IP address is required; HTTPS default port: 3143"
  echo "HTTP compatibility: --http (default: off; port: 3140)"
  echo "Manager upstream: --manager (default: DAROX_MANAGER_UPSTREAM or 127.0.0.1:3145)"
  echo "TLS fallback: --default-sni (default: first non-wildcard IP address)"
  echo "Static files: DAROX_WEB_ROOT (default: project out directory)"
}

addresses=()
enable_http=false
default_sni=""
manager_upstream="${DAROX_MANAGER_UPSTREAM:-127.0.0.1:3145}"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
web_root="${DAROX_WEB_ROOT:-$script_dir/../out}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --help|-h)
      usage
      exit 0
      ;;
    --http)
      enable_http=true
      shift
      ;;
    --manager)
      option="$1"
      if [[ $# -lt 2 || -z "$2" ]]; then
        echo "$option requires an upstream address." >&2
        usage >&2
        exit 1
      fi
      manager_upstream="$2"
      shift 2
      ;;
    --manager=*)
      option="${1%%=*}"
      upstream="${1#*=}"
      if [[ -z "$upstream" ]]; then
        echo "$option requires an upstream address." >&2
        exit 1
      fi
      manager_upstream="$upstream"
      shift
      ;;
    --default-sni|--default-sni=*)
      if [[ "$1" == --default-sni ]]; then
        default_sni="${2:-}"
        shift
      else
        default_sni="${1#*=}"
      fi
      if [[ -z "$default_sni" || "$default_sni" == --* ]]; then
        echo "--default-sni requires a configured hostname or IP without a port." >&2
        exit 1
      fi
      shift
      ;;
    --*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      addresses+=("$1")
      shift
      ;;
  esac
done

if [[ ${#addresses[@]} -eq 0 ]]; then
  usage >&2
  exit 1
fi

if ! command -v caddy >/dev/null 2>&1; then
  echo "Caddy is required on PATH." >&2
  exit 1
fi

normalized_addresses=()
http_hosts=()
auto_sni=""
matched_sni=false
for address in "${addresses[@]}"; do
  if [[ ! "$address" =~ ^([a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(:([0-9]+))?$ ]]; then
    echo "Invalid address '$address': expected a hostname or IP address with an optional port, without a scheme or path." >&2
    exit 1
  fi

  host="${BASH_REMATCH[1]}"
  port="${BASH_REMATCH[3]:-3143}"
  port_number=$((10#$port))
  if (( port_number < 1 || port_number > 65535 )); then
    echo "Invalid port in address '$address': expected a value from 1 to 65535." >&2
    exit 1
  fi

  if [[ "$enable_http" == true ]] && (( port_number == 3140 )); then
    echo "HTTPS port 3140 conflicts with --http." >&2
    exit 1
  fi

  sni_host="${host#[}"
  sni_host="${sni_host%]}"
  if [[ "$sni_host" != 0.0.0.0 && "$sni_host" != :: ]]; then
    if [[ "$default_sni" == "$sni_host" || "$default_sni" == "$host" ]]; then
      matched_sni=true
      default_sni="$sni_host"
    fi
    if [[ -z "$auto_sni" && ( "$host" == \[* || "$host" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ) ]]; then
      auto_sni="$sni_host"
    fi
  fi
  http_hosts+=("$host")
  address="$host:$port_number"
  normalized_addresses+=("$address")
done

if [[ -n "$default_sni" && "$matched_sni" != true ]]; then
  echo "--default-sni must match one of the configured hostnames or IPs (without a port)." >&2
  exit 1
fi
default_sni="${default_sni:-$auto_sni}"
export DAROX_DEFAULT_SNI_OPTION="${default_sni:+default_sni $default_sni}"

export DAROX_HTTPS_ADDRESSES
DAROX_HTTPS_ADDRESSES="${normalized_addresses[0]}"
for ((i = 1; i < ${#normalized_addresses[@]}; i++)); do
  DAROX_HTTPS_ADDRESSES+=", ${normalized_addresses[i]}"
done
export DAROX_MANAGER_UPSTREAM="$manager_upstream"
if [[ ! -f "$web_root/index.html" ]]; then
  echo "Static export not found at $web_root; run npm run build first." >&2
  exit 1
fi
export DAROX_WEB_ROOT="$(cd -- "$web_root" && pwd)"

echo "Darox HTTPS addresses:"
for address in "${normalized_addresses[@]}"; do
  echo "  https://$address"
done
export DAROX_HTTP_IMPORT=""
if [[ "$enable_http" == true ]]; then
  DAROX_HTTP_IMPORT="import darox_http"
  echo "Darox HTTP addresses (temporary compatibility; no encryption or browser sign-in):"
  for host in "${http_hosts[@]}"; do
    echo "  http://$host:3140"
  done
fi
if [[ -n "$default_sni" ]]; then
  echo "TLS fallback for clients without SNI: $default_sni"
fi
echo "Manager upstream: $DAROX_MANAGER_UPSTREAM"
echo "Static files: $DAROX_WEB_ROOT"
echo "Open an HTTPS address in your browser to sign in with the deployment key."
echo "For manual Manager connections, prefer HTTPS; keep Manager authentication enabled."
echo "Trust this Caddy instance's root CA on every client device before installing the PWA."
exec caddy run --config "$script_dir/Caddyfile" --adapter caddyfile
