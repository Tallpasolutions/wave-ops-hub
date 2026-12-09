import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import {
  parseOperacionalCsv,
  operacionalCsvToXlsx,
  serialExcel,
  OperacionalCsvError,
} from '../unetvale-csv'
import { parseXlsx } from '../parser'
import { computeContentHash } from '../content-hash'

// Cabeçalho real do relatório, com os "?" (lido do CSV baixado em 08/12/2026); as linhas abaixo
// são inventadas, mas as datas são de células reais.
const HEADER = [
  'Data', 'Inicio', 'OS', 'Usuário', 'Contrato', 'Finalidade', 'Massiva', 'Tipo de atendimento',
  'Cat 1', 'Cat 2', 'Cat 3', 'Cidade', 'Condominio?', 'Sucesso?', 'Improdutiva?', 'Agendada',
  'Trocado Drop?', 'Motivo troca', 'Subterrâneo/Aéreo', 'Agregada?', 'Rejeitada?', 'Técnicos',
  'Validada?', 'Garantia', 'Valor', 'Explicação do valor', 'Drop Usado', 'Faixa de drop',
  'Conectores Usados', 'Observações', 'Categoria Interna?', 'Pagamento Manual?',
  'Possui outras fibras entrando?', 'Quantas Fibras?', 'Técnico',
]

// Serial que o Excel do Mac gravou para cada data, copiado do xml de
// lista-os-wave01-10--03-11.xlsx (upload real de 03/11/2026).
const SERIAL_DO_EXCEL: Record<string, number> = {
  '01/10/2026 00:08:16': 46296.005740740744,
  '23/09/2026 10:28': 46288.436111111114,
  '30/09/2026 17:09:00': 46295.714583333334,
  '30/09/2026 17:09': 46295.714583333334,
}

type Linha = Partial<Record<string, string>>

const LINHA_SUCESSO: Linha = {
  Data: '01/10/2026 00:08:16',
  Inicio: '23/09/2026 10:28',
  OS: '590001',
  'Usuário': 'Cliente Exemplo',
  Finalidade: 'Instalação - Fibra',
  'Tipo de atendimento': 'Externo',
  Cidade: 'Brusque',
  'Condominio?': 'Não',
  'Sucesso?': 'Sim',
  'Improdutiva?': 'Não',
  'Subterrâneo/Aéreo': 'Aéreo',
  'Técnicos': '2',
  Valor: '206,40',
  'Explicação do valor': 'Instalação padrão',
  'Drop Usado': '120',
  'Faixa de drop': '100-150',
  'Conectores Usados': '2',
  'Observações': 'Cliente ausente na primeira tentativa',
  'Pagamento Manual?': 'N',
  // "É" logo após maiúscula: repairMojibake não repara, o histórico guarda o texto do Excel.
  'Técnico': 'WAVE - JOSÉ Técnico Exemplo',
}

const LINHA_IMPRODUTIVA: Linha = {
  // Segundos :00 — o caso em que o erro de ponto flutuante do serial joga 1 minuto para trás.
  Data: '30/09/2026 17:09:00',
  Inicio: '30/09/2026 17:09',
  OS: '590002',
  Finalidade: 'MUDANÇA DE ENDEREÇO',
  'Tipo de atendimento': 'Externo',
  Cidade: 'Guabiruba',
  'Sucesso?': 'Não - ÁREA DE RISCO',
  'Improdutiva?': 'Sim',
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

// Caminho manual de hoje: o Excel do Mac lê os bytes como Mac Roman, grava data como serial com
// o formato m/d/yy h:mm, número como número, e salva o xlsx que o Yuri sobe.
function mojibakeMacRoman(text: string): string {
  return new TextDecoder('macintosh').decode(Buffer.from(text, 'latin1'))
}

const NUMERICAS = new Set(['OS', 'Técnicos', 'Valor', 'Drop Usado', 'Conectores Usados'])

function xlsxComoOExcelSalva(linhas: Linha[]): Buffer {
  const aoa: Array<Array<string | number | XLSX.CellObject | null>> = [
    HEADER.map(mojibakeMacRoman),
    ...linhas.map((l) =>
      HEADER.map((h) => {
        const v = l[h]
        if (v === undefined || v === '') return null
        if (h === 'Data' || h === 'Inicio') {
          const serial = SERIAL_DO_EXCEL[v]
          if (serial === undefined) throw new Error(`Sem serial real do Excel para ${v}`)
          return { t: 'n' as const, v: serial, z: 'm/d/yy h:mm' }
        }
        if (NUMERICAS.has(h)) return Number(v.replace(',', '.'))
        return mojibakeMacRoman(v)
      }),
    ),
  ]
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as ArrayBuffer)
}

function viaColetor(linhas: Linha[]) {
  return parseXlsx(operacionalCsvToXlsx(parseOperacionalCsv(toCsvBytes(linhas))))
}

describe('serialExcel', () => {
  it('reproduz bit a bit o serial que o Excel do Mac grava', () => {
    for (const [texto, serial] of Object.entries(SERIAL_DO_EXCEL)) {
      expect(serialExcel(texto)).toBe(serial)
    }
  })

  it('recusa data impossível e texto fora do formato', () => {
    expect(serialExcel('31/02/2026 10:00')).toBeNull()
    expect(serialExcel('2026-02-10 10:00')).toBeNull()
  })
})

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
  it('gera visitas sem erro, com valor, equipe e texto do histórico', () => {
    const { rows, errors } = viaColetor([LINHA_SUCESSO, LINHA_IMPRODUTIVA])
    expect(errors).toEqual([])
    expect(rows).toHaveLength(2)

    const [sucesso, improdutiva] = rows
    expect(sucesso!.Data).toBeInstanceOf(Date)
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
