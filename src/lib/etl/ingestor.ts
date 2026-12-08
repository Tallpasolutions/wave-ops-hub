import type { SupabaseClient } from '@supabase/supabase-js'
import { parseXlsx } from './parser'
import { normalize } from './normalizer'
import { matchTechnician, matchReason } from './matchers'
import { computeContentHash } from './content-hash'
import { empresaDeFora, lerEmpresasDoTenant } from './empresa'
import { fetchAllPages } from '@/lib/supabase/fetch-all'
import { isUniqueViolation } from '@/lib/supabase/errors'
import type { TechnicianRef, ReasonRef } from './matchers'
import type { RawRow } from './schemas'
import type {
  IngestResult,
  IngestCounts,
  IngestError,
  NormalizedRow,
  AmostraVisita,
  DivergenciaCampo,
} from './types'

export type RunOptions = {
  // Faz parse, filtro de empresa e comparação com o banco e devolve o que faria, sem gravar nada:
  // nem visita, nem motivo, nem o registro do upload. É o portão do coletor (ADR-026).
  dryRun?: boolean
}

const AMOSTRA_MAX = 20

// Colunas comparadas na amostra de atualizações da simulação: as gravadas que derivam dos campos
// do content_hash, mais o vínculo. Nomes iguais aos de buildDbRow.
const COLUNAS_COMPARADAS = [
  'finalidade',
  'tipo_atendimento',
  'cidade',
  'sucesso',
  'improdutiva',
  'valor_recebido_unetvale',
  'drop_usado',
  'faixa_drop',
  'conectores_usados',
  'condominio',
  'num_tecnicos',
  'tecnico_raw',
  'tecnico_id',
] as const

function mesmoValor(a: unknown, b: unknown): boolean {
  const vazioA = a === null || a === undefined
  const vazioB = b === null || b === undefined
  if (vazioA || vazioB) return vazioA && vazioB
  // PostgREST devolve numeric como string ("206.40"); a planilha normalizada traz number.
  if (typeof a !== 'boolean' && typeof b !== 'boolean' && a !== '' && b !== '') {
    const na = Number(a)
    const nb = Number(b)
    if (Number.isFinite(na) && Number.isFinite(nb)) return Math.abs(na - nb) < 0.005
  }
  return String(a) === String(b)
}

async function markFailed(
  uploadId: string,
  error: string,
  errors: IngestError[],
  supabase: SupabaseClient,
): Promise<void> {
  await supabase
    .from('uploads')
    .update({
      status: 'failed',
      error_log: errors.length > 0 ? errors : [{ message: error }],
      processed_at: new Date().toISOString(),
    })
    .eq('id', uploadId)
}

// Chave única de uma visita — mesma lógica do índice único parcial do banco
function visitKey(
  osNum: number,
  dataExecucao: string,
  tecnicoId: string | null,
  tecnicoRaw: string | null,
): string {
  // Normaliza para ISO para garantir comparação consistente entre DB e input
  const d = new Date(dataExecucao).toISOString()
  return tecnicoId
    ? `${osNum}:${d}:${tecnicoId}`
    : `${osNum}:${d}:null:${tecnicoRaw ?? ''}`
}

// Identifica a execução pelo que a planilha traz, sem depender do vínculo. Visita vinculada à
// mão tem tecnico_id, mas a mesma linha no re-upload volta sem ele quando o nome não casa com
// o cadastro; só pela visitKey as duas chaves diferem e a visita seria gravada de novo.
function executionKey(osNum: number, dataExecucao: string, tecnicoRaw: string | null): string {
  return `${osNum}:${new Date(dataExecucao).toISOString()}:${tecnicoRaw ?? ''}`
}

