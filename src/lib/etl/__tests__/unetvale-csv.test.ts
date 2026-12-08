import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { parseOperacionalCsv, operacionalCsvToXlsx, OperacionalCsvError } from '../unetvale-csv'
import { parseXlsx } from '../parser'
import { computeContentHash } from '../content-hash'

// Cabeçalho real do relatório (verificado em 08/12/2026); as linhas abaixo são inventadas.
const HEADER = [
  'Data', 'Inicio', 'OS', 'Usuário', 'Contrato', 'Finalidade', 'Massiva', 'Tipo de atendimento',
  'Cat 1', 'Cat 2', 'Cat 3', 'Cidade', 'Condominio', 'Sucesso', 'Improdutiva', 'Agendada',
  'Trocado Drop', 'Motivo troca', 'Subterrâneo/Aéreo', 'Agregada', 'Rejeitada', 'Técnicos',
  'Validada', 'Garantia', 'Valor', 'Explicação do valor', 'Drop Usado', 'Faixa de drop',
  'Conectores Usados', 'Observações', 'Categoria Interna', 'Pagamento Manual',
  'Possui outras fibras entrando', 'Quantas Fibras', 'Técnico',
]

type Linha = Partial<Record<string, string>>

const LINHA_SUCESSO: Linha = {
  Data: '01/12/2026 07:39:52',
  Inicio: '24/11/2026 17:09',
  OS: '590001',
  'Usuário': 'Cliente Exemplo',
  Finalidade: 'Instalação - Fibra',
  'Tipo de atendimento': 'Externo',
  Cidade: 'Brusque',
  Condominio: 'Não',
  Sucesso: 'Sim',
  Improdutiva: 'Não',
  'Subterrâneo/Aéreo': 'Aéreo',
  'Técnicos': '2',
  Valor: '206,40',
  'Explicação do valor': 'Instalação padrão',
  'Drop Usado': '120',
  'Faixa de drop': '100-150',
  'Conectores Usados': '2',
  'Observações': 'Cliente ausente na primeira tentativa',
  'Pagamento Manual': 'N',
  // "É" logo após maiúscula: repairMojibake não repara, o histórico guarda "TÈcnico".
  'Técnico': 'WAVE - JOSÉ Técnico Exemplo',
}

const LINHA_IMPRODUTIVA: Linha = {
  Data: '01/12/2026 07:49:53',
  Inicio: '25/11/2026 12:37',
  OS: '590002',
  Finalidade: 'MUDANÇA DE ENDEREÇO',
  'Tipo de atendimento': 'Externo',
  Cidade: 'Guabiruba',
  Sucesso: 'Não - ÁREA DE RISCO',
  Improdutiva: 'Sim',
  'Técnicos': '1',
  Valor: '15,98',
  'Técnico': 'INFRA WAVE - Outro Exemplo',
}

function toCsvBytes(linhas: Linha[], header = HEADER): Uint8Array {
  const text =
    [header.join(';'), ...linhas.map((l) => header.map((h) => l[h] ?? '').join(';'))].join('\r\n') + '\r\n'
  // Todos os caracteres usados aqui estão no Latin-1, que coincide com o Windows-1252 nessa faixa.
  return new Uint8Array(Buffer.from(text, 'latin1'))
}

// Caminho manual de hoje: o Excel do Mac lê os bytes como Mac Roman, converte data e número em
// célula tipada e salva o xlsx que o Yuri sobe.
function mojibakeMacRoman(text: string): string {
  return new TextDecoder('macintosh').decode(Buffer.from(text, 'latin1'))
}

function parseBrDateLocal(s: string): Date {
  const [d, m, rest] = s.split('/')
  const [y, time] = rest!.split(' ')
  const [hh, mm, ss] = time!.split(':')
  return new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss ?? 0))
}

const NUMERICAS = new Set(['OS', 'Técnicos', 'Valor', 'Drop Usado', 'Conectores Usados'])

function xlsxComoOExcelSalva(linhas: Linha[]): Buffer {
  const rows = linhas.map((l) => {
    const out: Record<string, unknown> = {}
    for (const h of HEADER) {
      const v = l[h]
      if (v === undefined || v === '') continue
      const chave = mojibakeMacRoman(h)
      if (h === 'Data' || h === 'Inicio') out[chave] = parseBrDateLocal(v)
      else if (NUMERICAS.has(h)) out[chave] = Number(v.replace(',', '.'))
      else out[chave] = mojibakeMacRoman(v)
    }
    return out
  })
  // O Excel mantém o cabeçalho inteiro, inclusive de coluna sem nenhum valor.
  const ws = XLSX.utils.json_to_sheet(rows, { cellDates: true, header: HEADER.map(mojibakeMacRoman) })
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as ArrayBuffer)
}

