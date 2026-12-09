import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('server-only', () => ({}))

const runIngestor = vi.fn()
vi.mock('@/lib/etl', () => ({ run: (...args: unknown[]) => runIngestor(...args) }))

const ingerirUpload = vi.fn()
vi.mock('@/lib/uploads/process-stored-upload', () => ({
  ingerirUpload: (...args: unknown[]) => ingerirUpload(...args),
}))

import { receberEnvio, hashToken, EnvioSchema, type TokenColetor } from '../receber-envio'

const TOKEN: TokenColetor = { id: 'tok-1', tenantId: 'tenant-1', userId: 'user-1', tenantSlug: 'wave' }
const ENVIO = { janelaInicio: '2026-12-07', janelaFim: '2026-12-08', linhas: 1868 }
const XLSX_FALSO = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02])
const COUNTS = { inseridas: 3, atualizadas: 1, ignoradas: 170, erros: 0 }
const WARNINGS = { unmatchedTechnicians: [], newReasons: [], outrasEmpresas: { JVM: 266 } }

type Cenario = {
  ultimaExecucaoHaMs?: number
  processando?: boolean
  existente?: string
  storageError?: string
}

type Gravacao = { tabela: string; op: 'insert' | 'update' | 'delete'; payload?: unknown }

function fakeAdmin(cenario: Cenario = {}) {
  const gravacoes: Gravacao[] = []
  const storageUpload = vi.fn().mockResolvedValue({
    error: cenario.storageError ? { message: cenario.storageError } : null,
  })

  function builder(tabela: string) {
    const estado = { processing: false }
    const b: Record<string, unknown> = {}
    const chain = () => b
    b.select = chain
    b.order = chain
    b.limit = chain
    b.gte = chain
    b.in = chain
    b.eq = (col: string, val: unknown) => {
      if (col === 'status' && val === 'processing') estado.processing = true
      return b
    }
    b.maybeSingle = async () => {
      if (tabela === 'coletor_execucoes') {
        return {
          data:
            cenario.ultimaExecucaoHaMs === undefined
              ? null
              : { iniciado_em: new Date(Date.now() - cenario.ultimaExecucaoHaMs).toISOString() },
          error: null,
        }
      }
      if (tabela === 'uploads') return { data: cenario.existente ? { id: cenario.existente } : null, error: null }
      return { data: null, error: null }
    }
    b.single = async () => ({ data: { id: 'up-novo' }, error: null })
    b.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve({
        data: tabela === 'uploads' && estado.processing && cenario.processando ? [{ id: 'up-preso' }] : [],
        error: null,
      }).then(resolve)
    b.insert = (payload: unknown) => {
      gravacoes.push({ tabela, op: 'insert', payload })
      return b
    }
    b.update = (payload: unknown) => {
      gravacoes.push({ tabela, op: 'update', payload })
      return b
    }
    b.delete = () => {
      gravacoes.push({ tabela, op: 'delete' })
      return b
    }
    return b
  }

  const admin = {
    from: (t: string) => builder(t),
    storage: { from: () => ({ upload: storageUpload }) },
  } as unknown as SupabaseClient

  const execucoes = () =>
    gravacoes
      .filter((g) => g.tabela === 'coletor_execucoes' && g.op === 'insert')
      .map((g) => g.payload as Record<string, unknown>)

  return { admin, gravacoes, storageUpload, execucoes }
}

beforeEach(() => {
  runIngestor.mockReset()
  ingerirUpload.mockReset()
})

