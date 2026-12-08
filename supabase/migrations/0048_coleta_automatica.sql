-- =============================================================================
-- 0048 — Coleta automática do relatório Operacional8 (ADR-026, Sprint 20)
--
-- Sem bloco DO $$ (o SQL Editor trunca — ver 0036). Idempotente: pode rodar de novo.
-- Só ACRESCENTA: uma coluna com default em uploads e duas tabelas novas. Nenhuma linha
-- existente muda de valor (todo upload já gravado passa a ter origem = 'manual').
--
-- ── O QUE MUDA ────────────────────────────────────────────────────────────────────────────
-- O Mac do Jhoni baixa o CSV do wvsa8 de hora em hora e envia para POST /api/ingest/unetvale,
-- que roda o MESMO pipeline do upload manual. Para isso:
--   1. uploads.origem      — distingue o upload do coletor do manual na tela e no rollback.
--   2. ingest_tokens       — token do coletor (só o SHA-256 fica no banco), por tenant e
--                            usuário; o usuário vira o uploaded_by. Nenhum acesso pelo client.
--   3. coletor_execucoes   — cada chamada do coletor, inclusive as "sem mudança" (arquivo
--                            idêntico não gera upload). É daí que a tela tira "Atualizado às
--                            HH:MM" — lição do IQI, cujo botão ficava verde com a coleta morta.
-- =============================================================================

-- ── 1. Origem do upload ───────────────────────────────────────────────────────────────────
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT 'manual';

ALTER TABLE uploads DROP CONSTRAINT IF EXISTS uploads_origem_check;
ALTER TABLE uploads ADD CONSTRAINT uploads_origem_check CHECK (origem IN ('manual', 'coletor'));

-- ── 2. Tokens de ingestão ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ingest_tokens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users(id),
  token_hash   TEXT NOT NULL UNIQUE,
  label        TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);

-- RLS ligada e SEM policy: authenticated e anon não leem nem escrevem. Só a rota, com a
-- service role, consulta esta tabela.
ALTER TABLE ingest_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE ingest_tokens FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ingest_tokens TO service_role;

-- ── 3. Execuções do coletor ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS coletor_execucoes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token_id      UUID REFERENCES ingest_tokens(id) ON DELETE SET NULL,
  iniciado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  concluido_em  TIMESTAMPTZ,
  janela_inicio DATE,
  janela_fim    DATE,
  resultado     TEXT NOT NULL CHECK (resultado IN ('sucesso', 'sem_mudanca', 'erro', 'simulacao')),
  upload_id     UUID REFERENCES uploads(id) ON DELETE SET NULL,
  linhas        INTEGER,
  mensagem      TEXT,
  detalhe       JSONB
);

CREATE INDEX IF NOT EXISTS idx_coletor_execucoes_tenant_inicio
  ON coletor_execucoes(tenant_id, iniciado_em DESC);

-- Leitura para quem vê o dashboard; escrita só pela rota (service role).
ALTER TABLE coletor_execucoes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS coletor_execucoes_leitura ON coletor_execucoes;
CREATE POLICY coletor_execucoes_leitura ON coletor_execucoes FOR SELECT
  USING (
    is_tallpa_owner()
    OR (
      tenant_id = current_tenant_id()
      AND current_user_role() IN ('tenant_owner', 'tenant_manager')
    )
  );

REVOKE ALL ON TABLE coletor_execucoes FROM anon, authenticated;
GRANT SELECT ON TABLE coletor_execucoes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE coletor_execucoes TO service_role;

-- ── Conferência ───────────────────────────────────────────────────────────────────────────
-- Esperado: todos os uploads existentes com origem 'manual', e as duas tabelas vazias.
SELECT origem, count(*) FROM uploads GROUP BY origem;
SELECT (SELECT count(*) FROM ingest_tokens) AS tokens, (SELECT count(*) FROM coletor_execucoes) AS execucoes;
