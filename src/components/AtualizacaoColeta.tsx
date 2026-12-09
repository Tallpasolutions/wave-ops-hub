import { createSupabaseServerClient } from '@/lib/supabase/server'
import { situacaoColeta, type ExecucaoResumo, type NivelColeta } from '@/lib/coleta/situacao'
import { FUSO_OPERACAO, hojeNoFuso } from '@/lib/coleta/janela'

type Props = { tenantId: string }

// Uma execução por hora: 30 linhas cobrem mais de um dia, o suficiente para achar a última
// coleta boa ou concluir que está parada.
const EXECUCOES_LIDAS = 30

const ESTILO: Record<NivelColeta, { ponto: string; texto: string }> = {
  ok: { ponto: 'bg-[var(--green)]', texto: 'text-[var(--text-3)]' },
  atrasada: { ponto: 'bg-[#ffb800]', texto: 'text-[#ffb800]' },
  parada: { ponto: 'bg-[var(--red)]', texto: 'text-[var(--red)]' },
}

// O servidor roda em UTC; a hora mostrada é a de Brasília.
function quando(data: Date, agora: Date): string {
  const hora = data.toLocaleTimeString('pt-BR', { timeZone: FUSO_OPERACAO, hour: '2-digit', minute: '2-digit' })
  if (hojeNoFuso(data) === hojeNoFuso(agora)) return `às ${hora}`
  const dia = data.toLocaleDateString('pt-BR', { timeZone: FUSO_OPERACAO, day: '2-digit', month: '2-digit' })
  return `em ${dia} às ${hora}`
}

export async function AtualizacaoColeta({ tenantId }: Props) {
  const supabase = await createSupabaseServerClient()
  const { data, error } = await supabase
    .from('coletor_execucoes')
    .select('iniciado_em, resultado, mensagem')
    .eq('tenant_id', tenantId)
    .order('iniciado_em', { ascending: false })
    .limit(EXECUCOES_LIDAS)

  // Sem a tabela (migration ainda não aplicada) ou sem permissão: a tela segue como era.
  if (error || !data) return null

  const agora = new Date()
  const situacao = situacaoColeta(data as ExecucaoResumo[], agora)
  if (!situacao) return null

  const { ponto, texto } = ESTILO[situacao.nivel]
  let rotulo: string
  if (situacao.nivel === 'parada') {
    rotulo = situacao.atualizadoEm
      ? `Coleta automática parada · último dado ${quando(situacao.atualizadoEm, agora)}`
      : 'Coleta automática parada'
  } else {
    rotulo = `Dados atualizados ${quando(situacao.atualizadoEm!, agora)}`
  }

  return (
    <span
      className={`inline-flex items-center gap-2 text-[11px] font-medium ${texto}`}
      title={situacao.ultimoErro ? `Última tentativa falhou: ${situacao.ultimoErro}` : undefined}
    >
      <span className={`block h-1.5 w-1.5 rounded-full ${ponto}`} />
      {rotulo}
    </span>
  )
}
