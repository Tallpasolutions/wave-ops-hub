import { describe, it, expect, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { run } from '../ingestor'
import { computeContentHash } from '../content-hash'
import { parseXlsx } from '../parser'
import type { SupabaseClient } from '@supabase/supabase-js'

type SheetRow = Record<string, unknown>

function makeXlsxBuffer(rows: SheetRow[]): Buffer {
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as ArrayBuffer)
}

const BASE_ROW: SheetRow = {
  Data: '2026-04-01',
  Inicio: '2026-04-01',
  OS: 12345,
  Finalidade: 'Instalação',
  'Tipo de atendimento': 'Externo',
  Cidade: 'São Paulo',
  Sucesso: 'Sim',
  Valor: 120,
  Técnico: 'WAVE - João Silva',
}

// Creates a fluent mock that resolves to `resolveValue` at any point in the chain.
// Every method returns the same proxy so chaining is infinitely deep without explicit wiring.
function makeFluentMock(resolveValue: unknown) {
  const proxy: Record<string, unknown> = {}
  const chainFn = vi.fn().mockReturnValue(proxy)
  const terminalFn = vi.fn().mockResolvedValue(resolveValue)

  proxy.select = chainFn
  proxy.eq = chainFn
  proxy.is = chainFn
  proxy.gte = chainFn
  proxy.lte = chainFn
  proxy.update = chainFn
  proxy.insert = chainFn
  proxy.upsert = chainFn
  proxy.single = terminalFn
  proxy.maybeSingle = terminalFn

  // Also thenable (for awaited chains without .single()/.maybeSingle())
  proxy.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(resolveValue).then(resolve)

  return proxy
}

// Builds a from() mock that dispatches per table.
function makeMockFrom({
  technicians = [] as unknown[],
  reasons = [] as unknown[],
  existingVisits = [] as unknown[],
  newReasonData = null as unknown,
  insertError = null as { code?: string; message?: string } | null,
  tenantConfig = null as unknown,
  tenantError = null as { message: string } | null,
  uploadsUpdate = null as ReturnType<typeof vi.fn> | null,
  visitsInsert = null as ReturnType<typeof vi.fn> | null,
  visitsUpdate = null as ReturnType<typeof vi.fn> | null,
} = {}) {
  return vi.fn().mockImplementation((table: string) => {
    if (table === 'tenants') {
      return makeFluentMock({ data: tenantConfig ? { config: tenantConfig } : null, error: tenantError })
    }
    if (table === 'uploads' && uploadsUpdate) {
      const fluent = makeFluentMock({ data: null, error: null })
      uploadsUpdate.mockReturnValue(fluent)
      fluent.update = uploadsUpdate
      return fluent
    }
    switch (table) {
      case 'technicians':
        return makeFluentMock({ data: technicians, error: null })
      case 'reasons':
        if (newReasonData) {
          return makeReasonsWithInsert(reasons, newReasonData)
        }
        return makeFluentMock({ data: reasons, error: null })
      case 'service_visits': {
        const visits = makeServiceVisitsMock(existingVisits, insertError)
        if (visitsInsert) {
          visitsInsert.mockImplementation(visits.insert as (...args: unknown[]) => unknown)
          visits.insert = visitsInsert
        }
        if (visitsUpdate) {
          visitsUpdate.mockImplementation(visits.update as (...args: unknown[]) => unknown)
          visits.update = visitsUpdate
        }
        return visits
      }
      case 'uploads':
        return makeFluentMock({ data: null, error: null })
      default:
        return makeFluentMock({ data: null, error: null })
    }
  })
}

// service_visits mock for the batch-select + insert/update pattern.
// The ingestor loads all visits for the period via .select().eq().gte().lte()
// (awaited directly, no .single()), then does batched .insert() and .update().eq().
function makeServiceVisitsMock(
  existingVisits: unknown[],
  insertError: { code?: string; message?: string } | null = null,
) {
  const mock: Record<string, unknown> = {}

  // All chaining methods return mock so .select().eq().gte().lte().order() chains freely.
  const chainFn = vi.fn().mockReturnValue(mock)
  mock.select = chainFn
  mock.eq = chainFn
  mock.is = chainFn
  mock.gte = chainFn
  mock.lte = chainFn
  mock.order = chainFn
  mock.in = chainFn

  // A carga de existentes é paginada (fetchAllPages): .order('id').range(from, to).
  // Uma página com todos os existentes (< PAGE_SIZE) encerra o loop.
  mock.range = vi.fn().mockResolvedValue({ data: existingVisits, error: null })

  // Thenable de fallback (caminhos que aguardam a chain diretamente).
  mock.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: existingVisits, error: null }).then(resolve)

  // update chain: .update(data).eq(id) resolves cleanly.
  const updateEq = vi.fn().mockResolvedValue({ data: null, error: null })
  mock.update = vi.fn().mockReturnValue({ eq: updateEq })

  // insert is thenable — batch e fallback linha-a-linha passam pela mesma chamada.
  mock.insert = vi.fn().mockReturnValue({
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve({ data: null, error: insertError }).then(resolve),
  })

  return mock
}

