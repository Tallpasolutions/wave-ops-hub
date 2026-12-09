# Glossário do Domínio — Wave Ops Hub

> Este é o vocabulário oficial do projeto. Toda discussão, código e documentação deve usar exatamente estes termos. Inconsistência terminológica é a primeira causa de bugs em sistemas de domínio complexo.

---

## Entidades do negócio

### Ordem de Serviço (OS)
A demanda do cliente final, identificada por um número único no sistema da Unetvale (`os_num`). Uma OS pode ser **resolvida em uma ou várias visitas**. Exemplos: cliente reportou sem conexão; cliente solicitou nova instalação; cliente pediu mudança de endereço.

**Não confundir com:** Visita.

**Estado consolidado de uma OS:**
- `aberta` — ainda sem nenhuma visita registrada
- `em_andamento` — tem uma ou mais visitas, nenhuma com sucesso ainda
- `resolvida` — tem ao menos uma visita com `sucesso = Sim`
- `cancelada` — descontinuada antes da resolução (raro)

### Visita
Uma execução individual da OS por um técnico em um momento específico. **Cada linha da planilha é uma visita.** Uma OS pode ter múltiplas visitas — por exemplo, primeira visita o cliente não estava em casa, segunda visita o técnico não tinha ferramenta, terceira visita resolveu.

**Chave natural:** `(tenant_id, os_num, data_execucao, tecnico_id)`.

### Técnico
Profissional que executa visitas em campo. Tem login próprio no sistema. Está vinculado a um único tenant. O nome cadastrado no sistema deve dar match com o nome usado pela Wave na planilha (após remoção do prefixo `WAVE - `).

### Tenant
Cliente da plataforma Tallpa. No início temos apenas Wave Telecom. Cada tenant tem seu próprio subdomínio (`<slug>.tallpa.com.br`), seus próprios usuários, suas próprias OSs e sua própria LPU.

### Usuário
Conta de acesso ao sistema, com `email + senha`, vinculada a um tenant (exceto super-admins Tallpa). Tem uma `role` que define o que pode fazer.

---

## Roles (papéis de acesso)

| Role | Quem | O que faz |
|---|---|---|
| `tallpa_owner` | Sócios Tallpa | Acesso global, gerencia tenants |
| `tenant_owner` | Donos da empresa cliente | Admin completo do tenant |
| `tenant_manager` | Gestores operacionais | Sobe planilha, configura LPU, aprova fechamento |
| `tenant_technician` | Técnicos | Vê apenas seus próprios dados |
| `tenant_supervisor` | Líder de equipe (técnico promovido) | Entra pelo portal do técnico; vê KPIs da equipe supervisionada e executa as supervisões de campo atribuídas a ele |

---

## Conceitos financeiros

### LPU (Lista de Preços Unitários)
Conjunto de regras que define **quanto pagar ao técnico por cada tipo de visita**. Uma LPU tem vigência (data início e fim) e contém múltiplas regras com prioridades. Quando uma LPU é substituída, o sistema mantém a antiga ativa para cálculos retroativos.

**Não confundir com:** o valor que a Unetvale paga à Wave (esse vem na coluna `Valor` da planilha e é receita, não custo).

### Regra LPU
Item individual da LPU. Define condições (finalidade + tipo atendimento + cidade + ...) e o valor a ser pago quando a visita atender as condições. Cada regra tem prioridade — regras mais específicas vencem regras genéricas.

### Payout
Valor calculado a ser pago ao técnico por **uma visita específica**. Cada visita tem zero ou um payout. O payout é calculado automaticamente pelo motor de regras a partir da LPU vigente na data da visita.

**Estados de um payout (10 estados):**

| Status | Significado |
|---|---|
| `pending_calculation` | Aguardando o match engine calcular |
| `pending_review` | Calculado, aguardando inclusão em fechamento |
| `pending` | Em fechamento aberto, aguardando aprovação |
| `approved` | Aprovado para pagamento |
| `paid` | Pagamento registrado — estado final |
| `no_rule_match` | Nenhuma regra LPU se aplica |
| `pending_classification` | Motivo da visita pendente classificação pelo gestor |
| `conflict` | Múltiplas regras com mesma prioridade casaram |
| `override` | Gestor alterou o valor manualmente (motivo obrigatório) |
| `contestado` | Técnico contestou o valor — aguarda resolução da Wave. **Travado contra recálculo** |

