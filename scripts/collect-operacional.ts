// Coletor do relatório Operacional8 do wvsa8 (ADR-026). Roda no Mac do Jhoni pelo launchd
// (scripts/coletor/), porque o wvsa8 só abre na rede interna ou pela VPN. O launchd chama a cada
// 5 min e `deveColetar` limita a uma coleta por hora: assim a coleta volta sozinha logo que a
// VPN reconecta ou o Mac acorda.
//
// Só baixa e envia: a ingestão roda na Vercel, no mesmo fuso (UTC) e versão de código do upload
// manual. Ingerir daqui gravaria os horários em BRT (+3h na chave natural) e duplicaria tudo.
//
// Uso:
//   node --import tsx scripts/collect-operacional.ts                 coleta se já é a vez
//   node --import tsx scripts/collect-operacional.ts --agora         coleta já, fora da vez
//   node --import tsx scripts/collect-operacional.ts --dry-run       simula, não grava nada
//   node --import tsx scripts/collect-operacional.ts --inicio=2026-11-01 --fim=2026-11-30 --dry-run
//
// Credenciais no Keychain (nunca em disco nem em log), ver scripts/coletor/README.md:
//   wave-coletor-wvsa8   conta = usuário do wvsa8, senha = senha do wvsa8
//   wave-coletor-token   senha = token de ingestão

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { appendFileSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  parseOperacionalCsv,
  operacionalCsvToXlsx,
  OperacionalCsvError,
} from '../src/lib/etl/unetvale-csv'
import { calcularJanela, deveColetar, dividirPorMes, hojeNoFuso, type EstadoColeta } from '../src/lib/coleta/janela'

const run = promisify(execFile)

const WVSA_BASE = process.env.WVSA_BASE ?? 'https://wvsa8.unetvale.com.br'
const INGEST_URL = process.env.WAVE_INGEST_URL ?? 'https://wave.tallpa.com.br/api/ingest/unetvale'
const KEYCHAIN_WVSA = 'wave-coletor-wvsa8'
const KEYCHAIN_TOKEN = 'wave-coletor-token'

const DIR_ESTADO = join(homedir(), 'Library', 'Application Support', 'wave-coletor')
const ARQ_ESTADO = join(DIR_ESTADO, 'estado.json')
const ARQ_LOCK = join(DIR_ESTADO, 'coleta.lock')
const ARQ_LOG = join(homedir(), 'Library', 'Logs', 'wave-coletor.log')

const TIMEOUT_ALCANCE_MS = 5_000
const TIMEOUT_LOGIN_MS = 20_000
// Medido em 08/12/2026: 8 dias levaram 25 s. A varredura do mês com o mês anterior junto cabe aqui.
const TIMEOUT_RELATORIO_MS = 300_000
const TIMEOUT_ENVIO_MS = 320_000
const LOCK_ABANDONADO_MS = 30 * 60 * 1000
const FALHAS_PARA_AVISAR = 3
const PAUSA_ENTRE_PARTES_MS = 65_000

// foraDeAlcance existe só para o log registrar a troca de estado, não uma linha a cada 5 min.
type Estado = EstadoColeta & { falhasSeguidas?: number; foraDeAlcance?: boolean }

type Args = { dryRun: boolean; agora: boolean; inicio?: string; fim?: string }

// ── utilidades ───────────────────────────────────────────────────────────────────────────

function log(msg: string): void {
  const linha = `${new Date().toISOString()} ${msg}`
  console.warn(linha)
  try {
    mkdirSync(join(homedir(), 'Library', 'Logs'), { recursive: true })
    appendFileSync(ARQ_LOG, linha + '\n')
  } catch {
    // Log local é conveniência; a coleta não para por ele.
  }
}

function lerArgs(argv: string[]): Args {
  const args: Args = { dryRun: false, agora: false }
  for (const a of argv) {
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--agora') args.agora = true
    else if (a.startsWith('--inicio=')) args.inicio = a.slice('--inicio='.length)
    else if (a.startsWith('--fim=')) args.fim = a.slice('--fim='.length)
    else throw new Error(`Argumento desconhecido: ${a}`)
  }
  const iso = /^\d{4}-\d{2}-\d{2}$/
  if ((args.inicio && !iso.test(args.inicio)) || (args.fim && !iso.test(args.fim))) {
    throw new Error('Datas em AAAA-MM-DD.')
  }
  if (Boolean(args.inicio) !== Boolean(args.fim)) throw new Error('Informe --inicio e --fim juntos.')
  return args
}