function makeReasonsWithInsert(existingReasons: unknown[], newReasonData: unknown) {
  const mock: Record<string, unknown> = {}

  // select chain for loading existing reasons
  const selectChain = {
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve({ data: existingReasons, error: null }).then(resolve),
    eq: vi.fn(),
  }
  selectChain.eq.mockReturnValue(selectChain)

  // insert chain for auto-creating new reason
  const single = vi.fn().mockResolvedValue({ data: newReasonData, error: null })
  const insertSelect = vi.fn().mockReturnValue({ single })
  const insert = vi.fn().mockReturnValue({ select: insertSelect })

  mock.select = vi.fn().mockReturnValue(selectChain)
  mock.insert = insert

  return mock
}

describe('ingestor.run', () => {
  it('retorna success com 1 linha inserida', async () => {
    const buf = makeXlsxBuffer([BASE_ROW])
    const supabase = { from: makeMockFrom() } as unknown as SupabaseClient
    const result = await run('upload-1', buf, 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.inseridas).toBe(1)
      expect(result.counts.atualizadas).toBe(0)
      expect(result.counts.ignoradas).toBe(0)
    }
  })

  it('atualiza linha quando content_hash diferente', async () => {
    const buf = makeXlsxBuffer([BASE_ROW])
    // The existing visit must have all fields used by visitKey so the key matches the row.
    const supabase = {
      from: makeMockFrom({
        existingVisits: [
          {
            id: 'v-1',
            content_hash: 'old-hash',
            os_num: 12345,
            data_execucao: '2026-04-01T00:00:00.000Z',
            tecnico_id: null,
            tecnico_raw: 'WAVE - João Silva',
          },
        ],
      }),
    } as unknown as SupabaseClient
    const result = await run('upload-1', buf, 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.atualizadas).toBe(1)
    }
  })

  it('técnico sem match → warnings.unmatchedTechnicians preenchido', async () => {
    const buf = makeXlsxBuffer([BASE_ROW])
    const supabase = { from: makeMockFrom({ technicians: [] }) } as unknown as SupabaseClient
    const result = await run('upload-1', buf, 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.warnings.unmatchedTechnicians).toContain('WAVE - João Silva')
    }
  })

  it('motivo novo → auto-criado e warnings.newReasons preenchido', async () => {
    const rowWithFailure = { ...BASE_ROW, Sucesso: 'Não - Motivo Novo' }
    const buf = makeXlsxBuffer([rowWithFailure])
    const supabase = {
      from: makeMockFrom({
        reasons: [],
        newReasonData: { id: 'new-r', motivo_original: 'Não - Motivo Novo' },
      }),
    } as unknown as SupabaseClient
    const result = await run('upload-1', buf, 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.warnings.newReasons).toContain('Não - Motivo Novo')
    }
  })

  it('re-upload da mesma planilha: duplicate key vira ignorada, não erro', async () => {
    const buf = makeXlsxBuffer([BASE_ROW])
    // Simula re-envio: o insert do banco rejeita com violação de unique (23505).
    // A linha já existe → deve contar como ignorada (dedup), e o upload continua success.
    const supabase = {
      from: makeMockFrom({
        insertError: {
          code: '23505',
          message:
            'duplicate key value violates unique constraint "service_visits_tenant_id_os_num_data_execucao_tecnico_id_key"',
        },
      }),
    } as unknown as SupabaseClient
    const result = await run('upload-1', buf, 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.ignoradas).toBe(1)
      expect(result.counts.inseridas).toBe(0)
      expect(result.counts.erros).toBe(0)
    }
  })

  it('erro de insert não-unique continua sendo reportado como erro', async () => {
    const buf = makeXlsxBuffer([BASE_ROW])
    const supabase = {
      from: makeMockFrom({
        insertError: { code: '23502', message: 'null value in column violates not-null constraint' },
      }),
    } as unknown as SupabaseClient
    const result = await run('upload-1', buf, 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.erros).toBe(1)
      expect(result.counts.inseridas).toBe(0)
      expect(result.counts.ignoradas).toBe(0)
    }
  })

  it('retorna failed quando planilha está vazia', async () => {
    const ws = XLSX.utils.json_to_sheet([])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
    const buf = Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as ArrayBuffer)

    const supabase = {
      from: makeMockFrom(),
    } as unknown as SupabaseClient

    await expect(run('upload-1', buf, 'tenant-1', 'user-1', supabase)).resolves.toMatchObject({ status: 'failed' })
  })
})

