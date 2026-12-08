#!/bin/bash
# Gera o token de ingestão do coletor, guarda no Keychain e imprime o SQL para cadastrar só o hash.
#
#   scripts/coletor/gerar-token.sh <email-do-usuario-no-hub>
#
# O token em si nunca é impresso nem salvo em arquivo: só o Keychain o conhece. O banco guarda
# apenas o SHA-256, e o usuário informado aparece como autor dos uploads automáticos.
set -euo pipefail

EMAIL="${1:-}"
if [ -z "$EMAIL" ]; then
  echo "Uso: $0 <email-do-usuario-no-hub>" >&2
  exit 1
fi

SERVICO="wave-coletor-token"
if security find-generic-password -s "$SERVICO" >/dev/null 2>&1; then
  echo "Já existe um token no Keychain. Para trocar: security delete-generic-password -s $SERVICO" >&2
  echo "e revogue o antigo no banco (veja o README)." >&2
  exit 1
fi

TOKEN="$(openssl rand -hex 32)"
HASH="$(printf '%s' "$TOKEN" | shasum -a 256 | cut -d' ' -f1)"
security add-generic-password -s "$SERVICO" -a coletor -w "$TOKEN"
unset TOKEN

cat <<SQL
Token guardado no Keychain ($SERVICO). Rode no SQL Editor do Supabase:

INSERT INTO ingest_tokens (tenant_id, user_id, token_hash, label)
SELECT t.id, u.id, '$HASH', 'Coletor Mac ' || to_char(now(), 'DD/MM/YYYY')
FROM tenants t, users u
WHERE t.slug = 'wave' AND u.email = '$EMAIL';

-- Confira: deve voltar 1 linha.
SELECT id, label, created_at FROM ingest_tokens WHERE token_hash = '$HASH';
SQL