function lerEstado(): Estado {
  try {
    return JSON.parse(readFileSync(ARQ_ESTADO, 'utf8')) as Estado
  } catch {
    return {}
  }
}

function gravarEstado(estado: Estado): void {
  mkdirSync(DIR_ESTADO, { recursive: true })
  writeFileSync(ARQ_ESTADO, JSON.stringify(estado, null, 2))
}

function pegarLock(): boolean {
  mkdirSync(DIR_ESTADO, { recursive: true })
  try {
    closeSync(openSync(ARQ_LOCK, 'wx'))
    return true
  } catch {
    // Execução anterior morta no meio (Mac dormiu, kill) não pode travar a coleta para sempre.
    try {
      if (Date.now() - statSync(ARQ_LOCK).mtimeMs > LOCK_ABANDONADO_MS) {
        unlinkSync(ARQ_LOCK)
        closeSync(openSync(ARQ_LOCK, 'wx'))
        return true
      }
    } catch {
      // Outra execução levou o lock entre a checagem e a criação.
    }
    return false
  }
}

function soltarLock(): void {
  try {
    unlinkSync(ARQ_LOCK)
  } catch {
    // Já removido.
  }
}

async function fetchComTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
}

async function keychain(servico: string): Promise<{ conta: string; senha: string }> {
  try {
    const { stdout: senha } = await run('security', ['find-generic-password', '-s', servico, '-w'])
    const { stdout: atributos } = await run('security', ['find-generic-password', '-s', servico])
    const conta = /"acct"<blob>="([^"]*)"/.exec(atributos)?.[1] ?? ''
    return { conta, senha: senha.replace(/\n$/, '') }
  } catch {
    // Sem repassar o erro do `security`: a saída dele pode trazer atributos do item.
    throw new Error(`Item ${servico} não encontrado no Keychain (veja scripts/coletor/README.md).`)
  }
}

async function avisarNoMac(mensagem: string): Promise<void> {
  const texto = mensagem.replace(/["\\]/g, ' ')
  try {
    await run('osascript', ['-e', `display notification "${texto}" with title "Coletor Wave"`])
  } catch {
    // Sem permissão de notificação: fica só no log.
  }
}

// ── wvsa8 ────────────────────────────────────────────────────────────────────────────────

class FalhaWvsa extends Error {}

class CookieJar {
  private cookies = new Map<string, string>()
  guardar(res: Response): void {
    for (const c of res.headers.getSetCookie()) {
      const [par] = c.split(';')
      const i = par!.indexOf('=')
      if (i > 0) this.cookies.set(par!.slice(0, i).trim(), par!.slice(i + 1).trim())
    }
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
  }
}

async function wvsaAlcancavel(): Promise<boolean> {
  try {
    await fetchComTimeout(`${WVSA_BASE}/login`, { redirect: 'manual' }, TIMEOUT_ALCANCE_MS)
    return true
  } catch {
    return false
  }
}

async function loginWvsa(usuario: string, senha: string): Promise<CookieJar> {
  const jar = new CookieJar()

  const pagina = await fetchComTimeout(`${WVSA_BASE}/login`, { redirect: 'manual' }, TIMEOUT_LOGIN_MS)
  jar.guardar(pagina)
  const html = await pagina.text()
  const csrf = /name="_token"\s+value="([^"]+)"/.exec(html)?.[1]
  if (!csrf) throw new FalhaWvsa('Página de login do wvsa8 sem o campo _token (o formulário mudou?).')

  const resposta = await fetchComTimeout(
    `${WVSA_BASE}/login`,
    {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: jar.header() },
      body: new URLSearchParams({ _token: csrf, username: usuario, password: senha, submit: '' }).toString(),
    },
    TIMEOUT_LOGIN_MS,
  )
  jar.guardar(resposta)
  const destino = resposta.headers.get('location') ?? ''
  if (resposta.status !== 302 || /\/login\b/.test(destino)) {
    throw new FalhaWvsa('Login no wvsa8 recusado (usuário ou senha do Keychain).')
  }
  return jar
}