describe('ingestor.run — re-upload de visita vinculada à mão', () => {
  const DATA_EXECUCAO = '2026-04-01T00:00:00.000Z'
  const RAW = 'WAVE - João Silva'
  const hashDaLinha = (linha: SheetRow): string => {
    const { rows } = parseXlsx(makeXlsxBuffer([linha]))
    return computeContentHash(rows[0]!)
  }
  const visitaExistente = (tecnicoId: string | null, contentHash: string) => ({
    id: 'v-1',
    content_hash: contentHash,
    os_num: 12345,
    data_execucao: DATA_EXECUCAO,
    tecnico_id: tecnicoId,
    tecnico_raw: RAW,
  })
  const executar = async (
    linhas: SheetRow[],
    opcoes: { existingVisits: unknown[]; technicians?: unknown[] },
  ) => {
    const visitsInsert = vi.fn()
    const visitsUpdate = vi.fn()
    const supabase = {
      from: makeMockFrom({ ...opcoes, visitsInsert, visitsUpdate }),
    } as unknown as SupabaseClient
    const result = await run('upload-1', makeXlsxBuffer(linhas), 'tenant-1', 'user-1', supabase)
    if (result.status !== 'success') throw new Error('upload deveria ter sucesso')
    return { counts: result.counts, visitsInsert, visitsUpdate }
  }

  it('nome não reconhecido e conteúdo igual: não recria a visita', async () => {
    const { counts, visitsInsert } = await executar([BASE_ROW], {
      existingVisits: [visitaExistente('tech-1', hashDaLinha(BASE_ROW))],
    })

    expect(counts).toMatchObject({ inseridas: 0, atualizadas: 0, ignoradas: 1 })
    expect(visitsInsert).not.toHaveBeenCalled()
  })

  it('nome não reconhecido e conteúdo novo: atualiza e mantém o técnico vinculado', async () => {
    const { counts, visitsInsert, visitsUpdate } = await executar([BASE_ROW], {
      existingVisits: [visitaExistente('tech-1', 'hash-antigo')],
    })

    expect(counts).toMatchObject({ inseridas: 0, atualizadas: 1 })
    expect(visitsInsert).not.toHaveBeenCalled()
    expect(visitsUpdate).toHaveBeenCalledWith(expect.objectContaining({ tecnico_id: 'tech-1' }))
  })

  it('nome passou a ser reconhecido: vincula a linha existente em vez de criar outra', async () => {
    const { counts, visitsInsert, visitsUpdate } = await executar([BASE_ROW], {
      existingVisits: [visitaExistente(null, hashDaLinha(BASE_ROW))],
      technicians: [{ id: 'tech-1', nome_completo: 'João Silva' }],
    })

    expect(counts).toMatchObject({ inseridas: 0, atualizadas: 1 })
    expect(visitsInsert).not.toHaveBeenCalled()
    expect(visitsUpdate).toHaveBeenCalledWith(expect.objectContaining({ tecnico_id: 'tech-1' }))
  })

  it('cópia sem técnico já existente: usa a linha vinculada e não cria outra', async () => {
    const hash = hashDaLinha(BASE_ROW)
    const { counts, visitsInsert, visitsUpdate } = await executar([BASE_ROW], {
      existingVisits: [{ ...visitaExistente(null, hash), id: 'v-nula' }, visitaExistente('tech-1', hash)],
      technicians: [{ id: 'tech-1', nome_completo: 'João Silva' }],
    })

    expect(counts).toMatchObject({ inseridas: 0, atualizadas: 0, ignoradas: 1 })
    expect(visitsInsert).not.toHaveBeenCalled()
    expect(visitsUpdate).not.toHaveBeenCalled()
  })

  it('revisita do mesmo técnico em outro horário continua sendo uma visita nova', async () => {
    const revisita = { ...BASE_ROW, Data: '2026-04-02' }
    const { counts } = await executar([revisita], {
      existingVisits: [visitaExistente('tech-1', hashDaLinha(BASE_ROW))],
    })

    expect(counts).toMatchObject({ inseridas: 1, ignoradas: 0 })
  })

  it('outro técnico na mesma OS e no mesmo horário continua sendo uma visita nova', async () => {
    const outroTecnico = { ...BASE_ROW, Técnico: 'WAVE - Maria Souza' }
    const { counts } = await executar([outroTecnico], {
      existingVisits: [visitaExistente('tech-1', hashDaLinha(BASE_ROW))],
    })

    expect(counts).toMatchObject({ inseridas: 1, ignoradas: 0 })
  })
})

