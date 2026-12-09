// Janela de datas que o coletor do Mac pede ao wvsa8 a cada execução (ADR-026). Puro, sem IO,
// para poder ser testado e importado pelo script em scripts/collect-operacional.ts.

export const FUSO_OPERACAO = 'America/Sao_Paulo'
const DIA_LIMITE_MES_ANTERIOR = 5
const UM_DIA_MS = 24 * 3600 * 1000

export type EstadoColeta = {
  ultimoSucesso?: string
  ultimaVarreduraMes?: string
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
