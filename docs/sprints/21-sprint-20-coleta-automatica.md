# Sprint 20 — Coleta automática do relatório Operacional8

**Período:** 2026-12-08 em diante
**Status:** 🟢 **Em produção desde 09/12/2026.** Coleta de hora em hora ligada no Mac do Jhoni; primeira gravação real às 14:24 UTC (2 visitas novas, 178 sem mudança). Falta só o período de conferência com o upload manual em paralelo (passo 6).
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
| 3 | **Portão:** dry-run contra produção para novembro e 01–08/12, esperando ≈ 0 inserções e atualizações | ✅ passou em 09/12 (detalhe nos próximos passos) |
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
2. ✅ **Merge e deploy** (09/12/2026): PR #65 (Sprint 19) entrou primeiro, e depois o PR #64 (coleta), com o conflito em `docs/tech-debt.md` e `src/db/schema/index.ts` resolvido mantendo os dois lados. O deploy de produção que serve `wave.tallpa.com.br` é o do projeto Vercel `wave-ops-hub-wlhs`, pronto às 14:15 UTC; a rota passou a responder 401 sem token. O projeto `wave-ops-hub` falhou nesse mesmo merge (falha da Vercel: o build do GitHub Actions e o build local do mesmo código passaram).
3. ✅ **Credenciais e instalação no Mac** (09/12/2026):
   - `wave-coletor-wvsa8` no Keychain, com o usuário `jhoni.santos`;
   - `wave-coletor-token` no Keychain, com o hash cadastrado em `ingest_tokens` como "Coletor Mac 09/12/2026" (id `2db8454e-…`);
   - coletor empacotado com `instalar.sh`, ainda sem agendar.
   - Teste: a simulação de 08/12 entrou no wvsa8, baixou 256 linhas em 4 s e converteu sem erro. Parou no 404 da rota, que ainda não está em produção.
4. ✅ **Fase 3, o portão** (09/12/2026):
   - **01–08/12:** 1.877 linhas no wvsa8 e 178 visitas da Wave. **0 para inserir, 0 para atualizar.** As outras 15 empresas foram descartadas pelo filtro do ADR-024.
   - **Novembro:** 6.168 linhas no wvsa8, 596 visitas da Wave, 574 idênticas, **7 para inserir e 15 para atualizar.** Todas conferidas contra o CSV baixado em 02/12, base do último upload manual de novembro, e todas são mudanças reais da Unetvale depois dessa data:
     - 7 linhas novas de reemissão: OS que já tinham uma linha pela manhã, já no banco, ganharam uma segunda linha por volta das 18h50 do mesmo dia;
     - 11 visitas passaram de "Interno" para "Externo";
     - 5 tiveram o valor zerado, sendo 4 com sucesso (OS 598798, 599459, 604422, 605106, que pelo ADR-020 passam a pagar R$ 0) e 1 improdutiva.
   - Novembro **não** foi gravado: a partir do dia 6 a varredura do coletor cobre só o mês corrente. Essas mudanças de novembro só entram se alguém subir novembro de novo manualmente, e o efeito seria o mesmo.
   - A primeira tentativa de novembro deu **HTTP 413** (xlsx sem compressão: 8,2 MB contra o limite de 4,5 MB da Vercel). Corrigido no PR #66: xlsx comprimido com tabela de textos compartilhados (2,1 MB por mês, mesmo `content_hash`) e um envio por mês do calendário, com 65 s de pausa entre os envios.
5. ✅ **Coleta ligada** com `instalar.sh --agendar` (09/12/2026, launchd com intervalo de 3.600 s). Primeira gravação real às 14:24 UTC: janela 01–09/12, 1.912 linhas, **2 visitas inseridas (as de 09/12), 0 atualizadas, 178 sem mudança.** As verificações SQL do plano (duplicata pela chave, receita do dia × wvsa8, travas de payout, `service_visits_audit`) ainda precisam ser rodadas no SQL Editor; esta sessão não tem acesso de leitura ao banco de produção.
6. Dois dias com o upload manual do Yuri em paralelo, como conferência. Depois disso, o manual vira contingência.

## Verificação em código (08/12/2026)

- `pnpm test`: todos os testes passando, incluindo paridade CSV × xlsx do Excel, `serialExcel` bit a bit, `dryRun` sem escrita, rota de envio, janela de coleta e situação da coleta.
- `pnpm typecheck` limpo e lint limpo. Na worktree aninhada o comando é `ESLINT_USE_FLAT_CONFIG=false pnpm exec eslint --no-eslintrc -c .eslintrc.json --ext .ts,.tsx src`.
- Coletor empacotado com `instalar.sh` e executado: alcançou o wvsa8 pela VPN, parou na falta do token no Keychain com mensagem clara e liberou o lock.
