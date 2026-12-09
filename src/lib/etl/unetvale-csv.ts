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
  // O relatório escreve "Sucesso?", "Condominio?"; o parser ignora o "?" final e aqui também.
  const presentes = new Set(colunas.map((c) => c.replace(/\?+$/, '').trim()))
  const faltando = COLUNAS_ESSENCIAIS.filter((c) => !presentes.has(c))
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

const COLUNAS_DATA = new Set(['Data', 'Inicio'])
const BR_DATA_HORA = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/
const EPOCH_EXCEL_UTC = Date.UTC(1899, 11, 30)
// Formato embutido 22 do Excel, o mesmo que o Excel do Mac grava nessas colunas.
const FORMATO_DATA_EXCEL = 'm/d/yy h:mm'

// Serial de data do Excel (dias desde 30/12/1899 + fração do dia), calculado como o Excel do Mac
// calcula: conferido bit a bit contra o xlsx real lista-os-wave01-10--03-11.xlsx. Não é detalhe:
// o parser trunca os segundos de um Date que vem desse double, e o erro de ponto flutuante joga
// parte das visitas 1 minuto para trás (17:09 vira 17:08:59,999 → 17:08). É assim que o histórico
// está gravado. Data como texto daria o minuto "certo" e divergiria do banco: 0,25% das visitas
// duplicadas (chave natural) e 22% regravadas (Início entra no content_hash), medido em 5.980
// linhas reais em 08/12/2026 — e o upload manual e o coletor se desfariam um ao outro.
export function serialExcel(texto: string): number | null {
  const m = BR_DATA_HORA.exec(texto.trim())
  if (!m) return null
  const [, dd, mm, aaaa, hh, mi, ss] = m
  const dia = Date.UTC(Number(aaaa), Number(mm) - 1, Number(dd))
  const d = new Date(dia)
  if (d.getUTCDate() !== Number(dd) || d.getUTCMonth() !== Number(mm) - 1) return null
  const segundos = Number(hh) * 3600 + Number(mi) * 60 + Number(ss ?? 0)
  return (dia - EPOCH_EXCEL_UTC) / 86_400_000 + segundos / 86_400
}

// Reproduz o xlsx que o Excel do Mac salva a partir do CSV: texto como o Excel lê (Mac Roman),
// Data e Início como serial de data. O resto entra como texto, sem o SheetJS adivinhar tipo —
// adivinhar leria "01/12/2026" como MM/DD (bug de 09/09/2026). Campo vazio vira célula ausente:
// no xlsx do Excel ele chega null, e "" no lugar de null mudaria o content_hash da visita.
export function operacionalCsvToXlsx(csv: OperacionalCsv): Buffer {
  const indicesData = new Set(
    csv.colunas
      .map((c, i) => (COLUNAS_DATA.has(c.replace(/\?+$/, '').trim()) ? i : -1))
      .filter((i) => i >= 0),
  )

  const aoa: Array<Array<string | XLSX.CellObject | null>> = [
    csv.cabecalhoExcel,
    ...csv.linhasExcel.map((r) =>
      r.map((v, i) => {
        if (v === '') return null
        if (indicesData.has(i)) {
          const serial = serialExcel(v)
          if (serial !== null) return { t: 'n' as const, v: serial, z: FORMATO_DATA_EXCEL }
        }
        return v
      }),
    ),
  ]
  const sheet = XLSX.utils.aoa_to_sheet(aoa)
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Relatorio')
  // Comprimido e com tabela de textos compartilhados: sem isso o mês inteiro de todas as empresas
  // passa do limite de 4,5 MB por requisição da Vercel (HTTP 413 em 09/12/2026 com novembro).
  // Medido com 6.505 linhas reais: 8,2 MB cru, 2,1 MB assim, mesmo content_hash em todas.
  return Buffer.from(
    XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true, bookSST: true }) as ArrayBuffer,
  )
}
