// Quão atuais estão os dados que chegam pelo coletor do Mac (ADR-026). Puro, para teste.
//
// O coletor só alcança o wvsa8 com o Mac na rede interna ou na VPN; à noite e no domingo ficar
// sem coleta é normal. Por isso o atraso de 3 h só acende em horário comercial, e o "parada"
// (24 h) acende sempre — é o aviso que faltou no IQI, que mostrou verde com 24 falhas seguidas.

import { FUSO_OPERACAO } from './janela'

const HORA_MS = 3600 * 1000
const ATRASO_COMERCIAL_MS = 3 * HORA_MS
const PARADA_MS = 24 * HORA_MS
const INICIO_EXPEDIENTE = 7
const FIM_EXPEDIENTE = 19

export type NivelColeta = 'ok' | 'atrasada' | 'parada'

export type SituacaoColeta = {
  nivel: NivelColeta
  // Instante da última coleta que deixou os dados em dia (sucesso ou sem mudança).
  atualizadoEm: Date | null
  // Mensagem da última execução quando ela foi erro, para a tela dizer o porquê.
  ultimoErro: string | null
}

export type ExecucaoResumo = { iniciado_em: string; resultado: string; mensagem: string | null }

function emExpediente(agora: Date): boolean {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO_OPERACAO,
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(agora)
  const dia = partes.find((p) => p.type === 'weekday')?.value
  const hora = Number(partes.find((p) => p.type === 'hour')?.value)
  return dia !== 'Sun' && hora >= INICIO_EXPEDIENTE && hora < FIM_EXPEDIENTE
}

// `execucoes` em ordem decrescente de início. Simulações não contam: não gravam nada.
export function situacaoColeta(execucoes: ExecucaoResumo[], agora: Date): SituacaoColeta | null {
  const reais = execucoes.filter((e) => e.resultado !== 'simulacao')
  if (reais.length === 0) return null

  const ultimaOk = reais.find((e) => e.resultado === 'sucesso' || e.resultado === 'sem_mudanca')
  const atualizadoEm = ultimaOk ? new Date(ultimaOk.iniciado_em) : null
  const ultimoErro = reais[0]!.resultado === 'erro' ? reais[0]!.mensagem : null

  const idade = atualizadoEm ? agora.getTime() - atualizadoEm.getTime() : Infinity
  let nivel: NivelColeta = 'ok'
  if (idade > PARADA_MS) nivel = 'parada'
  else if (idade > ATRASO_COMERCIAL_MS && emExpediente(agora)) nivel = 'atrasada'

  return { nivel, atualizadoEm, ultimoErro }
}
