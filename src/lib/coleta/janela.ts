// Janela de datas que o coletor do Mac pede ao wvsa8 a cada execução (ADR-026). Puro, sem IO,
// para poder ser testado e importado pelo script em scripts/collect-operacional.ts.

export const FUSO_OPERACAO = 'America/Sao_Paulo'
const DIA_LIMITE_MES_ANTERIOR = 5
const UM_DIA_MS = 24 * 3600 * 1000

export type EstadoColeta = {
  ultimoSucesso?: string
  ultimaVarreduraMes?: string
  // Última falha com o wvsa8 alcançável (login, relatório, envio). Fora de alcance não conta.
  ultimaFalha?: string
}

// O launchd acorda o coletor a cada 5 min para a coleta retomar logo que a VPN volta; quem decide
// se a vez é de coletar é esta função. Com o wvsa8 respondendo, uma coleta por hora basta
// (55 min de folga para o relógio do launchd não pular uma hora inteira). Depois de uma falha com
// rede, espera 15 min para não martelar o wvsa8 nem a Vercel.
const INTERVALO_COLETA_MS = 55 * 60 * 1000
const ESPERA_APOS_FALHA_MS = 15 * 60 * 1000

export function deveColetar(estado: EstadoColeta, agora: Date): boolean {
  const desde = (iso?: string) => (iso ? agora.getTime() - new Date(iso).getTime() : Infinity)
  if (desde(estado.ultimaFalha) < ESPERA_APOS_FALHA_MS) return false
  return desde(estado.ultimoSucesso) >= INTERVALO_COLETA_MS
}

export type Janela = { inicio: string; fim: string; varreduraMes: boolean }

// "Hoje" da operação é o de Brasília: às 22h BRT o UTC já está no dia seguinte.
export function hojeNoFuso(agora: Date, fuso: string = FUSO_OPERACAO): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: fuso }).format(agora)
}

export function somarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

export function inicioDoMes(iso: string, mesesAtras = 0): string {
  const [ano, mes] = iso.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(ano, mes - 1 - mesesAtras, 1, 12)).toISOString().slice(0, 10)
}

// Um envio por mês do calendário: o mês inteiro de todas as empresas já ocupa metade do limite
// de 4,5 MB por requisição da Vercel, e a varredura até o dia 5 pega dois meses.
export function dividirPorMes(inicio: string, fim: string): Array<{ inicio: string; fim: string }> {
  const partes: Array<{ inicio: string; fim: string }> = []
  let atual = inicio
  while (atual <= fim) {
    const ultimoDoMes = somarDias(inicioDoMes(atual, -1), -1)
    const fimParte = ultimoDoMes < fim ? ultimoDoMes : fim
    partes.push({ inicio: atual, fim: fimParte })
    atual = somarDias(fimParte, 1)
  }
  return partes
}

// De hora em hora basta ontem + hoje. Uma vez por dia, ou depois de um dia sem sucesso (Mac
// desligado, fora da VPN), busca o mês inteiro para pegar o que a Unetvale corrigiu depois.
// Até o dia 5 inclui o mês anterior, que ainda recebe ajuste de valor; as travas por payout
// (approved/paid/contestado/override) protegem o que já foi conferido.
export function calcularJanela(hoje: string, estado: EstadoColeta, agora: Date): Janela {
  const semSucessoRecente =
    !estado.ultimoSucesso || agora.getTime() - new Date(estado.ultimoSucesso).getTime() > UM_DIA_MS
  const varreduraMes = estado.ultimaVarreduraMes !== hoje || semSucessoRecente

  if (!varreduraMes) return { inicio: somarDias(hoje, -1), fim: hoje, varreduraMes }

  const dia = Number(hoje.slice(8, 10))
  const inicio = dia <= DIA_LIMITE_MES_ANTERIOR ? inicioDoMes(hoje, 1) : inicioDoMes(hoje)
  return { inicio, fim: hoje, varreduraMes }
}
