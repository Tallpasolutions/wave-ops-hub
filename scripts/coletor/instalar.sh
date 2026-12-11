#!/bin/bash
# Instala o coletor do Operacional8 neste Mac (ADR-026).
#
#   scripts/coletor/instalar.sh            empacota o coletor (sem agendar), para o dry-run do portão
#   scripts/coletor/instalar.sh --agendar  empacota e agenda de hora em hora no launchd
#
# O coletor vira um arquivo único fora do repositório: trocar de branch no checkout não quebra a
# coleta agendada. Rode de novo depois de atualizar o código do coletor.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DIR_APP="$HOME/Library/Application Support/wave-coletor"
COLETOR="$DIR_APP/coletor.mjs"
LABEL="br.com.tallpa.wave-coletor"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_LAUNCHD="$HOME/Library/Logs/wave-coletor.launchd.log"

NODE="${NODE:-$(command -v node || true)}"
if [ -z "$NODE" ] || [ "$("$NODE" -p 'process.versions.node.split(".")[0]')" != "24" ]; then
  if [ -x /opt/homebrew/opt/node@24/bin/node ]; then
    NODE=/opt/homebrew/opt/node@24/bin/node
  else
    echo "Node 24 não encontrado. Instale com: brew install node@24" >&2
    exit 1
  fi
fi

mkdir -p "$DIR_APP" "$HOME/Library/Logs"

echo "Empacotando o coletor em $COLETOR"
cd "$RAIZ"
"$NODE" -e '
const esbuild = require(require.resolve("esbuild", { paths: [require.resolve("tsx")] }))
esbuild.build({
  entryPoints: ["scripts/collect-operacional.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  outfile: process.argv[1],
  banner: { js: "import { createRequire } from \"node:module\"; const require = createRequire(import.meta.url);" },
  logLevel: "warning",
}).catch((e) => { console.error(e.message); process.exit(1) })
' "$COLETOR"

if [ "${1:-}" != "--agendar" ]; then
  echo "Pronto. Para simular sem gravar nada:"
  echo "  \"$NODE\" \"$COLETOR\" --dry-run --inicio=2026-11-01 --fim=2026-11-30"
  echo "Para agendar de hora em hora: scripts/coletor/instalar.sh --agendar"
  exit 0
fi

for item in wave-coletor-wvsa8 wave-coletor-token; do
  if ! security find-generic-password -s "$item" >/dev/null 2>&1; then
    echo "Falta o item $item no Keychain (veja scripts/coletor/README.md)." >&2
    exit 1
  fi
done

sed -e "s|__NODE__|$NODE|" -e "s|__COLETOR__|$COLETOR|" -e "s|__LOG_LAUNCHD__|$LOG_LAUNCHD|g" \
  "$RAIZ/scripts/coletor/$LABEL.plist.template" > "$PLIST"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Agendado: chamado a cada 5 min, coleta uma vez por hora e retoma sozinho quando a VPN volta. Log em ~/Library/Logs/wave-coletor.log"