describe('receberEnvio', () => {
  it('recusa envio a menos de 1 minuto do anterior', async () => {
    const { admin, execucoes } = fakeAdmin({ ultimaExecucaoHaMs: 20_000 })
    const r = await receberEnvio({ admin, token: TOKEN, envio: ENVIO, arquivo: XLSX_FALSO, dryRun: false })
    expect(r.resultado).toBe('rapido_demais')
    expect(execucoes()).toEqual([])
    expect(ingerirUpload).not.toHaveBeenCalled()
  })

  it('registra o erro relatado pelo Mac sem ingerir nada', async () => {
    const { admin, execucoes } = fakeAdmin()
    const r = await receberEnvio({
      admin,
      token: TOKEN,
      envio: { ...ENVIO, erro: 'Login no wvsa8 recusado' },
      arquivo: null,
      dryRun: false,
    })
    expect(r).toEqual({ resultado: 'erro', mensagem: 'Login no wvsa8 recusado' })
    expect(execucoes()).toMatchObject([{ resultado: 'erro', mensagem: 'Login no wvsa8 recusado', tenant_id: 'tenant-1' }])
    expect(ingerirUpload).not.toHaveBeenCalled()
  })

  it('recusa arquivo que não é xlsx', async () => {
    const { admin, gravacoes } = fakeAdmin()
    const r = await receberEnvio({
      admin,
      token: TOKEN,
      envio: ENVIO,
      arquivo: new Uint8Array([0x44, 0x61, 0x74, 0x61]),
      dryRun: false,
    })
    expect(r.resultado).toBe('erro')
    expect(gravacoes.filter((g) => g.tabela === 'uploads')).toEqual([])
  })

  it('simulação roda o ingestor em dryRun e não cria upload', async () => {
    runIngestor.mockResolvedValue({ status: 'success', counts: COUNTS, warnings: WARNINGS, simulacao: undefined })
    const { admin, gravacoes, storageUpload, execucoes } = fakeAdmin()

    const r = await receberEnvio({ admin, token: TOKEN, envio: ENVIO, arquivo: XLSX_FALSO, dryRun: true })

    expect(r.resultado).toBe('simulacao')
    expect(runIngestor).toHaveBeenCalledWith('simulacao', expect.any(Buffer), 'tenant-1', 'user-1', admin, {
      dryRun: true,
    })
    expect(gravacoes.filter((g) => g.tabela === 'uploads')).toEqual([])
    expect(storageUpload).not.toHaveBeenCalled()
    expect(execucoes()).toMatchObject([{ resultado: 'simulacao' }])
  })

  it('não ingere com outro upload em processamento', async () => {
    const { admin, gravacoes } = fakeAdmin({ processando: true })
    const r = await receberEnvio({ admin, token: TOKEN, envio: ENVIO, arquivo: XLSX_FALSO, dryRun: false })
    expect(r.resultado).toBe('ocupado')
    expect(gravacoes.filter((g) => g.tabela === 'uploads')).toEqual([])
  })

  it('arquivo idêntico a um já recebido vira "sem mudança", sem nova ingestão', async () => {
    const { admin, execucoes } = fakeAdmin({ existente: 'up-antigo' })
    const r = await receberEnvio({ admin, token: TOKEN, envio: ENVIO, arquivo: XLSX_FALSO, dryRun: false })
    expect(r).toEqual({ resultado: 'sem_mudanca', uploadId: 'up-antigo' })
    expect(execucoes()).toMatchObject([{ resultado: 'sem_mudanca', upload_id: 'up-antigo' }])
    expect(ingerirUpload).not.toHaveBeenCalled()
  })

  it('arquivo novo: guarda, registra como do coletor e roda o mesmo pipeline do manual', async () => {
    ingerirUpload.mockResolvedValue({ status: 'success', counts: COUNTS, warnings: WARNINGS })
    const { admin, gravacoes, storageUpload, execucoes } = fakeAdmin()

    const r = await receberEnvio({ admin, token: TOKEN, envio: ENVIO, arquivo: XLSX_FALSO, dryRun: false })

    expect(r).toMatchObject({ resultado: 'sucesso', uploadId: 'up-novo', counts: COUNTS })
    const upload = gravacoes.find((g) => g.tabela === 'uploads' && g.op === 'insert')?.payload
    expect(upload).toMatchObject({
      tenant_id: 'tenant-1',
      uploaded_by: 'user-1',
      origem: 'coletor',
      status: 'pending',
      file_name: 'operacional8-2026-12-07-a-2026-12-08.xlsx',
    })
    expect(storageUpload).toHaveBeenCalledOnce()
    expect(ingerirUpload).toHaveBeenCalledWith(
      expect.objectContaining({ uploadId: 'up-novo', tenantId: 'tenant-1', uploadedBy: 'user-1', supabase: admin }),
    )
    expect(execucoes()).toMatchObject([{ resultado: 'sucesso', upload_id: 'up-novo', linhas: 1868 }])
  })

  it('falha ao guardar o arquivo desfaz o registro do upload', async () => {
    const { admin, gravacoes, execucoes } = fakeAdmin({ storageError: 'bucket cheio' })
    const r = await receberEnvio({ admin, token: TOKEN, envio: ENVIO, arquivo: XLSX_FALSO, dryRun: false })

    expect(r.resultado).toBe('erro')
    expect(gravacoes.some((g) => g.tabela === 'uploads' && g.op === 'delete')).toBe(true)
    expect(ingerirUpload).not.toHaveBeenCalled()
    expect(execucoes()).toMatchObject([{ resultado: 'erro' }])
  })
})

describe('hashToken e EnvioSchema', () => {
  it('hash é SHA-256 hex, igual ao que `shasum -a 256` gera no Mac', () => {
    expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('rejeita janela invertida e data fora do formato', () => {
    expect(EnvioSchema.safeParse({ janelaInicio: '2026-12-08', janelaFim: '2026-12-01' }).success).toBe(false)
    expect(EnvioSchema.safeParse({ janelaInicio: '08/12/2026', janelaFim: '2026-12-08' }).success).toBe(false)
  })
})
