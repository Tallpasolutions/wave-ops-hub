import 'server-only'
import { createHash, randomUUID } from 'crypto'
import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'
import { run as runIngestor } from '@/lib/etl'
import type { IngestCounts, IngestWarning, SimulacaoIngest } from '@/lib/etl/types'
import { ingerirUpload } from '@/lib/uploads/process-stored-upload'
import { isUniqueViolation } from '@/lib/supabase/errors'

// Recebimento do arquivo enviado pelo coletor do Mac (ADR-026). A rota só autentica e traduz
// HTTP; a decisão do que fazer com o envio mora aqui. Roda com service role: toda query filtra
// tenant_id do token.

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// Mesmo teto do bucket `uploads` (migration 0006).
export const TAMANHO_MAX_BYTES = 10 * 1024 * 1024
// Upload preso em processing além disso é tratado como abandonado, não como concorrente.
const PROCESSANDO_VALIDO_MS = 15 * 60 * 1000
const INTERVALO_MINIMO_MS = 60 * 1000

export type TokenColetor = { id: string; tenantId: string; userId: string; tenantSlug: string }

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export async function autenticarToken(
  token: string,
  admin: SupabaseClient,
): Promise<TokenColetor | null> {
  if (token.length < 32) return null
  const { data, error } = await admin
    .from('ingest_tokens')
    .select('id, tenant_id, user_id, revoked_at, tenants(slug)')
    .eq('token_hash', hashToken(token))
    .maybeSingle()
  if (error) throw new Error(`Falha ao validar o token: ${error.message}`)
  if (!data || data.revoked_at) return null

  const tenant = data.tenants as unknown as { slug: string } | null
  if (!tenant) return null
  return { id: data.id, tenantId: data.tenant_id, userId: data.user_id, tenantSlug: tenant.slug }
}

const DATA_ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data no formato AAAA-MM-DD')

export const EnvioSchema = z
  .object({
    janelaInicio: DATA_ISO,
    janelaFim: DATA_ISO,
    linhas: z.coerce.number().int().nonnegative().optional(),
    erro: z.string().trim().min(1).max(2000).optional(),
  })
  .refine((e) => e.janelaInicio <= e.janelaFim, 'janelaInicio depois de janelaFim')

export type Envio = z.infer<typeof EnvioSchema>

export type RespostaEnvio =
  | { resultado: 'sucesso'; uploadId: string; counts: IngestCounts; warnings: IngestWarning }
  | { resultado: 'sem_mudanca'; uploadId: string }
  | {
      resultado: 'simulacao'
      counts: IngestCounts
      warnings: IngestWarning
      simulacao: SimulacaoIngest | undefined
    }
  | { resultado: 'erro'; mensagem: string; uploadId?: string }
  | { resultado: 'ocupado'; mensagem: string }
  | { resultado: 'rapido_demais'; mensagem: string }

async function registrarExecucao(
  admin: SupabaseClient,
  token: TokenColetor,
  envio: Envio,
  iniciadoEm: Date,
  campos: {
    resultado: 'sucesso' | 'sem_mudanca' | 'erro' | 'simulacao'
    uploadId?: string
    mensagem?: string
    detalhe?: unknown
  },
): Promise<void> {
  const { error } = await admin.from('coletor_execucoes').insert({
    tenant_id: token.tenantId,
    token_id: token.id,
    iniciado_em: iniciadoEm.toISOString(),
    concluido_em: new Date().toISOString(),
    janela_inicio: envio.janelaInicio,
    janela_fim: envio.janelaFim,
    resultado: campos.resultado,
    upload_id: campos.uploadId ?? null,
    linhas: envio.linhas ?? null,
    mensagem: campos.mensagem ?? null,
    detalhe: campos.detalhe ?? null,
  })
  // Sem esse registro a tela acusaria coleta parada com a coleta funcionando; não derruba o
  // envio, mas fica no log da Vercel.
  if (error) console.error('[coletor] registrar execução', error.message)

  await admin.from('ingest_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', token.id)
}

