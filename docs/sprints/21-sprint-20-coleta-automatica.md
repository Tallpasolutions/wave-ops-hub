# Sprint 20 — Coleta automática do relatório Operacional8

**Período:** 2026-12-08 em diante
**Status:** 🟡 Em andamento. Fases 0, 1, 2, 4 e 5 em código; **a Fase 3 (portão de dry-run em produção) bloqueia a primeira escrita real.**
**Prioridade:** roda antes das outras pendências (decisão do Jhoni, 08/12).
**Branch:** `feat/coleta-automatica`, a partir de `origin/main` (3e334e0).
**ADR:** [ADR-026](../architecture/ADR-026-coleta-automatica-operacional8.md)
**Regras de execução:** [`regras-de-execucao.md`](./regras-de-execucao.md)

---

## Por quê

Hoje os dados chegam por um processo manual de 8 passos:
1. Entrar no wvsa8 e filtrar o período.
2. Buscar.
3. "Gerar Planilha → Relatório Total".
4. Baixar o CSV.
5. Filtrar Wave/Infra Wave no Excel.
6. Salvar em .xlsx.
7. Mandar ao Yuri.
8. O Yuri sobe em `/uploads`.

O Yuri quer acompanhar o resultado do dia (gráfico "Volume Diário e Arrecadação" no dashboard), mas o número só muda quando alguém sobe uma planilha.

## Decisões do usuário (08/12)

- O coletor roda **só no Mac do Jhoni**. O wvsa8 só abre na rede interna da empresa ou pela VPN.
- Roda **a cada 1 hora**. Fora da rede, pula a coleta e recupera na próxima.
- Usa **a conta wvsa8 do Jhoni**, com a senha no Keychain do macOS.
- O plano foi aprovado sem passar pelo Gemini (o Jhoni pediu para começar direto).

## Fases

| Fase | Conteúdo | Estado |
|---|---|---|
| 0 | Worktree, contrato do relatório, login, este doc e ADR-026 | ✅ |
| 1 | ETL aceita o CSV: mapeamento `Técnicos` + `src/lib/etl/unetvale-csv.ts` + testes | ✅ paridade medida em dados reais (abaixo) |
| 2 | Migration 0048, núcleo do processamento extraído, `dryRun` no ingestor, rota `/api/ingest/unetvale` | ✅ em código; migration 0048 **aplicada em produção em 09/12** |
| 3 | **Portão:** dry-run contra produção para novembro e 01–08/12, esperando ≈ 0 inserções e atualizações | ⏳ bloqueia a escrita |
| 4 | Script `scripts/collect-operacional.ts` + launchd + README | ✅ em código; empacotamento e execução local testados até o Keychain |
| 5 | Indicador "Atualizado às HH:MM", badge "Automático" em `/uploads`, docs | ✅ em código; não visto em tela (precisa de login e da migration) |

## Estado verificado

### 08/12 — Contrato do relatório (Chrome logado, só leitura)

- O "Relatório Total" é um GET direto: `/relatorios/operacional8/csv/{AAAA-MM-DD}/{AAAA-MM-DD}/all/null/N`. O endereço foi tirado do link do menu "Gerar Planilha".
- Fetch na própria aba para 01–08/12: HTTP 200, `text/plain; charset=UTF-8`, 659.050 bytes, 24,8 s.
- **Os bytes não são UTF-8.** Lidos como UTF-8, dão 21.675 caracteres inválidos. Lidos como Windows-1252, ficam corretos (`Usuário`, `Não - Sem Tempo`).
- Separador `;`, sem aspas. São 1.868 linhas e 35 colunas, e todas as linhas têm 35 campos.
- Contagem por prefixo nesse arquivo: WAVE 173, INFRA WAVE 5. O resto é de outras empresas (UNETVALE 473, JVM 266…).
- Colunas (lidas com `iconv` do CSV baixado em 08/12; a primeira leitura pelo Chrome tinha removido os `?` sem querer): `Data|Inicio|OS|Usuário|Contrato|Finalidade|Massiva|Tipo de atendimento|Cat 1|Cat 2|Cat 3|Cidade|Condominio?|Sucesso?|Improdutiva?|Agendada|Trocado Drop?|Motivo troca|Subterrâneo/Aéreo|Agregada?|Rejeitada?|Técnicos|Validada?|Garantia|Valor|Explicação do valor|Drop Usado|Faixa de drop|Conectores Usados|Observações|Categoria Interna?|Pagamento Manual?|Possui outras fibras entrando?|Quantas Fibras?|Técnico`.
- Formatos: `Data` vem em `01/12/2026 07:39:52` (com segundos), `Inicio` em `24/11/2026 17:09` e `Valor` em `15,98`.
- O link `…/empresa/23` (WAVE CO. LTDA) devolveu só o cabeçalho, sem linhas. Fica valendo `all` + o filtro do ADR-024.

### 08/12 — Login (curl, sem credencial)

- `GET /login` → 200, cookies `laravel_session` e `XSRF-TOKEN`.
- O formulário faz `POST /login` com `_token` (hidden), `username`, `password` e `submit`.
- Sem sessão, `GET /relatorios/operacional8` → 302 para `/login`. Isso permite detectar sessão inválida.

