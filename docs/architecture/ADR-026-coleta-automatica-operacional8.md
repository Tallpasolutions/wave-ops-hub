# ADR-026 — Coleta automática do relatório Operacional8 pelo Mac, com ingestão na Vercel

**Status:** Aceito (em implementação, Sprint 20)
**Data:** 2026-12-08
**Decisores:** Jhoni Cleyton (Tallpa)
**Origem:** o Yuri quer acompanhar o faturamento do dia sem depender de alguém subir planilha.

---

## Contexto

A planilha da Unetvale sai do relatório "W8: Lista de OS's por técnico" (`wvsa8.unetvale.com.br/relatorios/operacional8`), num processo manual de 8 passos que termina no upload em `/uploads` (ADR-006). Fatos que pesam na decisão:

- O "Relatório Total" é um GET direto com cookie de sessão Laravel: `/relatorios/operacional8/csv/{ini}/{fim}/all/null/N`. Os bytes vêm em Windows-1252 com `;`.
- **O wvsa8 só abre na rede interna da empresa ou pela VPN.** Nem a Vercel nem o GitHub Actions alcançam o servidor. A única máquina que alcança, com regularidade, é o Mac do Jhoni.
- `parseSheetDate` monta datas no fuso do processo. Toda a ingestão até hoje rodou na Vercel (UTC), então a chave natural das visitas gravadas está nesse referencial.
- A ingestão (`src/lib/etl/ingestor.ts::run`), as alterações (ADR-021) e o recálculo já recebem o client Supabase como parâmetro. Só as Server Actions exigem sessão de usuário.

## Decisão

1. **O Mac coleta, a Vercel ingere.** O script `scripts/collect-operacional.ts` faz login no wvsa8, baixa o CSV, valida o contrato, converte para xlsx com `src/lib/etl/unetvale-csv.ts` e envia. Não grava nada no banco. Assim o processamento roda no mesmo processo, fuso e versão de código do upload manual.
2. **Rota máquina-a-máquina `POST /api/ingest/unetvale`.** É uma exceção consciente à regra "mutations por Server Action": essa regra protege telas, e aqui o chamador é um script sem sessão de navegador. Telas continuam usando só Server Actions.
3. **Autenticação por token de ingestão**, em `ingest_tokens`:
   - O banco guarda só o SHA-256 do token. Cada token pertence a um tenant e a um usuário, que vira o `uploaded_by`. Pode ser revogado com `revoked_at`.
   - A service role nunca vai para o Mac.
   - A rota usa o admin client e, por isso, toda query do caminho filtra `tenant_id` explicitamente.
4. **Mesmo pipeline do upload manual.** O núcleo de `processUpload` foi extraído para `src/lib/uploads/process-stored-upload.ts` e é chamado pela Server Action (client RLS) e pela rota (admin client). Isso cobre ingestor → alterações ADR-021 → recálculo → notificações.
5. **Origem visível e execuções registradas:**
   - `uploads.origem` vale `manual` ou `coletor`.
   - `coletor_execucoes` guarda cada chamada (sucesso, sem mudança, erro, simulação), inclusive as que não geram upload por arquivo idêntico.
   - A app mostra "Atualizado às HH:MM" a partir dessa tabela. Isso responde à lição do IQI (ADR-012), cujo botão mostrava verde com 24 falhas seguidas.
6. **Simulação antes de escrita.** `run(..., { dryRun: true })` faz parse, filtro de empresa e comparação com o banco sem gravar nada, nem motivo. A primeira escrita real só acontece depois de uma simulação contra períodos já ingeridos manualmente dar ≈ 0 inserções e atualizações.
7. **Janela de coleta:**
   - Uma coleta por hora: ontem + hoje. O launchd chama a cada 5 min e `deveColetar` (`src/lib/coleta/janela.ts`) decide se é a vez: com o Mac fora da VPN ou dormindo a coleta para, e ela **retoma sozinha em até 5 min** quando a conexão volta, sem ninguém precisar lembrar. Depois de uma falha com rede, espera 15 min antes de tentar de novo. (Adendo de 11/12/2026: com o intervalo de 1 h do launchd, a VPN que conectava logo depois da execução deixava o dia sem dados por até 1 h.)
   - Na primeira execução do dia, ou com mais de 24 h desde o último sucesso: do dia 1 do mês até hoje. Do dia 1 ao dia 5, inclui o mês anterior.
   - As travas por payout (approved/paid/contestado/override, ADR-013 e `recalculate-batch.ts`) protegem o que já foi conferido, igual a um re-upload manual.

8. **O xlsx do coletor imita o que o Excel do Mac salva, não o "certo".** O histórico no banco foi gravado a partir desse arquivo. Qualquer diferença vira UPDATE (`content_hash`) ou INSERT duplicado (chave natural):
   - Texto decodificado como **Mac Roman**, como o Excel lê o CSV. `repairMojibake` não repara acento depois de maiúscula ("TÈcnico") nem Á/Ç maiúsculos. Limpar isso é migração de dados separada (tech-debt 038).
   - `Data` e `Início` vão como **serial de data do Excel**, calculado como o Excel calcula (`serialExcel`). O parser trunca os segundos de um double que às vezes fica 1 ms abaixo do minuto, e o banco guarda esse minuto. Com data em texto, 0,25% das visitas duplicariam e 22% seriam regravadas. Medido em 5.980 linhas reais em 08/12/2026 (detalhe no sprint doc).
   - O resto vai como texto, sem detecção de tipo.
9. **Instalação empacotada.** `scripts/coletor/instalar.sh` empacota o coletor num arquivo único em `~/Library/Application Support/wave-coletor/` (esbuild que já vem com o tsx), e o launchd roda esse arquivo. Trocar de branch no checkout não quebra a coleta agendada. Credenciais ficam só no Keychain.

## Considerados e rejeitados

- **Ingerir direto do Mac com service role, como faz o IQI:** os horários entrariam em BRT (+3h na chave, duplicando todas as visitas), a ingestão rodaria com a versão de código que estivesse no Mac e a service role ficaria em disco.
- **GitHub Actions ou cron na Vercel:** não alcançam o wvsa8, que só existe na rede interna.
- **Aceitar CSV no parser e no bucket:** mudaria o ETL e a política do bucket. Converter para xlsx no cliente mantém o pipeline intocado e o arquivo guardado no Storage reprocessável por `rerunUpload`.
- **Baixar só a empresa 23 (WAVE CO.):** o link devolveu vazio. Além disso, a lista de empresas deve continuar num lugar só, `tenants.config.prefixos_empresa` (ADR-024).

## Consequências

- `/uploads` ganha até ~15 linhas por dia, e só quando o conteúdo mudou (arquivo idêntico é deduplicado por `file_hash`). Por isso há badge e filtro de origem.
- Coleta parada aparece na app (`src/lib/coleta/situacao.ts`): âmbar com mais de 3 h sem dado novo em horário comercial (seg–sáb, 7h–19h de Brasília) e vermelho, "coleta automática parada", com mais de 24 h. À noite e no domingo, Mac fora da VPN é normal e não acende nada.
- O upload manual continua funcionando como contingência. Sobreposição com o coletor é segura pela chave natural (ADR-006).
