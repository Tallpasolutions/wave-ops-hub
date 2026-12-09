#!/bin/bash
# Guarda usuário e senha do wvsa8 no Keychain para o coletor (ADR-026).
#
#   scripts/coletor/configurar-wvsa8.sh
#
# A senha é pedida pelo próprio `security`, sem eco na tela e sem passar pelo histórico do shell.
set -euo pipefail

SERVICO="wave-coletor-wvsa8"

if security find-generic-password -s "$SERVICO" >/dev/null 2>&1; then
  printf 'Já existe um usuário do wvsa8 no Keychain. Substituir? [s/N] '
  read -r resposta
  case "$resposta" in
    s|S) security delete-generic-password -s "$SERVICO" >/dev/null ;;
    *) echo "Nada alterado."; exit 0 ;;
  esac
fi

printf 'Usuário do wvsa8: '
read -r USUARIO
if [ -z "$USUARIO" ]; then
  echo "Usuário vazio; nada alterado." >&2
  exit 1
fi

echo "Agora digite a senha do wvsa8 (duas vezes; nada aparece enquanto digita)."
security add-generic-password -s "$SERVICO" -a "$USUARIO" -w
echo "Pronto: credenciais do wvsa8 guardadas no Keychain."