function buildDbRow(row: NormalizedRow) {
  return {
    tenant_id: row.tenantId,
    os_num: row.osNum,
    upload_id: row.uploadId,
    data_execucao: row.dataExecucao.toISOString(),
    tecnico_id: row.tecnicoId,
    tecnico_raw: row.tecnicoRaw,
    reason_id: row.reasonId,
    finalidade: row.finalidade,
    tipo_atendimento: row.tipoAtendimento,
    cidade: row.cidade,
    sucesso: row.sucesso,
    improdutiva: row.improdutiva,
    valor_recebido_unetvale: row.valorRecebidoUnetvale,
    drop_usado: row.dropUsado,
    faixa_drop: row.faixaDrop,
    conectores_usados: row.conectoresUsados,
    condominio: row.condominio,
    subterraneo_aereo: row.subterraneaAereo,
    garantia: row.garantia,
    validada: row.validada,
    agregada: row.agregada,
    rejeitada: row.rejeitada,
    agendada: row.agendada,
    trocado_drop: row.trocadoDrop,
    motivo_troca: row.motivoTroca,
    outras_fibras: row.outrasFibras,
    quantas_fibras: row.quantasFibras,
    categoria_interna: row.categoriaInterna,
    cat1: row.cat1,
    cat2: row.cat2,
    cat3: row.cat3,
    explicacao_valor: row.explicacaoValor,
    observacoes: row.observacoes,
    num_tecnicos: row.numTecnicos,
    fora_escopo: row.foraEscopo,
    content_hash: row.contentHash,
  }
}

// Tamanho máximo por lote de insert e de updates paralelos
const BATCH_INSERT_SIZE = 200
const BATCH_UPDATE_CONCURRENCY = 30