describe('ingestor.run — planilha com outras empresas (ADR-024)', () => {
  const CONFIG = { prefixos_empresa: ['WAVE', 'INFRA WAVE'] }
  const PLANILHA_MISTA: SheetRow[] = [
    BASE_ROW,
    { ...BASE_ROW, OS: 2, Técnico: 'INFRA WAVE - Joao Revair Dill' },
    { ...BASE_ROW, OS: 3, Técnico: 'JVM - Jorge Luiz Silva', Data: '2026-03-01', Sucesso: 'Não - Motivo de fora' },
    { ...BASE_ROW, OS: 4, Técnico: 'JVM -GABRIEL DE OLIVEIRA BRANDAO' },
    { ...BASE_ROW, OS: 5, Técnico: 'INFRA UNET -  Mauricio Capitanio' },
  ]

  it('grava só as linhas do tenant e informa o que descartou', async () => {
    const from = makeMockFrom({ tenantConfig: CONFIG })
    const supabase = { from } as unknown as SupabaseClient
    const result = await run('upload-1', makeXlsxBuffer(PLANILHA_MISTA), 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.inseridas).toBe(2)
      expect(result.warnings.outrasEmpresas).toEqual({ JVM: 2, 'INFRA UNET': 1 })
      expect(result.warnings.unmatchedTechnicians).not.toContain('JVM - Jorge Luiz Silva')
    }
  })

  it('o período e o registro do upload ignoram as linhas descartadas', async () => {
    const uploadsUpdate = vi.fn()
    const supabase = {
      from: makeMockFrom({ tenantConfig: CONFIG, uploadsUpdate }),
    } as unknown as SupabaseClient
    await run('upload-1', makeXlsxBuffer(PLANILHA_MISTA), 'tenant-1', 'user-1', supabase)

    expect(uploadsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        periodo_inicio: '2026-04-01',
        total_linhas: 5,
        inseridas: 2,
        outras_empresas: { JVM: 2, 'INFRA UNET': 1 },
      }),
    )
  })

  it('motivo de linha descartada não é auto-criado', async () => {
    const supabase = {
      from: makeMockFrom({
        tenantConfig: CONFIG,
        newReasonData: { id: 'new-r', motivo_original: 'Não - Motivo de fora' },
      }),
    } as unknown as SupabaseClient
    const result = await run('upload-1', makeXlsxBuffer(PLANILHA_MISTA), 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') expect(result.warnings.newReasons).toEqual([])
  })

  it('planilha só com outras empresas falha com mensagem clara', async () => {
    const buf = makeXlsxBuffer([{ ...BASE_ROW, Técnico: 'JVM - Jorge Luiz Silva' }])
    const supabase = { from: makeMockFrom({ tenantConfig: CONFIG }) } as unknown as SupabaseClient
    const result = await run('upload-1', buf, 'tenant-1', 'user-1', supabase)

    expect(result).toMatchObject({ status: 'failed' })
    if (result.status === 'failed') expect(result.error).toContain('JVM')
  })

  it('tenant sem lista de empresas não filtra nada', async () => {
    const supabase = { from: makeMockFrom() } as unknown as SupabaseClient
    const result = await run('upload-1', makeXlsxBuffer(PLANILHA_MISTA), 'tenant-1', 'user-1', supabase)

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.inseridas).toBe(5)
      expect(result.warnings.outrasEmpresas).toEqual({})
    }
  })

  it('falha ao ler a config do tenant não grava nada', async () => {
    const supabase = {
      from: makeMockFrom({ tenantError: { message: 'permission denied' } }),
    } as unknown as SupabaseClient
    const result = await run('upload-1', makeXlsxBuffer(PLANILHA_MISTA), 'tenant-1', 'user-1', supabase)

    expect(result).toMatchObject({ status: 'failed' })
  })
})