### Contestação
Discordância do técnico sobre o valor de um payout. Aberta pelo próprio técnico, a qualquer momento,
direto de `/visitas` ou durante a conferência do fechamento em `/aprovacoes` — só **uma aberta por
payout**. Enquanto aberta: payout em `contestado` (travado contra recálculo) e o fechamento do
período **não pode ser aprovado**. A Wave resolve com uma resposta e, opcionalmente, um novo valor
(vira `override`); o técnico é notificado com a pontuação antes → depois e reconfere.
Ver [ADR-013](./architecture/ADR-013-aprovacao-contestacao-tecnico.md).

### Conferência do técnico
Etapa entre "Solicitar aprovação" e a aprovação final da Wave: cada técnico aprova ou contesta seu
período em `/aprovacoes`. O estado por técnico fica em `closing_technician_reviews`
(`pendente` | `aprovado` | `contestado`). Revisão `pendente` **alerta** mas não bloqueia;
contestação aberta **bloqueia** a aprovação do fechamento.

### Pontos (`pts`)
Unidade em que os valores aparecem no **painel do técnico** (ex.: "135 pts"). É o mesmo número do
payout em reais, apresentado sem símbolo de moeda. Nas telas do gestor os mesmos valores aparecem
sempre em R$.

### Fechamento mensal
Consolidação dos payouts de um mês para aprovação e pagamento. Criado automaticamente pelo sistema ao calcular o primeiro payout de um período. Apenas `tenant_owner` ou `tenant_manager` podem aprovar.

**Lifecycle:** `aberto` → `aguardando_aprovacao` → `aprovado` → `pago`

Estado especial `reaberto`: gestor pode reabrir um fechamento aprovado (não pago) para corrigir payouts. Exige motivo obrigatório de mínimo 20 caracteres. Payouts `paid` nunca são revertidos — apenas `approved` volta para `pending`.

Relatórios (Excel consolidado, PDF consolidado, PDF individual por técnico) ficam disponíveis para download a partir do estado `aprovado`.

### Margem (interno Tallpa, opcional para tenant)
Diferença entre o valor recebido (Unetvale → Wave) e o valor pago (Wave → técnico). Calculada por OS, por técnico, por tipo, por cidade.

### Deixado na mesa
Valor de payout que o técnico **deixou de receber** por falha atribuível a ele. Calculado apenas para visitas com motivo categorizado como `falha_tecnico`. Mostrado no portal do técnico se o gestor habilitar.

**Exemplo:** Visita com motivo "Endereço não encontrado" — categorizado como falha do técnico — vale R$ 80 pela LPU se desse certo. O técnico recebeu R$ 0 (não paga improdutiva nesse motivo). **Deixado na mesa = R$ 80.**

### Ticket médio por OS
Receita total do período (soma de `valor_recebido_unetvale` de todas as visitas) **dividida pelo número de OSs distintas** (`os_num` únicos), não por visitas. Reflete o valor médio que a Unetvale paga por ordem de serviço. Definido na Sprint 13 (Fase B) para reconciliar o dashboard com as páginas `/oss` e `/pagamentos`.

**Métricas de volume no dashboard:**
- **Total de OSs** = contagem de `os_num` distintos (mesma base de `/oss`).
- **Visitas** = número de linhas/execuções (uma OS pode ter várias). É a base de "taxa de finalização", "improdutividade" e das quebras por finalidade/cidade.

---

## Conceitos técnicos do domínio

### Improdutiva
Visita que não resolveu a OS. Pode pagar valor reduzido ou zero, dependendo do motivo. **Improdutividade NÃO é sinônimo de "sem sucesso"** — uma visita pode não ter sucesso por motivo externo (chuva) e ainda ser considerada produtiva o suficiente pra pagar improdutiva.

### Motivo de não-conclusão
Razão pela qual uma visita não teve sucesso. Cada motivo tem uma **categoria** que define a política de pagamento.

**Categorias:**
- `falha_tecnico` — técnico não conseguiu por falha própria (ex: não achou endereço, sem tempo). **Não paga.**
- `falha_cliente` — cliente impediu a conclusão (ex: ausente, recusou). **Paga improdutiva.**
- `forca_maior` — eventos incontroláveis (ex: chuva). **Paga improdutiva.**
- `falha_sistema` — falha externa (ex: OS criada errada, sem viabilidade Unetvale). **Paga improdutiva.**

A categoria de cada motivo é configurada pelo gestor Wave em uma tela específica. A primeira vez que um motivo aparece em uma planilha sem estar cadastrado, fica `pendente_classificacao`.

### Match engine
Algoritmo que, dada uma visita, encontra a regra LPU aplicável. Avalia regras em ordem de prioridade (mais específicas primeiro). Se nenhuma regra bate, a visita fica como `payout_pendente_revisao`.