async function baixarRelatorio(jar: CookieJar, inicio: string, fim: string): Promise<Uint8Array> {
  const url = `${WVSA_BASE}/relatorios/operacional8/csv/${inicio}/${fim}/all/null/N`
  const res = await fetchComTimeout(url, { redirect: 'manual', headers: { Cookie: jar.header() } }, TIMEOUT_RELATORIO_MS)
  if (res.status === 302) throw new FalhaWvsa('Sessão do wvsa8 recusada ao baixar o relatório.')
  if (res.status !== 200) throw new FalhaWvsa(`Relatório do wvsa8 respondeu HTTP ${res.status}.`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  // Página HTML no lugar do CSV (erro do servidor, tela de login) começa com "<".
  if (bytes[0] === 0x3c) throw new FalhaWvsa('O wvsa8 devolveu uma página no lugar do relatório.')
  return bytes
}

// ── envio para a Vercel ──────────────────────────────────────────────────────────────────

type RespostaApi = { resultado: string; mensagem?: string; [k: string]: unknown }

async function enviar(
  token: string,
  campos: { janelaInicio: string; janelaFim: string; linhas?: number; erro?: string },
  xlsx: Buffer | null,
  dryRun: boolean,
): Promise<{ status: number; corpo: RespostaApi }> {
  const form = new FormData()
  form.set('janelaInicio', campos.janelaInicio)
  form.set('janelaFim', campos.janelaFim)
  if (campos.linhas !== undefined) form.set('linhas', String(campos.linhas))
  if (campos.erro) form.set('erro', campos.erro)
  if (xlsx) {
    form.set(
      'arquivo',
      new Blob([new Uint8Array(xlsx)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      `operacional8-${campos.janelaInicio}-a-${campos.janelaFim}.xlsx`,
    )
  }

  const res = await fetchComTimeout(
    INGEST_URL + (dryRun ? '?dryRun=1' : ''),
    { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form },
    TIMEOUT_ENVIO_MS,
  )
  const texto = await res.text()
  let corpo: RespostaApi
  try {
    corpo = JSON.parse(texto) as RespostaApi
  } catch {
    corpo = { resultado: 'erro', mensagem: `Resposta inesperada (HTTP ${res.status}): ${texto.slice(0, 200)}` }
  }
  return { status: res.status, corpo }
}

// ── execução ─────────────────────────────────────────────────────────────────────────────

async function registrarFalha(estado: Estado, mensagem: string, dryRun: boolean): Promise<void> {
  log(`ERRO ${mensagem}`)
  if (dryRun) return
  const falhas = (estado.falhasSeguidas ?? 0) + 1
  gravarEstado({ ...estado, falhasSeguidas: falhas, ultimaFalha: new Date().toISOString() })
  if (falhas === FALHAS_PARA_AVISAR) {
    await avisarNoMac(`A coleta falhou ${falhas} vezes seguidas: ${mensagem.slice(0, 120)}`)
  }
}

async function main(): Promise<number> {
  const args = lerArgs(process.argv.slice(2))
  const estado = lerEstado()

  // O launchd chama a cada 5 min; fora da vez, sai sem rede e sem log. Execução manual
  // (datas, simulação ou --agora) sempre coleta.
  const manual = args.agora || args.dryRun || Boolean(args.inicio)
  if (!manual && !deveColetar(estado, new Date())) return 0

  if (!pegarLock()) {
    log('Outra coleta em andamento; esta foi pulada.')
    return 0
  }

  try {
    if (!(await wvsaAlcancavel())) {
      if (!estado.foraDeAlcance) {
        log('wvsa8 fora de alcance (sem VPN ou fora da rede interna); tentando de novo a cada 5 min.')
        if (!args.dryRun) gravarEstado({ ...estado, foraDeAlcance: true })
      }
      return 0
    }
    if (estado.foraDeAlcance) {
      log('Conexão com o wvsa8 voltou; retomando a coleta.')
      estado.foraDeAlcance = false
    }
    const hoje = hojeNoFuso(new Date())
    const janela = args.inicio && args.fim
      ? { inicio: args.inicio, fim: args.fim, varreduraMes: false }
      : calcularJanela(hoje, estado, new Date())
    log(`Coletando ${janela.inicio} a ${janela.fim}${janela.varreduraMes ? ' (varredura do mês)' : ''}${args.dryRun ? ' [SIMULAÇÃO]' : ''}`)

    const { senha: token } = await keychain(KEYCHAIN_TOKEN)
    const partes = dividirPorMes(janela.inicio, janela.fim)
    let jar: CookieJar | null = null

    for (const [i, parte] of partes.entries()) {
      // A rota recusa duas chamadas do mesmo token em menos de 1 minuto.
      if (i > 0) await new Promise((r) => setTimeout(r, PAUSA_ENTRE_PARTES_MS))
      const rotulo = partes.length > 1 ? ` [parte ${i + 1}/${partes.length}: ${parte.inicio} a ${parte.fim}]` : ''

      let xlsx: Buffer
      let linhas: number
      try {
        if (!jar) {
          const { conta: usuario, senha } = await keychain(KEYCHAIN_WVSA)
          if (!usuario) throw new FalhaWvsa(`Item ${KEYCHAIN_WVSA} do Keychain sem o usuário na conta.`)
          jar = await loginWvsa(usuario, senha)
        }
        const inicioDownload = Date.now()
        const bytes = await baixarRelatorio(jar, parte.inicio, parte.fim)
        const csv = parseOperacionalCsv(bytes)
        linhas = csv.linhasExcel.length
        xlsx = operacionalCsvToXlsx(csv)
        log(`Relatório${rotulo}: ${linhas} linhas, ${bytes.byteLength} bytes do wvsa8, xlsx de ${xlsx.length} bytes, ${Math.round((Date.now() - inicioDownload) / 1000)} s.`)
      } catch (err) {
        if (!(err instanceof FalhaWvsa) && !(err instanceof OperacionalCsvError)) throw err
        // A Vercel fica sabendo, para a tela mostrar o motivo em vez de só "dados antigos".
        if (!args.dryRun) {
          await enviar(token, { janelaInicio: parte.inicio, janelaFim: parte.fim, erro: err.message }, null, false).catch(
            () => undefined,
          )
        }
        await registrarFalha(estado, err.message, args.dryRun)
        return 1
      }

      const { status, corpo } = await enviar(
        token,
        { janelaInicio: parte.inicio, janelaFim: parte.fim, linhas },
        xlsx,
        args.dryRun,
      )

      if (corpo.resultado === 'simulacao') {
        log(`SIMULAÇÃO concluída${rotulo} (nada foi gravado):`)
        console.warn(JSON.stringify(corpo, null, 2))
        continue
      }

      if (corpo.resultado === 'sucesso' || corpo.resultado === 'sem_mudanca') {
        log(`OK${rotulo} ${corpo.resultado} ${JSON.stringify(corpo.counts ?? { uploadId: corpo.uploadId })}`)
        continue
      }

      // Ocupado e rápido demais não são falha da coleta: a próxima hora resolve.
      if (corpo.resultado === 'ocupado' || corpo.resultado === 'rapido_demais') {
        log(`Pulada pela Vercel${rotulo}: ${corpo.mensagem ?? corpo.resultado}`)
        return 0
      }

      await registrarFalha(estado, `HTTP ${status}${rotulo}: ${corpo.mensagem ?? JSON.stringify(corpo)}`, args.dryRun)
      return 1
    }

    // Estado só avança quando todas as partes entraram; simulação nunca mexe nele.
    if (!args.dryRun) {
      gravarEstado({
        ultimoSucesso: new Date().toISOString(),
        ultimaVarreduraMes: janela.varreduraMes ? hoje : estado.ultimaVarreduraMes,
        falhasSeguidas: 0,
      })
    }
    return 0
  } finally {
    soltarLock()
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    const mensagem = err instanceof Error ? err.message : String(err)
    log(`ERRO inesperado: ${mensagem}`)
    soltarLock()
    process.exit(1)
  })
