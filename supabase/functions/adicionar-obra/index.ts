// Edge Function: adiciona uma obra à biblioteca a partir do link dela num dos
// sites cadastrados.
//
//   POST /functions/v1/adicionar-obra
//   { "senha": "...", "url": "https://site/obra/...", "tipo": "manhua", "status": "lendo" }
//   -> { "obra_id": 321, "titulo": "...", "capitulos": 120, "site": "manhuaplus" }
//
// O site sai do domínio do link, conferido contra manhua.sites: link de site
// não cadastrado é recusado (não é um leitor aberto de qualquer endereço).
// A senha de acesso é conferida ANTES de ler o site, e de novo pela função do
// banco que grava (adicionar_obra). Não usa chave de administrador.
import { criarAdaptador } from '../_shared/adaptadores/indice.ts'
import { ErroDesafioCloudflare, type Http } from '../_shared/adaptadores/tipos.ts'

const ORIGENS_PERMITIDAS = ['https://listrado.github.io', 'http://localhost:5173', 'http://127.0.0.1:5173']
const TIPOS = ['manga', 'manhua', 'manhwa', 'anime']
const STATUS = ['lendo', 'nao_iniciada']

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

type Site = { slug: string; dominios: string[]; adaptador: string }

function cabecalhosCors(origem: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origem && ORIGENS_PERMITIDAS.includes(origem) ? origem : ORIGENS_PERMITIDAS[0],
    'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}

const http: Http = async (url, pedido = {}) => {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' }
  if (pedido.referer) headers.Referer = pedido.referer
  if (pedido.ajax) headers['X-Requested-With'] = 'XMLHttpRequest'

  const resposta = await fetch(url, { method: pedido.metodo ?? 'GET', headers, signal: AbortSignal.timeout(25_000) })
  const corpo = await resposta.text()
  if (!resposta.ok && resposta.status !== 403) throw new Error(`HTTP ${resposta.status} em ${url}`)
  return corpo
}

// Chama a API do banco (schema manhua) com a chave pública que o app mandou.
async function banco(chave: string, caminho: string, corpo?: unknown): Promise<Response> {
  return fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/${caminho}`, {
    method: corpo === undefined ? 'GET' : 'POST',
    headers: {
      apikey: chave,
      'Accept-Profile': 'manhua',
      'Content-Profile': 'manhua',
      'Content-Type': 'application/json',
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
}

const semWww = (host: string) => host.toLowerCase().replace(/^www\./, '')

Deno.serve(async (pedido) => {
  const cors = cabecalhosCors(pedido.headers.get('origin'))
  const responder = (corpo: unknown, status: number) =>
    new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } })

  if (pedido.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (pedido.method !== 'POST') return responder({ erro: 'Só POST' }, 405)

  const chave = pedido.headers.get('apikey')
  if (!chave) return responder({ erro: 'Chave da API ausente' }, 401)

  // Valida a entrada
  let entrada: { senha?: string; url?: string; tipo?: string; status?: string }
  try {
    entrada = await pedido.json()
  } catch {
    return responder({ erro: 'Corpo inválido' }, 400)
  }
  let url: URL
  try {
    url = new URL((entrada.url ?? '').trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error()
  } catch {
    return responder({ erro: 'Cole o link completo da obra (começando com https://)' }, 400)
  }
  const status = STATUS.includes(entrada.status ?? '') ? entrada.status! : 'lendo'

  // Senha antes de qualquer acesso ao site
  const conferida = await banco(chave, 'rpc/senha_confere', { p_senha: entrada.senha ?? '' })
  if (!conferida.ok) return responder({ erro: `Não foi possível conferir a senha: ${await conferida.text()}` }, 502)
  if ((await conferida.json()) !== true) return responder({ erro: 'Senha incorreta' }, 403)

  // Qual site cadastrado é dono desse domínio
  const sites = (await (await banco(chave, 'sites?select=slug,dominios,adaptador&ativo=is.true')).json()) as Site[]
  const host = semWww(url.hostname)
  const site = sites.find((s) => s.dominios.some((d) => semWww(d) === host))
  if (!site) return responder({ erro: `O site ${url.hostname} não está entre os sites cadastrados` }, 400)

  // Site de anime: o tipo é sempre anime
  const adaptador = criarAdaptador(site, http)
  const tipo = adaptador.listarVideos ? 'anime' : TIPOS.includes(entrada.tipo ?? '') ? entrada.tipo! : 'manhua'

  try {
    const dados = await adaptador.lerObra(url.href)
    const capitulos = await adaptador.listarCapitulos(url.href)
    if (!dados.titulo) return responder({ erro: 'Não achei o título da obra nesse link. É a página da obra (não de um capítulo)?' }, 422)
    if (capitulos.length === 0) return responder({ erro: 'A página não trouxe nenhum capítulo. É a página da obra (não de um capítulo)?' }, 422)

    const gravado = await banco(chave, 'rpc/adicionar_obra', {
      p_senha: entrada.senha,
      p_site_slug: site.slug,
      p_url_obra: url.href,
      p_titulo: dados.titulo,
      p_titulos_alt: dados.titulosAlternativos.slice(0, 15),
      p_tipo: tipo,
      p_status: status,
      p_capa_url: dados.capaUrl,
      p_capitulos: capitulos.map((c) => ({ n: c.numero, t: c.titulo, u: c.url })),
    })
    if (!gravado.ok) return responder({ erro: `O banco recusou: ${await gravado.text()}` }, 502)

    return responder({ obra_id: await gravado.json(), titulo: dados.titulo, capitulos: capitulos.length, site: site.slug, tipo }, 200)
  } catch (erro) {
    const motivo =
      erro instanceof ErroDesafioCloudflare ? 'o site bloqueou a leitura (Cloudflare)' : erro instanceof Error ? erro.message : String(erro)
    return responder({ erro: `Não foi possível ler a obra: ${motivo}` }, 502)
  }
})
