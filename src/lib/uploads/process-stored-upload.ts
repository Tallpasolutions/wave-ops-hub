import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { run as runIngestor } from '@/lib/etl'
import type { IngestResult } from '@/lib/etl'
import { recalculatePendingPayouts } from '@/lib/payouts'
import {
  detectarAlteracoesGarantia,
  finalizarAlteracoes,
  payoutMudou,
  type AlteracaoFinalizada,
} from '@/lib/etl/alteracoes'
import { notifyManagers, notifyTechnician } from '@/lib/notifications/notify'
import { fetchAllPages } from '@/lib/supabase/fetch-all'

// Núcleo do processamento de um upload, compartilhado pelo upload manual (Server Action, client
// com a sessão do usuário) e pelo coletor automático (rota /api/ingest/unetvale, service role —
// ADR-026). Toda query daqui filtra tenant_id ou usa ids que vieram de linhas já filtradas por
// tenant: com service role a RLS não protege.

// Recalcula APENAS os payouts das visitas deste upload (escopo por upload_id).
// Recalcular o tenant inteiro numa única invocação estoura o timeout/503 — e no
// reprocessar isso matava a Server Action antes do redirect, deixando a tela com
// os erros antigos.
async function recalcUploadVisits(
  uploadId: string,
  tenantId: string,
  supabase: SupabaseClient,
): Promise<void> {
  const { rows } = await fetchAllPages<{ id: string }>((from, to) =>
    supabase
      .from('service_visits')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('upload_id', uploadId)
      .order('id')
      .range(from, to),
  )
  const visitIds = rows.map((r) => r.id)
  if (visitIds.length > 0) {
    await recalculatePendingPayouts(tenantId, supabase, { visitIds })
  }
}

// ADR-021: a Unetvale altera o valor de OSs já informadas. O registro é detectado ANTES do
// recálculo (para o snapshot do payout refletir o que o técnico via) e finalizado depois, quando
// já se sabe se o pagamento dele mudou. Nada aqui pode derrubar a ingestão — mesmo espírito do
// `pushSafely` de notify.ts.
export async function registrarAlteracoesERecalcular(
  uploadId: string,
  tenantId: string,
  supabase: SupabaseClient,
): Promise<void> {
  let naoClassificadas = 0
  try {
    const deteccao = await detectarAlteracoesGarantia(uploadId, tenantId, supabase)
    naoClassificadas = deteccao.naoClassificadas
  } catch (err) {
    console.error('[registrarAlteracoes] detecção', err)
  }

  await recalcUploadVisits(uploadId, tenantId, supabase)

  try {
    const alteracoes = await finalizarAlteracoes(uploadId, tenantId, supabase)
    await notificarAlteracoes(tenantId, alteracoes, naoClassificadas)
  } catch (err) {
    console.error('[registrarAlteracoes] finalização', err)
  }
}

const brl = (n: number) =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

async function notificarAlteracoes(
  tenantId: string,
  alteracoes: AlteracaoFinalizada[],
  naoClassificadas: number,
): Promise<void> {
  if (alteracoes.length === 0) return

  // Gestor: um resumo por upload, sempre que a receita da Unetvale mudar.
  const total = alteracoes.reduce((acc, a) => acc + (a.receitaNova - a.receitaAnterior), 0)
  const n = alteracoes.length
  const extra =
    naoClassificadas > 0
      ? ` Houve também ${naoClassificadas} ${naoClassificadas === 1 ? 'outra alteração' : 'outras alterações'} de valor neste envio, por outro motivo.`
      : ''
  await notifyManagers(tenantId, {
    type: 'unetvale_garantia_alterou_valor',
    title:
      n === 1
        ? 'A Unetvale alterou o valor de 1 OS'
        : `A Unetvale alterou o valor de ${n} OSs`,
    body: `Abertura de OS de garantia. Diferença na receita: ${brl(total)}.${extra}`,
    link: '/alteracoes',
  })

  // Técnico: só quando os pontos dele mudaram — receita da Unetvale ele não vê.
  const porTecnico = new Map<string, number>()
  for (const a of alteracoes) {
    if (!a.technicianId || !payoutMudou(a)) continue
    porTecnico.set(a.technicianId, (porTecnico.get(a.technicianId) ?? 0) + 1)
  }
  await Promise.all(
    [...porTecnico].map(([technicianId, qtd]) =>
      notifyTechnician(tenantId, technicianId, {
        type: 'pagamento_alterado_unetvale',
        title: 'Pagamento de uma OS foi alterado',
        body:
          qtd === 1
            ? 'A Unetvale alterou o valor de uma OS sua e os pontos mudaram. Confira em Minhas Visitas.'
            : `A Unetvale alterou o valor de ${qtd} OSs suas e os pontos mudaram. Confira em Minhas Visitas.`,
        link: '/visitas',
      }),
    ),
  )
}

// Ingestão de um arquivo já guardado no Storage e registrado em `uploads`: marca como
// processing, roda o ingestor e, havendo sucesso, registra as alterações da Unetvale (ADR-021)
// e recalcula os payouts das visitas deste upload.
export async function ingerirUpload(params: {
  uploadId: string
  tenantId: string
  uploadedBy: string
  buffer: Buffer
  supabase: SupabaseClient
}): Promise<IngestResult> {
  const { uploadId, tenantId, uploadedBy, buffer, supabase } = params

  await supabase.from('uploads').update({ status: 'processing' }).eq('id', uploadId)

  const result = await runIngestor(uploadId, buffer, tenantId, uploadedBy, supabase)

  if (result.status === 'success') {
    await registrarAlteracoesERecalcular(uploadId, tenantId, supabase)
  }

  return result
}

// Caminho do upload manual: o navegador já subiu o arquivo para o Storage pela URL assinada.
// `supabase` lê e grava o banco; `admin` só baixa do Storage.
export async function processStoredUpload(
  uploadId: string,
  supabase: SupabaseClient,
  admin: SupabaseClient,
): Promise<IngestResult> {
  const { data: upload, error: fetchError } = await supabase
    .from('uploads')
    .select('storage_path, tenant_id, uploaded_by')
    .eq('id', uploadId)
    .single()

  if (fetchError || !upload) throw new Error('Upload não encontrado')

  const { data: blob, error: downloadError } = await admin.storage
    .from('uploads')
    .download(upload.storage_path)

  if (downloadError || !blob) {
    await supabase
      .from('uploads')
      .update({
        status: 'failed',
        error_log: [{ message: 'Arquivo não encontrado no Storage' }],
        processed_at: new Date().toISOString(),
      })
      .eq('id', uploadId)
    return { status: 'failed', error: 'Arquivo não encontrado no Storage' }
  }

  return ingerirUpload({
    uploadId,
    tenantId: upload.tenant_id,
    uploadedBy: upload.uploaded_by,
    buffer: Buffer.from(await blob.arrayBuffer()),
    supabase,
  })
}