export async function receberEnvio(params: {
  admin: SupabaseClient
  token: TokenColetor
  envio: Envio
  arquivo: Uint8Array | null
  dryRun: boolean
}): Promise<RespostaEnvio> {
  const { admin, token, envio, arquivo, dryRun } = params
  const iniciadoEm = new Date()

  // Rajada (dois agendamentos sobrepostos, laço com defeito no script) não pode virar uma
  // ingestão atrás da outra.
  const { data: ultima } = await admin
    .from('coletor_execucoes')
    .select('iniciado_em')
    .eq('tenant_id', token.tenantId)
    .eq('token_id', token.id)
    .order('iniciado_em', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (ultima && iniciadoEm.getTime() - new Date(ultima.iniciado_em).getTime() < INTERVALO_MINIMO_MS) {
    return { resultado: 'rapido_demais', mensagem: 'Envio anterior há menos de 1 minuto.' }
  }

  // O Mac conseguiu falar com a Vercel mas não com o wvsa8 (login, relatório fora do formato):
  // registrar é o que faz a falha aparecer na tela em vez de só no log local.
  if (envio.erro) {
    await registrarExecucao(admin, token, envio, iniciadoEm, { resultado: 'erro', mensagem: envio.erro })
    return { resultado: 'erro', mensagem: envio.erro }
  }

  if (!arquivo || arquivo.byteLength === 0) {
    return { resultado: 'erro', mensagem: 'Envio sem arquivo.' }
  }
  // xlsx é um zip: começa com "PK".
  if (arquivo[0] !== 0x50 || arquivo[1] !== 0x4b) {
    return { resultado: 'erro', mensagem: 'O arquivo enviado não é um xlsx.' }
  }

  const buffer = Buffer.from(arquivo)

  if (dryRun) {
    const result = await runIngestor('simulacao', buffer, token.tenantId, token.userId, admin, {
      dryRun: true,
    })
    if (result.status === 'failed') {
      await registrarExecucao(admin, token, envio, iniciadoEm, {
        resultado: 'erro',
        mensagem: `Simulação: ${result.error}`,
      })
      return { resultado: 'erro', mensagem: result.error }
    }
    await registrarExecucao(admin, token, envio, iniciadoEm, {
      resultado: 'simulacao',
      detalhe: { counts: result.counts, warnings: result.warnings, simulacao: result.simulacao },
    })
    return {
      resultado: 'simulacao',
      counts: result.counts,
      warnings: result.warnings,
      simulacao: result.simulacao,
    }
  }

  const { data: processando } = await admin
    .from('uploads')
    .select('id')
    .eq('tenant_id', token.tenantId)
    .eq('status', 'processing')
    .gte('uploaded_at', new Date(iniciadoEm.getTime() - PROCESSANDO_VALIDO_MS).toISOString())
    .limit(1)
  if (processando && processando.length > 0) {
    return { resultado: 'ocupado', mensagem: 'Há outro upload em processamento. Tente na próxima coleta.' }
  }

  const fileHash = createHash('sha256').update(buffer).digest('hex')

  const semMudanca = async (uploadId: string): Promise<RespostaEnvio> => {
    await registrarExecucao(admin, token, envio, iniciadoEm, { resultado: 'sem_mudanca', uploadId })
    return { resultado: 'sem_mudanca', uploadId }
  }

  const { data: existente } = await admin
    .from('uploads')
    .select('id')
    .eq('tenant_id', token.tenantId)
    .eq('file_hash', fileHash)
    .maybeSingle()
  if (existente) return semMudanca(existente.id)

  const fileName = `operacional8-${envio.janelaInicio}-a-${envio.janelaFim}.xlsx`
  const ano = iniciadoEm.getUTCFullYear()
  const mes = String(iniciadoEm.getUTCMonth() + 1).padStart(2, '0')
  const storagePath = `${token.tenantId}/${ano}/${mes}/${randomUUID()}-${fileName}`

  const { data: upload, error: insertError } = await admin
    .from('uploads')
    .insert({
      tenant_id: token.tenantId,
      uploaded_by: token.userId,
      file_name: fileName,
      file_hash: fileHash,
      storage_path: storagePath,
      status: 'pending',
      origem: 'coletor',
    })
    .select('id')
    .single()

  if (insertError || !upload) {
    // Corrida com outro envio do mesmo arquivo: o outro venceu, nada a fazer.
    if (isUniqueViolation(insertError)) {
      const { data: vencedor } = await admin
        .from('uploads')
        .select('id')
        .eq('tenant_id', token.tenantId)
        .eq('file_hash', fileHash)
        .maybeSingle()
      if (vencedor) return semMudanca(vencedor.id)
    }
    const mensagem = `Erro ao registrar o upload: ${insertError?.message ?? 'sem retorno'}`
    await registrarExecucao(admin, token, envio, iniciadoEm, { resultado: 'erro', mensagem })
    return { resultado: 'erro', mensagem }
  }

  // Guardar o arquivo é o que permite reprocessá-lo depois pela tela (rerunUpload), igual ao manual.
  const { error: storageError } = await admin.storage
    .from('uploads')
    .upload(storagePath, buffer, { contentType: XLSX_MIME, upsert: false })
  if (storageError) {
    await admin.from('uploads').delete().eq('id', upload.id).eq('tenant_id', token.tenantId)
    const mensagem = `Erro ao guardar o arquivo: ${storageError.message}`
    await registrarExecucao(admin, token, envio, iniciadoEm, { resultado: 'erro', mensagem })
    return { resultado: 'erro', mensagem }
  }

  const result = await ingerirUpload({
    uploadId: upload.id,
    tenantId: token.tenantId,
    uploadedBy: token.userId,
    buffer,
    supabase: admin,
  })

  if (result.status === 'failed') {
    await registrarExecucao(admin, token, envio, iniciadoEm, {
      resultado: 'erro',
      uploadId: upload.id,
      mensagem: result.error,
    })
    return { resultado: 'erro', mensagem: result.error, uploadId: upload.id }
  }

  await registrarExecucao(admin, token, envio, iniciadoEm, {
    resultado: 'sucesso',
    uploadId: upload.id,
    detalhe: { counts: result.counts, warnings: result.warnings },
  })
  return { resultado: 'sucesso', uploadId: upload.id, counts: result.counts, warnings: result.warnings }
}