### 08/12 — Riscos achados na leitura do código

1. `parseSheetDate` (`src/lib/etl/date.ts`) monta a data no **fuso do processo**. A produção ingere na Vercel (UTC). Ingerir no Mac (BRT) deslocaria `data_execucao` em +3h, e esse campo é parte da chave natural: duplicaria todas as visitas. → **A ingestão fica na Vercel. O Mac só baixa e envia.**
2. `Técnicos`, com acento correto, não está em `column-mapping.ts` (só `Nº Técnicos` e `TÈcnicos`). Sem o mapeamento, `NumTecnicos` some, o `content_hash` de toda visita muda e a primeira coleta faria UPDATE em massa.
3. A conversão CSV→xlsx não pode deixar o SheetJS adivinhar tipos, porque repetiria o bug de 09/09 (MM/DD). Campo vazio tem de virar célula ausente (null), não `""`, para o `content_hash` bater com o do upload manual.

### 08/12 — Paridade do coletor com o upload manual, medida com dados reais

Comparação local, que não foi commitada. De um lado, o CSV `lista-os-por-tecnico-all (46).csv` (03/11 08:09) passou pelo caminho do coletor. Do outro, o `lista-os-wave01-10--03-11.xlsx` que entrou em produção em 03/11 (salvo pelo "Microsoft Macintosh Excel" 16.03) passou pelo parser. A chave usada foi OS + Data + Técnico, sempre com `TZ=UTC`, como na Vercel.

| Versão do coletor | Sem par pela chave | `content_hash` diferente | Causa |
|---|---|---|---|
| Texto em Windows-1252 | — | — | O teste unitário já mostrava "TÈcnico"/"AÈreo": `repairMojibake` não repara acento depois de maiúscula, e o histórico guarda o texto do Excel. Passou a ler como Mac Roman, que é o que o Excel do Mac faz. |
| Data como texto | 15 de 5.980 (0,25%) | 1.307 (22%), todas no `Início` | O Excel grava a data como serial (double). O parser trunca os segundos de `17:08:59,999` e grava `17:08`. O banco está assim. Texto daria `17:09` e duplicaria ou regravaria visitas. |
| **Data como serial do Excel (atual)** | **0** | **1** | A única diferença é um `Valor` (15,98 no CSV, 0 no xlsx): dado real que mudou entre os dois arquivos. |

Mais duas evidências da mesma comparação:
- 5.980 linhas nos dois caminhos e 0 erros de parse.
- `serialExcel` reproduz bit a bit os seriais do xml do xlsx real. Isso virou teste em `unetvale-csv.test.ts`.

Achado lateral: no fuso de Brasília o SheetJS desloca cerca de 28 s as datas vindas de serial, porque usa a hora local média de São Paulo antes de 1914 (LMT −03:06:28). Em UTC isso não acontece. Mais um motivo para a ingestão ficar na Vercel.

## Próximos passos (ordem obrigatória)

1. ✅ **Migration 0048 aplicada em produção** (09/12/2026, pelo Jhoni no SQL Editor). Evidência: o INSERT em `ingest_tokens` funcionou, e a tabela só existe depois da 0048.
2. **Merge e deploy** da branch `feat/coleta-automatica` (PR #64). Em 09/12 o PR segue aberto e a produção responde 404 em `/api/ingest/unetvale`. Entra **depois** do PR #65 (Sprint 19), porque os dois mexem em `docs/tech-debt.md` e `src/db/schema/index.ts`.
3. ✅ **Credenciais e instalação no Mac** (09/12/2026):
   - `wave-coletor-wvsa8` no Keychain, com o usuário `jhoni.santos`;
   - `wave-coletor-token` no Keychain, com o hash cadastrado em `ingest_tokens` como "Coletor Mac 09/12/2026" (id `2db8454e-…`);
   - coletor empacotado com `instalar.sh`, ainda sem agendar.
   - Teste: a simulação de 08/12 entrou no wvsa8, baixou 256 linhas em 4 s e converteu sem erro. Parou no 404 da rota, que ainda não está em produção.
4. **Fase 3, o portão:** `--dry-run` para 2026-11-01..30 e 2026-12-01..08. Liberar só com inserções e atualizações ≈ 0 e cada exceção explicada pela amostra.
5. `instalar.sh --agendar`. Na primeira escrita real, rodar as verificações SQL do plano: sem duplicata pela chave, receita do dia igual à do wvsa8, travas de payout intactas, sem rajada em `service_visits_audit`.
6. Dois dias com o upload manual do Yuri em paralelo, como conferência. Depois disso, o manual vira contingência.

## Verificação em código (08/12/2026)

- `pnpm test`: todos os testes passando, incluindo paridade CSV × xlsx do Excel, `serialExcel` bit a bit, `dryRun` sem escrita, rota de envio, janela de coleta e situação da coleta.
- `pnpm typecheck` limpo e lint limpo. Na worktree aninhada o comando é `ESLINT_USE_FLAT_CONFIG=false pnpm exec eslint --no-eslintrc -c .eslintrc.json --ext .ts,.tsx src`.
- Coletor empacotado com `instalar.sh` e executado: alcançou o wvsa8 pela VPN, parou na falta do token no Keychain com mensagem clara e liberou o lock.