describe('ingestor.run — simulação (dryRun, ADR-026)', () => {
  const VISITA_EXISTENTE = {
    id: 'v-1',
    content_hash: 'hash-antigo',
    os_num: 12345,
    data_execucao: '2026-04-01T00:00:00.000Z',
    tecnico_id: null,
    tecnico_raw: 'WAVE - João Silva',
    finalidade: 'Instalação',
    tipo_atendimento: 'Externo',
    cidade: 'São Paulo',
    sucesso: 'Sim',
    improdutiva: false,
    valor_recebido_unetvale: '100.00',
    drop_usado: null,
    faixa_drop: null,
    conectores_usados: null,
    condominio: false,
    num_tecnicos: null,
  }

  it('conta o que inseriria e não grava visita nem o registro do upload', async () => {
    const visitsInsert = vi.fn()
    const uploadsUpdate = vi.fn()
    const supabase = {
      from: makeMockFrom({ visitsInsert, uploadsUpdate }),
    } as unknown as SupabaseClient

    const result = await run('upload-1', makeXlsxBuffer([BASE_ROW]), 'tenant-1', 'user-1', supabase, {
      dryRun: true,
    })

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.inseridas).toBe(1)
      expect(result.simulacao?.inserir).toEqual([
        { os: 12345, dataExecucao: expect.any(String), tecnico: 'WAVE - João Silva' },
      ])
    }
    expect(visitsInsert).not.toHaveBeenCalled()
    expect(uploadsUpdate).not.toHaveBeenCalled()
  })

  it('informa o motivo novo sem criá-lo', async () => {
    const reasonsMock = makeReasonsWithInsert([], { id: 'r-1', motivo_original: 'Não - Motivo Novo' })
    const base = makeMockFrom()
    const supabase = {
      from: vi.fn((t: string) => (t === 'reasons' ? reasonsMock : base(t))),
    } as unknown as SupabaseClient

    const linhas = [
      { ...BASE_ROW, Sucesso: 'Não - Motivo Novo' },
      { ...BASE_ROW, OS: 12346, Sucesso: 'Não - Motivo Novo' },
    ]
    const result = await run('upload-1', makeXlsxBuffer(linhas), 'tenant-1', 'user-1', supabase, {
      dryRun: true,
    })

    expect(result.status).toBe('success')
    if (result.status === 'success') expect(result.warnings.newReasons).toEqual(['Não - Motivo Novo'])
    expect(reasonsMock.insert).not.toHaveBeenCalled()
  })

  it('mostra quais colunas gravadas mudariam numa atualização, sem atualizar', async () => {
    const visitsUpdate = vi.fn()
    const supabase = {
      from: makeMockFrom({ existingVisits: [VISITA_EXISTENTE], visitsUpdate }),
    } as unknown as SupabaseClient

    const result = await run('upload-1', makeXlsxBuffer([BASE_ROW]), 'tenant-1', 'user-1', supabase, {
      dryRun: true,
    })

    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.counts.atualizadas).toBe(1)
      const campos = result.simulacao?.atualizar[0]?.campos ?? []
      expect(campos).toEqual([{ campo: 'valor_recebido_unetvale', banco: '100.00', planilha: 120 }])
    }
    expect(visitsUpdate).not.toHaveBeenCalled()
  })

  it('falha na simulação não marca o upload como falho', async () => {
    const uploadsUpdate = vi.fn()
    const supabase = {
      from: makeMockFrom({ tenantError: { message: 'permission denied' }, uploadsUpdate }),
    } as unknown as SupabaseClient

    const result = await run('upload-1', makeXlsxBuffer([BASE_ROW]), 'tenant-1', 'user-1', supabase, {
      dryRun: true,
    })

    expect(result).toMatchObject({ status: 'failed' })
    expect(uploadsUpdate).not.toHaveBeenCalled()
  })
})