function viaColetor(linhas: Linha[]) {
  return parseXlsx(operacionalCsvToXlsx(parseOperacionalCsv(toCsvBytes(linhas))))
}

describe('parseOperacionalCsv', () => {
  it('lê o cabeçalho legível e as linhas, ignorando a quebra final', () => {
    const csv = parseOperacionalCsv(toCsvBytes([LINHA_SUCESSO, LINHA_IMPRODUTIVA]))
    expect(csv.colunas).toHaveLength(35)
    expect(csv.colunas).toContain('Técnico')
    expect(csv.linhasExcel).toHaveLength(2)
  })

  it('entrega as células como o Excel do Mac as lê', () => {
    const csv = parseOperacionalCsv(toCsvBytes([LINHA_SUCESSO]))
    expect(csv.cabecalhoExcel).toContain('TÈcnico')
    expect(csv.cabecalhoExcel).toContain('Usu·rio')
  })

  it('para quando falta uma coluna essencial', () => {
    const semTecnicos = HEADER.filter((h) => h !== 'Técnicos')
    expect(() => parseOperacionalCsv(toCsvBytes([LINHA_SUCESSO], semTecnicos))).toThrow(
      /faltam as colunas Técnicos/,
    )
  })

  it('aceita coluna nova que o parser não conhece', () => {
    const csv = parseOperacionalCsv(toCsvBytes([LINHA_SUCESSO], [...HEADER, 'Coluna Nova']))
    expect(csv.colunas).toContain('Coluna Nova')
  })

  it('para quando um ";" dentro do texto desloca as colunas', () => {
    const bytes = toCsvBytes([{ ...LINHA_SUCESSO, 'Observações': 'ligar antes; portão azul' }])
    expect(() => parseOperacionalCsv(bytes)).toThrow(OperacionalCsvError)
  })

  it('para quando o relatório passa a vir em UTF-8', () => {
    const utf8 = new Uint8Array(Buffer.from('Data;Técnico\r\n01/12/2026;WAVE - José', 'utf8'))
    expect(() => parseOperacionalCsv(utf8)).toThrow(/UTF-8/)
  })

  it('para quando o relatório vem vazio', () => {
    expect(() => parseOperacionalCsv(new Uint8Array())).toThrow(/vazio/)
  })
})

describe('operacionalCsvToXlsx + parseXlsx', () => {
  it('gera visitas sem erro, com data, valor e equipe corretos', () => {
    const { rows, errors } = viaColetor([LINHA_SUCESSO, LINHA_IMPRODUTIVA])
    expect(errors).toEqual([])
    expect(rows).toHaveLength(2)

    const [sucesso, improdutiva] = rows
    // Segundos zerados por parseSheetDate: a chave natural não pode depender deles.
    expect(sucesso!.Data.getTime()).toBe(new Date(2026, 11, 1, 7, 39, 0).getTime())
    expect(sucesso!.Inicio.getTime()).toBe(new Date(2026, 10, 24, 17, 9, 0).getTime())
    expect(sucesso!.Valor).toBeCloseTo(206.4, 2)
    expect(sucesso!.NumTecnicos).toBe(2)
    expect(sucesso!.Finalidade).toBe('Instalação - Fibra')

    expect(improdutiva!.Valor).toBeCloseTo(15.98, 2)
    expect(improdutiva!.Condominio ?? null).toBeNull()
  })

  it('não interpreta data com dia ≤ 12 como MM/DD', () => {
    const { rows } = viaColetor([{ ...LINHA_SUCESSO, Data: '03/12/2026 10:05:00' }])
    expect(rows[0]!.Data.getMonth()).toBe(11)
    expect(rows[0]!.Data.getDate()).toBe(3)
  })

  it('produz exatamente os mesmos campos e content_hash do xlsx que o Excel salva', () => {
    const linhas = [LINHA_SUCESSO, LINHA_IMPRODUTIVA]
    const coletor = viaColetor(linhas)
    const manual = parseXlsx(xlsxComoOExcelSalva(linhas))

    expect(manual.errors).toEqual([])
    expect(coletor.rows).toEqual(manual.rows)
    expect(coletor.rows.map(computeContentHash)).toEqual(manual.rows.map(computeContentHash))
  })
})
