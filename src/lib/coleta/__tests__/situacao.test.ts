import { describe, it, expect } from 'vitest'
import { situacaoColeta, type ExecucaoResumo } from '../situacao'

const ok = (iso: string): ExecucaoResumo => ({ iniciado_em: iso, resultado: 'sucesso', mensagem: null })
const erro = (iso: string, mensagem: string): ExecucaoResumo => ({ iniciado_em: iso, resultado: 'erro', mensagem })

// 08/12/2026 é terça; 14:00 BRT = 17:00 UTC.
const TERCA_14H = new Date('2026-12-08T17:00:00Z')

describe('situacaoColeta', () => {
  it('sem execução nenhuma, o coletor não está em uso e nada aparece', () => {
    expect(situacaoColeta([], TERCA_14H)).toBeNull()
  })

  it('simulação não conta como coleta', () => {
    expect(situacaoColeta([{ iniciado_em: '2026-12-08T16:00:00Z', resultado: 'simulacao', mensagem: null }], TERCA_14H)).toBeNull()
  })

  it('coleta de 1 h atrás está em dia', () => {
    const s = situacaoColeta([ok('2026-12-08T16:00:00Z')], TERCA_14H)
    expect(s).toEqual({ nivel: 'ok', atualizadoEm: new Date('2026-12-08T16:00:00Z'), ultimoErro: null })
  })

  it('"sem mudança" também deixa os dados em dia', () => {
    const s = situacaoColeta([{ iniciado_em: '2026-12-08T16:30:00Z', resultado: 'sem_mudanca', mensagem: null }], TERCA_14H)
    expect(s!.nivel).toBe('ok')
  })

  it('mais de 3 h em horário comercial fica atrasada, com o motivo do último erro', () => {
    const s = situacaoColeta([erro('2026-12-08T16:00:00Z', 'Login no wvsa8 recusado'), ok('2026-12-08T12:00:00Z')], TERCA_14H)
    expect(s).toEqual({ nivel: 'atrasada', atualizadoEm: new Date('2026-12-08T12:00:00Z'), ultimoErro: 'Login no wvsa8 recusado' })
  })

  it('mais de 3 h à noite não acende (Mac fora da VPN é normal)', () => {
    const s = situacaoColeta([ok('2026-12-08T21:00:00Z')], new Date('2026-12-09T02:00:00Z'))
    expect(s!.nivel).toBe('ok')
  })

  it('mais de 3 h no domingo não acende', () => {
    const s = situacaoColeta([ok('2026-12-13T12:00:00Z')], new Date('2026-12-13T18:00:00Z'))
    expect(s!.nivel).toBe('ok')
  })

  it('mais de 24 h fica parada a qualquer hora', () => {
    const s = situacaoColeta([ok('2026-12-07T01:00:00Z')], new Date('2026-12-08T03:00:00Z'))
    expect(s!.nivel).toBe('parada')
  })

  it('só erros desde sempre também é parada', () => {
    const s = situacaoColeta([erro('2026-12-08T16:00:00Z', 'falhou')], TERCA_14H)
    expect(s).toEqual({ nivel: 'parada', atualizadoEm: null, ultimoErro: 'falhou' })
  })
})