export async function run(
  uploadId: string,
  buffer: Buffer,
  tenantId: string,
  _uploadedBy: string,
  supabase: SupabaseClient,
  options: RunOptions = {},
): Promise<IngestResult> {
  const dryRun = options.dryRun === true
  const fail = async (error: string, errors: IngestError[]) => {
    if (!dryRun) await markFailed(uploadId, error, errors, supabase)
  }

  try {
    // 1. Parse
    const { rows, errors: parseErrors } = parseXlsx(buffer)

    if (rows.length === 0) {
      await fail('Planilha inválida: nenhuma linha pôde ser processada', parseErrors)
      return {
        status: 'failed',
        error: 'Planilha inválida: nenhuma linha pôde ser processada',
        errors: parseErrors,
      }
    }

    // 2. Carrega referências do banco em paralelo (uma única rodada de queries)
    const [techRes, reasonRes, tenantRes] = await Promise.all([
      supabase
        .from('technicians')
        .select('id, nome_completo')
        .eq('tenant_id', tenantId)
        .eq('ativo', true),
      supabase
        .from('reasons')
        .select('id, motivo_original')
        .eq('tenant_id', tenantId),
      supabase.from('tenants').select('config').eq('id', tenantId).single(),
    ])

    // Sem a config não há como saber quais empresas ficam: seguir gravaria as outras empresas.
    if (tenantRes.error) {
      const msg = `Falha ao carregar a configuração da empresa: ${tenantRes.error.message}`
      await fail(msg, parseErrors)
      return { status: 'failed', error: msg, errors: parseErrors }
    }

    const techList: TechnicianRef[] = techRes.data ?? []
    const reasonList: ReasonRef[] = reasonRes.data ?? []

    // 3. Descarta as linhas de outras empresas (ADR-024). Vem antes do período e dos motivos
    // para que nenhum dado delas alcance o banco, nem como motivo auto-criado.
    const empresas = lerEmpresasDoTenant(tenantRes.data?.config)
    const outrasEmpresas: Record<string, number> = {}
    const linhasDoTenant: Array<{ rawRow: RawRow; row: number }> = []
    rows.forEach((rawRow, i) => {
      const empresa = empresaDeFora(rawRow.Tecnico, empresas, techList)
      if (empresa) {
        outrasEmpresas[empresa] = (outrasEmpresas[empresa] ?? 0) + 1
      } else {
        linhasDoTenant.push({ rawRow, row: i + 2 })
      }
    })

    if (linhasDoTenant.length === 0) {
      const msg = `Nenhuma linha desta planilha é da empresa. Empresas encontradas: ${Object.keys(outrasEmpresas).join(', ')}`
      await fail(msg, parseErrors)
      return { status: 'failed', error: msg, errors: parseErrors }
    }

    // 4. Detecta período
    const timestamps = linhasDoTenant.map(({ rawRow }) => rawRow.Data.getTime())
    const periodoInicio = new Date(Math.min(...timestamps)).toISOString().split('T')[0]!
    const periodoFim = new Date(Math.max(...timestamps)).toISOString().split('T')[0]!

    // Carrega TODAS as visitas do período — PAGINADO. Sem paginação o PostgREST corta
    // silenciosamente em 1000 linhas: num mês com >1000 visitas, as excedentes ficam de
    // fora do mapa de dedup, o re-upload as trata como novas e o INSERT viola a unique
    // (tenant_id, os_num, data_execucao, tecnico_id). Por isso re-uploads davam "duplicate key".
    const existingRes = await fetchAllPages<{
      id: string
      content_hash: string
      os_num: number
      data_execucao: string
      tecnico_id: string | null
      tecnico_raw: string | null
    }>((from, to) =>
      supabase
        .from('service_visits')
        .select('id, content_hash, os_num, data_execucao, tecnico_id, tecnico_raw')
        .eq('tenant_id', tenantId)
        .gte('data_execucao', periodoInicio)
        .lte('data_execucao', periodoFim + 'T23:59:59.999Z')
        .order('id')
        .range(from, to),
    )

    // Falha explícita se a carga de existentes deu erro — inserir sem o mapa de dedup
    // completo geraria "duplicate key" em massa (o bug que este fix corrige).
    if (existingRes.error) {
      const msg = `Falha ao carregar visitas existentes para deduplicação: ${existingRes.error.message}`
      await fail(msg, parseErrors)
      return { status: 'failed', error: msg, errors: parseErrors }
    }

    // Finalidades de infra do tenant (ADR-008) — normalizadas para match tolerante
    const tenantConfig = (tenantRes.data?.config ?? {}) as { finalidades_infra?: unknown }
    const infraSet = new Set(
      (Array.isArray(tenantConfig.finalidades_infra) ? tenantConfig.finalidades_infra : [])
        .filter((f): f is string => typeof f === 'string')
        .map((f) => f.trim().toLowerCase()),
    )

    // Mapas em memória: chave → { id, content_hash, tecnico_id }
    type ExistingVisit = { id: string; content_hash: string; tecnico_id: string | null }
    const existingMap = new Map<string, ExistingVisit>()
    const existingByExecution = new Map<string, ExistingVisit>()
    for (const v of existingRes.rows) {
      const visit: ExistingVisit = {
        id: v.id,
        content_hash: v.content_hash,
        tecnico_id: v.tecnico_id,
      }
      existingMap.set(visitKey(v.os_num, v.data_execucao, v.tecnico_id, v.tecnico_raw), visit)

      // Havendo cópia sem técnico da mesma execução, a linha vinculada é a que vale.
      const execKey = executionKey(v.os_num, v.data_execucao, v.tecnico_raw)
      if (!existingByExecution.get(execKey)?.tecnico_id) existingByExecution.set(execKey, visit)
    }

    // 5. Processa cada linha — apenas lógica de matching (sem IO por linha)
    const counts: IngestCounts = {
      inseridas: 0,
      atualizadas: 0,
      ignoradas: 0,
      erros: parseErrors.length,
    }
    const unmatchedTechnicians = new Set<string>()
    const newReasons: string[] = []
    const rowErrors: IngestError[] = [...parseErrors]

    type DbRow = ReturnType<typeof buildDbRow>
    // row: número da linha real da planilha (i + 2), preservado para mensagens de erro
    const toInsert: Array<{ row: number; data: DbRow }> = []
    const toUpdate: Array<{ id: string; data: DbRow }> = []

    for (const { rawRow, row } of linhasDoTenant) {
      try {
        // Match técnico (em memória)
        const tecnico = matchTechnician(rawRow.Tecnico, techList)
        if (!tecnico) unmatchedTechnicians.add(rawRow.Tecnico.trim())

        // Match / auto-cria motivo (único IO por NOVO motivo único, não por linha)
        let reasonId: string | null = null
        if (!rawRow.Sucesso.trim().toLowerCase().startsWith('sim')) {
          const reason = matchReason(rawRow.Sucesso, reasonList)
          if (reason) {
            reasonId = reason.id
          } else if (dryRun) {
            // Sem insert: só informa que o motivo seria criado, uma vez por motivo.
            const motivoTrimmed = rawRow.Sucesso.trim()
            if (!newReasons.includes(motivoTrimmed)) newReasons.push(motivoTrimmed)
          } else {
            const motivoTrimmed = rawRow.Sucesso.trim()
            const { data: newReason } = await supabase
              .from('reasons')
              .insert({
                tenant_id: tenantId,
                motivo_original: motivoTrimmed,
                motivo_normalizado: motivoTrimmed.toLowerCase(),
                categoria: 'pendente_classificacao',
                paga_improdutiva: false,
              })
              .select('id, motivo_original')
              .single()

            if (newReason) {
              reasonId = newReason.id
              reasonList.push(newReason as ReasonRef)
              newReasons.push(motivoTrimmed)
            }
          }
        }

        const contentHash = computeContentHash(rawRow)
        const normalized = normalize(rawRow, tenantId, uploadId, tecnico?.id ?? null, reasonId, contentHash, infraSet)
        const dbRow = buildDbRow(normalized)

        const dataExecucao = normalized.dataExecucao.toISOString()
        const existing =
          existingMap.get(
            visitKey(normalized.osNum, dataExecucao, normalized.tecnicoId, normalized.tecnicoRaw),
          ) ?? existingByExecution.get(executionKey(normalized.osNum, dataExecucao, normalized.tecnicoRaw))

        if (!existing) {
          toInsert.push({ row, data: dbRow })
          counts.inseridas++
        } else if (existing.content_hash !== contentHash || (!existing.tecnico_id && normalized.tecnicoId)) {
          // O vínculo já gravado prevalece: a linha sem match não pode desfazer um vínculo manual.
          toUpdate.push({
            id: existing.id,
            data: { ...dbRow, tecnico_id: existing.tecnico_id ?? normalized.tecnicoId },
          })
          counts.atualizadas++
        } else {
          counts.ignoradas++
        }
      } catch (err) {
        counts.erros++
        rowErrors.push({
          row,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }

    if (dryRun) {
      const atualizar = await amostrarAtualizacoes(toUpdate.slice(0, AMOSTRA_MAX), tenantId, supabase)
      return {
        status: 'success',
        counts,
        warnings: {
          unmatchedTechnicians: Array.from(unmatchedTechnicians),
          newReasons,
          outrasEmpresas,
        },
        simulacao: {
          periodoInicio,
          periodoFim,
          inserir: toInsert.slice(0, AMOSTRA_MAX).map(({ data }) => amostraDe(data)),
          atualizar,
        },
      }
    }

    // 6. Persiste em batch — INSERT em lotes, UPDATE em paralelo

    // INSERTs em lotes de BATCH_INSERT_SIZE. Um único conflito de unique derruba o lote
    // inteiro no PostgREST — então no erro caímos para insert linha-a-linha: as linhas
    // genuinamente novas entram e as que já existem (re-upload da mesma planilha) viram
    // "ignoradas" (dedup), não erro. Só falhas reais são reportadas.
    for (let i = 0; i < toInsert.length; i += BATCH_INSERT_SIZE) {
      const chunk = toInsert.slice(i, i + BATCH_INSERT_SIZE)
      const { error } = await supabase.from('service_visits').insert(chunk.map((c) => c.data))
      if (!error) continue

      for (let j = 0; j < chunk.length; j += BATCH_UPDATE_CONCURRENCY) {
        const sub = chunk.slice(j, j + BATCH_UPDATE_CONCURRENCY)
        await Promise.all(
          sub.map(async ({ row, data }) => {
            const { error: rowError } = await supabase.from('service_visits').insert(data)
            if (!rowError) return
            counts.inseridas--
            if (isUniqueViolation(rowError)) {
              counts.ignoradas++
            } else {
              counts.erros++
              rowErrors.push({ row, message: `Insert falhou: ${rowError.message}` })
            }
          }),
        )
      }
    }

    // UPDATEs em paralelo (concorrência limitada)
    for (let i = 0; i < toUpdate.length; i += BATCH_UPDATE_CONCURRENCY) {
      const chunk = toUpdate.slice(i, i + BATCH_UPDATE_CONCURRENCY)
      await Promise.all(
        chunk.map(({ id, data }) => supabase.from('service_visits').update(data).eq('id', id)),
      )
    }

    // 7. Atualiza registro de upload com resultado
    await supabase
      .from('uploads')
      .update({
        status: 'success',
        periodo_inicio: periodoInicio,
        periodo_fim: periodoFim,
        total_linhas: rows.length + parseErrors.length,
        inseridas: counts.inseridas,
        atualizadas: counts.atualizadas,
        ignoradas: counts.ignoradas,
        erros: counts.erros,
        error_log: rowErrors.length > 0 ? rowErrors : null,
        outras_empresas: Object.keys(outrasEmpresas).length > 0 ? outrasEmpresas : null,
        processed_at: new Date().toISOString(),
      })
      .eq('id', uploadId)

    return {
      status: 'success',
      counts,
      warnings: {
        unmatchedTechnicians: Array.from(unmatchedTechnicians),
        newReasons,
        outrasEmpresas,
      },
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro desconhecido'
    await fail(message, [])
    return { status: 'failed', error: message }
  }
}

type DbRowAmostra = {
  os_num: number
  data_execucao: string
  tecnico_raw: string | null
} & Record<string, unknown>

function amostraDe(row: DbRowAmostra): AmostraVisita {
  return { os: row.os_num, dataExecucao: row.data_execucao, tecnico: row.tecnico_raw ?? '' }
}

// Para cada atualização da amostra, mostra quais colunas gravadas mudariam — é o que permite ao
// portão de dry-run separar mudança real da Unetvale de divergência sistemática do coletor.
async function amostrarAtualizacoes(
  amostra: Array<{ id: string; data: DbRowAmostra }>,
  tenantId: string,
  supabase: SupabaseClient,
): Promise<AmostraVisita[]> {
  if (amostra.length === 0) return []

  const { data: atuais, error } = await supabase
    .from('service_visits')
    .select(['id', ...COLUNAS_COMPARADAS].join(', '))
    .eq('tenant_id', tenantId)
    .in(
      'id',
      amostra.map((a) => a.id),
    )

  const porId = new Map<string, Record<string, unknown>>()
  if (!error) {
    for (const v of (atuais ?? []) as unknown as Array<Record<string, unknown>>) {
      porId.set(String(v.id), v)
    }
  }

  return amostra.map(({ id, data }) => {
    const atual = porId.get(id)
    const campos: DivergenciaCampo[] = []
    if (atual) {
      for (const campo of COLUNAS_COMPARADAS) {
        if (!mesmoValor(atual[campo], data[campo])) {
          campos.push({ campo, banco: atual[campo] ?? null, planilha: data[campo] ?? null })
        }
      }
    }
    return { ...amostraDe(data), campos }
  })
}
