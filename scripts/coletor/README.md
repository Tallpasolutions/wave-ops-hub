# Coletor automático do Operacional8 (Mac)

O coletor baixa de hora em hora o "Relatório Total" do wvsa8 e envia para o Hub, que processa igual ao upload manual. Decisões em [ADR-026](../../docs/architecture/ADR-026-coleta-automatica-operacional8.md).

Ele só funciona com o Mac **na rede interna ou na VPN**. Fora delas, a execução registra "fora de alcance" no log e termina sem erro. A primeira execução com rede busca de novo o mês inteiro, então nada se perde.

## O que precisa existir

| Onde | O quê |
|---|---|
| Supabase | Migration `0048_coleta_automatica.sql` aplicada e deploy da branch com a rota `/api/ingest/unetvale` |
| Keychain `wave-coletor-wvsa8` | Conta = usuário do wvsa8, senha = senha do wvsa8 |
| Keychain `wave-coletor-token` | Token de ingestão (o banco guarda só o hash) |
| Node 24 | `brew install node@24` |

## Instalação

```bash
# 1. Usuário e senha do wvsa8 (pergunta os dois; a senha não aparece nem fica no histórico)
scripts/coletor/configurar-wvsa8.sh

# 2. Token de ingestão: guarda no Keychain e imprime o SQL com o hash para o SQL Editor
scripts/coletor/gerar-token.sh seu-email-no-hub@exemplo.com

# 3. Empacota o coletor em ~/Library/Application Support/wave-coletor/coletor.mjs
scripts/coletor/instalar.sh
```

### Portão: simular antes de gravar

O coletor só passa a gravar depois que a simulação de períodos que já entraram pelo upload manual mostrar inserções e atualizações perto de zero, com cada exceção explicada. A simulação não grava nada: nem visita, nem upload, nem motivo.

```bash
node ~/Library/Application\ Support/wave-coletor/coletor.mjs --dry-run --inicio=2026-11-01 --fim=2026-11-30
node ~/Library/Application\ Support/wave-coletor/coletor.mjs --dry-run --inicio=2026-12-01 --fim=2026-12-08
```

A resposta traz `counts` (inserir, atualizar, ignorar), `simulacao.inserir` com amostras de visitas novas e `simulacao.atualizar` com o campo, o valor no banco e o valor da planilha.

### Ligar a coleta de hora em hora

```bash
scripts/coletor/instalar.sh --agendar
```

O launchd chama o coletor a cada 5 minutos, mas ele só coleta de fato uma vez por hora. Nas outras chamadas sai na hora, sem tocar na rede. Fora da VPN, ele tenta a cada 5 minutos e **retoma sozinho em até 5 minutos depois que a conexão volta** ou que o Mac acorda. Se ficou mais de 24 h sem coletar, busca o mês inteiro. Depois de um erro com rede (wvsa8 ou Vercel fora do ar), espera 15 minutos antes de tentar de novo.

## Dia a dia

- Log: `~/Library/Logs/wave-coletor.log`. A saída do launchd fica em `wave-coletor.launchd.log`.
- Estado: `~/Library/Application Support/wave-coletor/estado.json` guarda a última coleta com sucesso, a última varredura do mês e as falhas seguidas.
- Depois de **3 falhas seguidas** com rede, o macOS mostra uma notificação. Cada falha também chega ao Hub, que a mostra no indicador de atualização.
- Janela coletada: ontem e hoje a cada hora. Na primeira execução do dia, ou depois de 24 h sem sucesso, o mês inteiro. Até o dia 5, também o mês anterior.
- Rodar na mão, sem esperar a vez: `node ~/Library/Application\ Support/wave-coletor/coletor.mjs --agora`.
- Mudou o código do coletor? Rode `scripts/coletor/instalar.sh --agendar` de novo.

## Trocar a senha do wvsa8

```bash
scripts/coletor/configurar-wvsa8.sh
```

O script pergunta se deve substituir o que já está guardado.

## Desligar e revogar

```bash
scripts/coletor/desinstalar.sh
```

Para invalidar o token (Mac perdido, troca de máquina), rode no SQL Editor:

```sql
UPDATE ingest_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND label LIKE 'Coletor Mac%';
```

Depois apague a cópia local com `security delete-generic-password -s wave-coletor-token`.

Para desfazer uploads do coletor, use `uploads.origem = 'coletor'`. As visitas de cada upload ficam ligadas a ele por `upload_id`.
