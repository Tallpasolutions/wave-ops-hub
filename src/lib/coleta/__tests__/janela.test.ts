import { describe, it, expect } from 'vitest'
import { calcularJanela, hojeNoFuso, somarDias, inicioDoMes, dividirPorMes, deveColetar } from '../janela'

describe('deveColetar', () => {
  const agora = new Date('2026-12-11T20:00:00Z')

  it('sem coleta nenhuma ainda, coleta', () => {
    expect(deveColetar({}, agora)).toBe(true)
  })

  it('coletou há 20 min: espera a hora fechar', () => {
    expect(deveColetar({ ultimoSucesso: '2026-12-11T19:40:00Z' }, agora)).toBe(false)
  })

  it('coletou há 55 min ou mais: coleta de novo', () => {
    expect(deveColetar({ ultimoSucesso: '2026-12-11T19:05:00Z' }, agora)).toBe(true)
  })

  it('a VPN voltou depois de horas fora: coleta na primeira tentativa', () => {
    expect(deveColetar({ ultimoSucesso: '2026-12-10T19:22:00Z' }, agora)).toBe(true)
  })

  it('falhou com rede há 5 min: espera, mesmo com a última coleta antiga', () => {
    expect(deveColetar({ ultimoSucesso: '2026-12-10T19:22:00Z', ultimaFalha: '2026-12-11T19:55:00Z' }, agora)).toBe(false)
  })

  it('falhou há mais de 15 min: tenta de novo', () => {
    expect(deveColetar({ ultimoSucesso: '2026-12-10T19:22:00Z', ultimaFalha: '2026-12-11T19:40:00Z' }, agora)).toBe(true)
  })
})

describe('dividirPorMes', () => {
  it('janela dentro de um mês fica inteira', () => {
    expect(dividirPorMes('2026-12-07', '2026-12-08')).toEqual([{ inicio: '2026-12-07', fim: '2026-12-08' }])
  })

  it('varredura do dia 5 vira um envio por mês, virando o ano', () => {
    expect(dividirPorMes('2026-12-01', '2027-01-05')).toEqual([
      { inicio: '2026-12-01', fim: '2026-12-31' },
      { inicio: '2027-01-01', fim: '2027-01-05' },
    ])
  })

  it('ontem + hoje no dia 1 também se divide', () => {
    expect(dividirPorMes('2026-11-30', '2026-12-01')).toEqual([
      { inicio: '2026-11-30', fim: '2026-11-30' },
      { inicio: '2026-12-01', fim: '2026-12-01' },
    ])
  })

  it('fevereiro termina no dia certo', () => {
    expect(dividirPorMes('2027-02-10', '2027-03-02')).toEqual([
      { inicio: '2027-02-10', fim: '2027-02-28' },
      { inicio: '2027-03-01', fim: '2027-03-02' },
    ])
  })
})

const AGORA = new Date('2026-12-08T15:00:00Z')

describe('calcularJanela', () => {
  it('primeira execução do dia varre o mês inteiro', () => {
    const j = calcularJanela('2026-12-08', { ultimaVarreduraMes: '2026-12-07', ultimoSucesso: '2026-12-08T13:00:00Z' }, AGORA)
    expect(j).toEqual({ inicio: '2026-12-01', fim: '2026-12-08', varreduraMes: true })
  })

  it('depois da varredura do dia, busca só ontem e hoje', () => {
    const j = calcularJanela('2026-12-08', { ultimaVarreduraMes: '2026-12-08', ultimoSucesso: '2026-12-08T14:00:00Z' }, AGORA)
    expect(j).toEqual({ inicio: '2026-12-07', fim: '2026-12-08', varreduraMes: false })
  })

  it('mais de um dia sem sucesso volta a varrer o mês', () => {
    const j = calcularJanela('2026-12-08', { ultimaVarreduraMes: '2026-12-08', ultimoSucesso: '2026-12-06T10:00:00Z' }, AGORA)
    expect(j.varreduraMes).toBe(true)
  })

  it('sem estado nenhum (primeira coleta da vida) varre o mês', () => {
    expect(calcularJanela('2026-12-08', {}, AGORA).varreduraMes).toBe(true)
  })

  it('até o dia 5 a varredura inclui o mês anterior, virando o ano', () => {
    const j = calcularJanela('2027-01-05', {}, new Date('2027-01-05T12:00:00Z'))
    expect(j).toEqual({ inicio: '2026-12-01', fim: '2027-01-05', varreduraMes: true })
  })

  it('a partir do dia 6 a varredura é só do mês corrente', () => {
    const j = calcularJanela('2027-01-06', {}, new Date('2027-01-06T12:00:00Z'))
    expect(j.inicio).toBe('2027-01-01')
  })

  it('ontem de um dia 1 é o último dia do mês anterior', () => {
    const j = calcularJanela('2026-12-01', { ultimaVarreduraMes: '2026-12-01', ultimoSucesso: '2026-12-01T12:00:00Z' }, new Date('2026-12-01T13:00:00Z'))
    expect(j).toEqual({ inicio: '2026-11-30', fim: '2026-12-01', varreduraMes: false })
  })
})

describe('datas da janela', () => {
  it('"hoje" é o de Brasília, mesmo quando o UTC já virou o dia', () => {
    expect(hojeNoFuso(new Date('2026-12-09T01:30:00Z'))).toBe('2026-12-08')
  })

  it('somarDias e inicioDoMes atravessam mês e ano', () => {
    expect(somarDias('2026-03-01', -1)).toBe('2026-02-28')
    expect(inicioDoMes('2026-01-15', 1)).toBe('2025-12-01')
  })
})
