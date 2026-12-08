export type IngestCounts = {
  inseridas: number
  atualizadas: number
  ignoradas: number
  erros: number
}

export type IngestWarning = {
  unmatchedTechnicians: string[]
  newReasons: string[]
  outrasEmpresas: Record<string, number>
}

export type IngestError = {
  row: number
  field?: string
  message: string
}

export type DivergenciaCampo = { campo: string; banco: unknown; planilha: unknown }

export type AmostraVisita = {
  os: number
  dataExecucao: string
  tecnico: string
  // Só nas atualizações: colunas gravadas que mudariam. Vazio quando a diferença está num campo
  // do content_hash que não é gravado (Início).
  campos?: DivergenciaCampo[]
}

// Resultado de run(..., { dryRun: true }): o que a ingestão faria, sem gravar nada (ADR-026).
export type SimulacaoIngest = {
  periodoInicio: string
  periodoFim: string
  inserir: AmostraVisita[]
  atualizar: AmostraVisita[]
}

export type IngestResult =
  | { status: 'success'; counts: IngestCounts; warnings: IngestWarning; simulacao?: SimulacaoIngest }
  | { status: 'failed'; error: string; errors?: IngestError[] }

export type NormalizedRow = {
  tenantId: string
  osNum: number
  uploadId: string
  dataExecucao: Date
  tecnicoId: string | null
  tecnicoRaw: string
  reasonId: string | null
  finalidade: string | null
  tipoAtendimento: 'Externo' | 'Interno' | null
  cidade: string | null
  sucesso: string
  improdutiva: boolean
  valorRecebidoUnetvale: number | null
  dropUsado: number | null
  faixaDrop: string | null
  conectoresUsados: number | null
  condominio: boolean
  subterraneaAereo: string | null
  garantia: boolean
  validada: boolean
  agregada: boolean
  rejeitada: boolean
  agendada: boolean
  trocadoDrop: boolean
  motivoTroca: string | null
  outrasFibras: boolean
  quantasFibras: number | null
  categoriaInterna: string | null
  cat1: string | null
  cat2: string | null
  cat3: string | null
  explicacaoValor: string | null
  observacoes: string | null
  numTecnicos: number | null
  foraEscopo: boolean
  contentHash: string
  clienteUsuario: string | null
  contrato: string | null
}