### Ponto adicional
Modificador na coluna Z (`explicacao_valor`), no formato `(+73 * N ponto(s) adicional(is))`, que soma um acréscimo fixo de **R$ 36 por ponto** sobre o valor-base do serviço (instalação, condomínio, cabeamento). Ex.: instalação subterrânea 135 + 1 ponto = 171. Homologação é a exceção (+R$ 44, já embutido no mapa — ver [Homologação]). O acréscimo de domingo/feriado incide sobre base + ponto. Ver [ADR-016](./architecture/ADR-016-ajustes-coluna-z.md).

### Homologação
Atendimento identificado pela coluna Z (`explicacao_valor` começa com "Homologa..."), não pela finalidade — a mesma finalidade de instalação pode ser uma instalação real ou uma homologação. A Unetvale paga uma taxa fixa e o técnico recebe um **repasse fixo por valor da Unetvale** (base R$ 64,46 → R$ 35; dobrado R$ 128,92 → R$ 70; +1 ponto adicional R$ 142,23 → R$ 79). O gestor mantém o mapa em `/homologacao`. Precede a LPU no cálculo. Ver [ADR-015](./architecture/ADR-015-homologacao-repasse.md).

### LPU por técnico
Tabela alternativa de preços (ex.: "SEM AUXILIAR", com valores menores) que vale **apenas para os
técnicos escolhidos pelo gestor**, em vez da LPU padrão do tenant. O vínculo fica em
`technician_lpu` (migration 0023) e o motor resolve a LPU aplicável **por técnico** antes de casar
as regras. Ver [ADR-014](./architecture/ADR-014-lpu-por-tecnico.md) e
[`domain/06-lpu-por-tecnico.md`](./domain/06-lpu-por-tecnico.md).

### IQI (Índice de Qualidade / reincidência)
Indicador **da Unetvale**, não calculado por nós: percentual de contratos que voltaram a abrir OS
(reincidência) por técnico e competência mensal. É raspado do sistema da Unetvale e persistido em
`iqi_snapshots`, casando pelo `technicians.codigo_unetvale`. Sempre exibido como
**as-of `synced_at`** (última sincronização), nunca como tempo real. O gestor vê a equipe em
`/produtividade`; o técnico vê só o próprio em `/iqi`.
Ver [ADR-012](./architecture/ADR-012-iqi-ingestao-scraping.md).

