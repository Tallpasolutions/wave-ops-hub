#!/bin/bash
# Para a coleta agendada. Mantém o Keychain e o log; para revogar o token, veja o README.
set -euo pipefail

LABEL="br.com.tallpa.wave-coletor"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
rm -f "$HOME/Library/Application Support/wave-coletor/coleta.lock"
echo "Coleta agendada desligada."
