import * as XLSX from 'xlsx'

// CSV do "Relatório Total" do wvsa8 (relatorios/operacional8), baixado pelo coletor (ADR-026).
// O coletor converte para xlsx e envia ao mesmo pipeline do upload manual, que segue lendo só
// xlsx. Contrato verificado em 08/12/2026: bytes Windows-1252 (o header HTTP diz UTF-8),
// separador ";", sem aspas, uma linha por visita.
//
// Paridade com o histórico: no fluxo manual o Excel do Mac abre esse CSV lendo os bytes como
// Mac Roman ("Técnico" → "TÈcnico") e o parser repara só parte disso (repairMojibake não pega
// acento logo após maiúscula nem "Á"/"Ç" maiúsculos). O que está gravado é o texto que sai desse
// caminho, e `tecnico`, `sucesso` e `finalidade` entram no content_hash, no tecnico_raw da chave
// sem vínculo, no match de motivo e no match de LPU. Texto "correto" aqui mudaria todos eles:
// visita regravada, visita sem vínculo duplicada, motivo novo pendente de classificação. Por isso
// as células reproduzem a leitura do Excel; limpar o texto é migração de dados à parte.

const SEPARATOR = ';'

// Colunas sem as quais a visita não é gravada igual ao upload manual: as obrigatórias do parser
// e as que entram no content_hash (content-hash.ts). Coluna nova da Unetvale é aceita e ignorada
// pelo parser; coluna essencial sumida para tudo, em vez de gravar visita com dado faltando.
export const COLUNAS_ESSENCIAIS = [
  'Data',
  'Inicio',
  'OS',
  'Finalidade',
  'Tipo de atendimento',
  'Cidade',
  'Condominio',
  'Sucesso',
  'Improdutiva',
  'Técnicos',
  'Valor',
  'Drop Usado',
  'Faixa de drop',
  'Conectores Usados',
  'Técnico',
] as const

export class OperacionalCsvError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OperacionalCsvError'
  }
}

export type OperacionalCsv = {
  // Cabeçalho legível (Windows-1252), para validação e mensagens.
  colunas: string[]
  // Cabeçalho e linhas como o Excel do Mac os lê, prontos para virar xlsx.
  cabecalhoExcel: string[]
  linhasExcel: string[][]
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop()
  return lines
}

function isUtf8ComAcento(bytes: Uint8Array): boolean {
  if (!bytes.some((b) => b >= 0x80)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

export function parseOperacionalCsv(bytes: Uint8Array): OperacionalCsv {
  // Se a Unetvale passar a mandar UTF-8 de verdade, a leitura do Excel muda junto e a paridade
  // acima deixa de valer. Parar é melhor do que gravar texto diferente do histórico sem ninguém ver.
  if (isUtf8ComAcento(bytes)) {
    throw new OperacionalCsvError(
      'O relatório passou a vir em UTF-8. A coleta foi interrompida para não gravar texto diferente do histórico; revisar o ADR-026 antes de seguir.',
    )
  }

  // As duas leituras são de 1 byte por caractere e ";" e as quebras de linha são ASCII: linhas e
  // campos caem nas mesmas posições, só o texto acentuado difere.
  const legivel = splitLines(new TextDecoder('windows-1252').decode(bytes))
  const excel = splitLines(new TextDecoder('macintosh').decode(bytes))

  const headerLine = legivel[0]
  if (!headerLine) throw new OperacionalCsvError('Relatório vazio: nem o cabeçalho veio.')

  const colunas = headerLine.split(SEPARATOR).map((c) => c.trim())
  const faltando = COLUNAS_ESSENCIAIS.filter((c) => !colunas.includes(c))
  if (faltando.length > 0) {
    throw new OperacionalCsvError(
      `O formato do relatório mudou: faltam as colunas ${faltando.join(', ')}. Colunas recebidas: ${colunas.join(', ')}`,
    )
  }

  // Sem aspas no arquivo, um ";" dentro de uma observação deslocaria todas as colunas seguintes
  // daquela linha. Melhor parar a coleta do que gravar valor na coluna errada.
  const linhasExcel: string[][] = []
  for (let i = 1; i < excel.length; i++) {
    const line = excel[i]!
    if (line.trim() === '') continue
    const fields = line.split(SEPARATOR)
    if (fields.length !== colunas.length) {
      throw new OperacionalCsvError(
        `Linha ${i + 1} do relatório tem ${fields.length} campos, o cabeçalho tem ${colunas.length}.`,
      )
    }
    linhasExcel.push(fields)
  }

  return {
    colunas,
    cabecalhoExcel: excel[0]!.split(SEPARATOR).map((c) => c.trim()),
    linhasExcel,
  }
}

// Toda célula entra como texto: deixar o SheetJS adivinhar tipo leria "01/12/2026" como MM/DD
// (o bug de 09/09/2026). Quem interpreta data e número é o parser, via parseSheetDate e
// parseBrNumber. Campo vazio vira célula ausente — no xlsx salvo pelo Excel ele chega null, e
// "" no lugar de null mudaria o content_hash da visita.
export function operacionalCsvToXlsx(csv: OperacionalCsv): Buffer {
  const aoa: Array<Array<string | null>> = [
    csv.cabecalhoExcel,
    ...csv.linhasExcel.map((r) => r.map((v) => (v === '' ? null : v))),
  ]
  const sheet = XLSX.utils.aoa_to_sheet(aoa)
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Relatorio')
  return Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as ArrayBuffer)
}