### Receita zerada (sem repasse automático)
Visita **com sucesso** cuja receita da Unetvale veio **R$ 0,00**: a Unetvale não faturou aquela
linha — o caso típico é a OS ter sido fechada por outro técnico, e a receita ter ido para a linha
dele. Desde 03/08/2026 isso **não gera repasse automático**: o payout sai R$ 0,00 e o técnico
contesta pelo app se entender que deve receber. A regra precede homologação, coluna Z, cabeamento
e LPU — todas pagariam pelo serviço descrito, ignorando a receita. `null` (receita desconhecida)
**não** é zero. Ver [ADR-020](./architecture/ADR-020-receita-zerada-sem-repasse.md) e a
[ordem de precedência](./domain/03-payout.md#ordem-de-precedência-do-cálculo).

### Alteração da Unetvale (glosa)
Mudança de valor que a Unetvale faz **depois** de já ter informado outro para a mesma OS. A causa
que o sistema registra é a **abertura de OS de garantia**, em que a Unetvale reduz o que paga por
um serviço já executado (nos 4 casos de julho/2026, exatamente **−R$ 60,50**). Fica em
`unetvale_alteracoes`, aparece em `/alteracoes` e notifica: sempre o gestor, e o técnico só quando
os **pontos dele** mudam. O registro **não** altera payout — quem decide é a Wave, e o técnico
contesta pelo app. Ver [ADR-021](./architecture/ADR-021-alteracoes-unetvale-garantia.md).

⚠️ Não confundir com o campo `garantia` da planilha: ele existe, mas a Unetvale **nunca o
preenche** (0 de 2.345 visitas), e por isso não serve para identificar OS de garantia.

### Fora de escopo (`fora_escopo`)
Visita cuja finalidade é de **infraestrutura** (manutenção de rede, troca de poste, massiva etc.):
não é serviço de campo remunerado pela LPU do técnico. É marcada na ingestão a partir de
`tenants.config.finalidades_infra` e **não gera payout** nem entra nos indicadores operacionais.
Ver [ADR-008](./architecture/ADR-008-exclusao-finalidades-infra.md).

### Empresa (prefixo do técnico)
A Unetvale atende por várias empresas, e a planilha identifica cada uma só pelo prefixo da coluna
Técnico (`WAVE - Fulano`, `JVM - Fulano`). Ficam as linhas de `tenants.config.prefixos_empresa`; as
demais são descartadas na ingestão e nunca entram no sistema. Diferente de **fora de escopo**, que é
dado da própria empresa que não conta nos indicadores. Ver
[ADR-024](./architecture/ADR-024-filtro-outras-empresas.md).

### Notificação
Aviso in-app na sineta, por usuário (`notifications`, RLS `notif_own`). Entregue **em tempo real**
via Supabase Realtime (com o app aberto) e por **Web Push** (com o app fechado). Notificações que
cruzam usuários (técnico ↔ gestores) são escritas pelo service role em
`src/lib/notifications/notify.ts` — nunca inserir em `notifications` direto. O push sai do mesmo
`notify.ts`, logo após o insert. Ver [ADR-017](./architecture/ADR-017-notificacoes-realtime.md)
(realtime) e [ADR-018](./architecture/ADR-018-push-app-fechado.md) (push).

### App do técnico (PWA / TWA)
A área do técnico é uma **PWA** instalável (manifest em `src/app/manifest.ts`, service worker em
`public/sw.js`, ícones em `public/icons/`) e também é distribuída como **APK Android** por sideload,
empacotada como **TWA** (Trusted Web Activity) — uma casca que abre `wave.tallpa.com.br` em tela
cheia. Não é app nativo: é o mesmo Next.js no ar. O `packageId` do APK é `br.com.tallpa.wave.twa`
e o vínculo app↔domínio é o `assetlinks.json` em `public/.well-known/`. Runbook do build em
[`docs/manual-steps/apk-tecnico-twa.md`](./manual-steps/apk-tecnico-twa.md).

### Web Push / VAPID
Canal de notificação do navegador que entrega mesmo com o app fechado, pelo push service do Chrome
para o service worker. Assinatura por dispositivo em `push_subscriptions` (RLS `push_own`); envio
server-side em `src/lib/push/send.ts` com chaves **VAPID** (não usa Firebase/FCM). Ver
[ADR-018](./architecture/ADR-018-push-app-fechado.md).

### Content hash
Hash SHA-256 dos campos relevantes de uma visita. Usado para detectar mudanças entre uploads. Se uma visita já existe e o hash mudou, é considerada **alterada** e gera entrada de auditoria.

### Idempotência
Propriedade de uma operação que pode ser executada múltiplas vezes com o mesmo resultado final. **Toda ingestão de planilha é idempotente.** Subir o mesmo arquivo duas vezes não duplica nada.

### Upload
Registro de uma submissão de planilha. Cada upload tem `arquivo_original`, `file_hash`, `período_inicio`, `período_fim`, `status` e contadores (`inseridas`, `atualizadas`, `ignoradas`, `erros`).

### Coletor
Script que roda no Mac da Tallpa (`scripts/collect-operacional.ts`, agendado de hora em hora pelo launchd). Baixa o "Relatório Total" do Operacional8 no wvsa8 e envia à rota `/api/ingest/unetvale`, que processa igual ao upload manual. Uploads feitos por ele têm `origem = 'coletor'` e aparecem como **Automático** em `/uploads`. Cada execução fica em `coletor_execucoes` e alimenta o aviso "Dados atualizados às HH:MM". Só alcança o wvsa8 na rede interna ou pela VPN. Ver [ADR-026](./architecture/ADR-026-coleta-automatica-operacional8.md).

### Token de ingestão
Credencial do coletor (`ingest_tokens`). O banco guarda só o SHA-256, e o token pertence a um tenant e a um usuário, que aparece como autor dos uploads automáticos. Revogável por `revoked_at`.

---

## Supervisão de campo

> Módulo isolado do cálculo. **Nada aqui entra em payout, LPU, ETL, dashboard, ranking,
> contagem ou fechamento.** Ver [ADR-022](./architecture/ADR-022-supervisao-de-campo.md).

### Supervisão de campo
Acompanhamento presencial de um técnico por um supervisor, **agendado pelo gestor**
(técnico + data + supervisor responsável) e executado em campo pelo celular. Percorre os
ciclos `agendada → em_execucao → concluida`, ou `cancelada` a partir de qualquer um dos
dois primeiros. É **independente da OS**: não é uma visita, não tem `os_num` próprio e não
aparece em nenhum indicador operacional. O técnico supervisionado **não** vê a supervisão
dele nem é notificado sobre ela.

### Checklist
Conjunto de itens de verificação que o supervisor responde em campo. O **template** é
configurado pelo gestor por tenant (`supervision_checklist_items`) e pode mudar a qualquer
momento; a supervisão carrega uma **cópia congelada** dele, feita no agendamento
(`supervision_answers`). Editar o template nunca altera supervisão já agendada.

### Item de checklist
Uma linha do template: título, descrição opcional, categoria agrupadora, `ordem` e `peso`
(padrão 1). Itens **nunca são apagados** — desativar é `ativo = false`, o que preserva o
histórico. O peso existe para o gestor marcar um item como crítico sem mudar a fórmula da
nota.

### Conforme / Não conforme / Não se aplica
As três respostas possíveis a um item. **`nao_se_aplica` fica fora do numerador e do
denominador** da nota — "não avaliado" não é "reprovado". Resposta ausente (`null`) é um
item **pendente**, e concluir a supervisão exige zero pendentes.

### Nota (da supervisão)
Número de 0 a 100 calculado na conclusão: `100 × (peso dos conformes) / (peso dos conformes
+ não conformes)`. É **gravada** em `field_supervisions.nota`, nunca recalculada em leitura
— mesmo princípio de `payouts.valor_calculado`. Sem nenhum item avaliável, a nota é `null`
e a tela mostra "—", **nunca `0`**. Não se confunde com **pontos (`pts`)**, que são payout.

### Parecer
Julgamento final do supervisor, independente da nota: `aprovado`,
`aprovado_com_ressalvas`, `reprovado` ou `reciclagem_recomendada`. A nota mede o checklist;
o parecer é a avaliação de quem esteve lá. Uma supervisão pode ter nota alta e parecer com
ressalva.

### OS mencionada (`os_num_referencia`)
Número de OS que o supervisor anota para registrar o que o técnico estava executando
durante a supervisão. É **anotação de contexto, sem chave estrangeira**: não vincula a
supervisão à OS, não entra na consolidação e não afeta `total_visitas`.

---

## Ações do sistema

### Ingestão
Processo de receber uma planilha, parsear, normalizar, deduplicar e gravar no banco. Roda em Server Action chamada após upload no Supabase Storage.

### Consolidação de OS
Recálculo dos campos derivados de uma OS (`status_consolidado`, `data_resolucao`, `total_visitas`, `custo_total`) a partir de suas visitas. Trigger automático após qualquer insert/update de visita.

### Recálculo de payouts
Aplicação do match engine sobre todas as visitas de um período afetado por um upload. Roda em background após ingestão, ou manualmente pelo gestor.

### Aprovação de fechamento
Ação que muda todos os payouts pendentes de um período pra `aprovado`. Apenas `tenant_owner` ou `tenant_manager`. Gera registro de auditoria com timestamp e usuário.

---

## Convenções de nomenclatura no código

| Conceito | Nome em código |
|---|---|
| Ordem de Serviço | `serviceOrder` (singular), `serviceOrders` (coleção) |
| Visita | `visit`, `visits` |
| Técnico | `technician`, `technicians` |
| Tenant | `tenant`, `tenants` |
| LPU | `lpu`, `lpus` |
| Regra LPU | `lpuRule`, `lpuRules` |
| Payout | `payout`, `payouts` |
| Motivo | `reason`, `reasons` (não `motivo`, mantemos inglês no código) |
| Fechamento | `monthlyClosing`, `monthlyClosings` |
| Upload | `upload`, `uploads` |
| Supervisão de campo | `fieldSupervision`, `fieldSupervisions` |
| Item de checklist | `checklistItem`, `checklistItems` |
| Resposta do checklist | `answer`, `answers` |

**No banco** os nomes são `snake_case` (`service_orders`, `lpu_rules`, etc). **No código TypeScript** são `camelCase`. **Drizzle faz a conversão automática.**

---

## Termos a EVITAR

❌ "Chamado" → use **OS** ou **ordem de serviço**
❌ "Atendimento" → use **visita** quando se refere à execução individual
❌ "Comissão" → use **payout**
❌ "Tabela de preços" → use **LPU**
❌ "Cliente" (ambíguo) → use **tenant** (cliente da plataforma) ou **usuário final** (cliente da Wave)
❌ "Pendente" sem contexto → especifique: `pendente_aprovacao`, `pendente_revisao`, etc.
❌ "OS de supervisão" → use **supervisão de campo**. Supervisão **não é uma OS** e não tem `os_num` próprio (ADR-022)
❌ "Nota" sem contexto → a nota da supervisão é de 0 a 100 e não é dinheiro; o que o técnico recebe são **pontos (`pts`)** ou **payout**
