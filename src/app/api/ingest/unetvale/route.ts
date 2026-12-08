import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import {
  autenticarToken,
  EnvioSchema,
  receberEnvio,
  TAMANHO_MAX_BYTES,
  type RespostaEnvio,
} from '@/lib/coleta/receber-envio'

// Entrada do coletor automático do Mac (ADR-026). Exceção consciente à regra de mutation por
// Server Action: o chamador é um script sem sessão de navegador, autenticado por token de
// ingestão. Telas não chamam esta rota.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// O ingestor + recálculo de um mês inteiro cabe com folga no que o upload manual já usa hoje;
// o teto alto é para a primeira coleta do mês, que traz o mês anterior junto.
export const maxDuration = 300

const STATUS_POR_RESULTADO: Record<RespostaEnvio['resultado'], number> = {
  sucesso: 200,
  sem_mudanca: 200,
  simulacao: 200,
  erro: 422,
  ocupado: 409,
  rapido_demais: 429,
}

function erro(status: number, mensagem: string) {
  return NextResponse.json({ resultado: 'erro', mensagem }, { status })
}

export async function POST(request: NextRequest) {
  const auth = request.headers.get('authorization') ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : ''
  if (!token) return erro(401, 'Token ausente.')

  const admin = createSupabaseAdminClient()

  let coletor
  try {
    coletor = await autenticarToken(token, admin)
  } catch (err) {
    console.error('[ingest/unetvale] token', err)
    return erro(500, 'Falha ao validar o token.')
  }
  if (!coletor) return erro(401, 'Token inválido ou revogado.')

  // O subdomínio decide o tenant em todo o resto do sistema; um token da Wave usado em outro
  // subdomínio é engano de configuração e não pode gravar em lugar nenhum.
  const subdominio = request.headers.get('x-subdomain')
  if (subdominio && subdominio !== coletor.tenantSlug) {
    return erro(403, 'Token não pertence a este endereço.')
  }

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return erro(400, 'Envio deve ser multipart/form-data.')
  }

  const envio = EnvioSchema.safeParse({
    janelaInicio: form.get('janelaInicio'),
    janelaFim: form.get('janelaFim'),
    linhas: form.get('linhas') ?? undefined,
    erro: form.get('erro') ?? undefined,
  })
  if (!envio.success) {
    return erro(400, envio.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  }

  const arquivoCampo = form.get('arquivo')
  let arquivo: Uint8Array | null = null
  if (arquivoCampo instanceof Blob) {
    if (arquivoCampo.size > TAMANHO_MAX_BYTES) return erro(413, 'Arquivo acima de 10 MB.')
    arquivo = new Uint8Array(await arquivoCampo.arrayBuffer())
  }

  try {
    const resposta = await receberEnvio({
      admin,
      token: coletor,
      envio: envio.data,
      arquivo,
      dryRun: request.nextUrl.searchParams.get('dryRun') === '1',
    })
    return NextResponse.json(resposta, { status: STATUS_POR_RESULTADO[resposta.resultado] })
  } catch (err) {
    console.error('[ingest/unetvale] envio', err)
    return erro(500, err instanceof Error ? err.message : 'Erro desconhecido.')
  }
}
