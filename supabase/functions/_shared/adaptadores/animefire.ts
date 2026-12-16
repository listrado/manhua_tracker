// AnimeFire (animefire.one): site de ANIME. O site é um app Angular e os dados
// vêm de uma API JSON em api.<domínio> (mapeada em 2026-12-16):
//
//   GET /animes?q=<termo>   -> { data: [{ id, titles: { BR, JP, US }, poster_src }] }
//   GET /anime/<id>         -> { data: { hero, seasons, episodes } }
//   GET /episode/<id>       -> { data: { streams: [{ audio, is_offline, url, qualities }] } }
//
// Aqui "capítulo" é o episódio. A API numera os episódios por temporada
// (a 2ª temporada de Black Clover recomeça do 1), mas cada temporada informa
// first_episode_number: o número guardado é o absoluto (1 a 181), igual ao que
// o site mostra na lista.
//
// O vídeo é HLS (o nome termina em .jpg, mas é uma playlist .m3u8) e não exige
// Referer. O link do vídeo expira: é pedido na hora de assistir, nunca guardado.
import type { Adaptador, CapituloRemoto, DadosObra, Http, ResultadoBusca, VideoEpisodio } from './tipos.ts'

type Titulos = Record<string, string | null | undefined>
type AnimeResumo = { id: string; titles: Titulos; poster_src: string | null }
type Temporada = { number: number; first_episode_number: number | null }
type EpisodioApi = { id: string; title: string | null; season: number; number: number }
type AnimeApi = {
  hero: { id: string; titles: Titulos; poster_src: string | null }
  seasons: Temporada[]
  episodes: EpisodioApi[]
}
type Stream = { audio: string; is_offline: boolean; url: string | null; qualities: string[] | null }

// Título principal: o brasileiro; na falta, o primeiro que houver.
function tituloPrincipal(titulos: Titulos): string {
  return titulos.BR ?? Object.values(titulos).find((t): t is string => Boolean(t)) ?? ''
}

// Id do anime em "https://animefire.one/anime/<id>" (com ou sem ?episode=).
function idDoAnime(url: string): string {
  const m = new URL(url).pathname.match(/\/anime\/([^/]+)/)
  if (!m) throw new Error(`Endereço de anime inesperado: ${url}`)
  return m[1]
}

// Id do episódio em "https://animefire.one/anime/<anime>?episode=<id>".
function idDoEpisodio(url: string): string {
  const id = new URL(url).searchParams.get('episode')
  if (!id) throw new Error(`Endereço de episódio inesperado: ${url}`)
  return id
}

// Números absolutos dos episódios. Temporada sem first_episode_number começa
// logo depois do maior número das anteriores.
export function numerarEpisodios(temporadas: Temporada[], episodios: EpisodioApi[]): number[] {
  const inicio = new Map<number, number>()
  let proximo = 1
  for (const t of [...temporadas].sort((a, b) => a.number - b.number)) {
    const primeiro = t.first_episode_number ?? proximo
    inicio.set(t.number, primeiro)
    const daTemporada = episodios.filter((e) => e.season === t.number)
    proximo = primeiro + Math.max(0, ...daTemporada.map((e) => e.number))
  }
  return episodios.map((e) => (inicio.get(e.season) ?? 1) + e.number - 1)
}

export function criarAnimefire(base: string, http: Http): Adaptador {
  const api = base.replace('://', '://api.')

  const pedir = async <T>(caminho: string): Promise<T> => {
    const corpo = JSON.parse(await http(`${api}${caminho}`, { referer: `${base}/` })) as { data?: T }
    if (!corpo.data) throw new Error(`A API do AnimeFire não devolveu dados em ${caminho}`)
    return corpo.data
  }

  // Página do anime (dados e episódios saem do mesmo pedido)
  const lerAnime = (urlObra: string) => pedir<AnimeApi>(`/anime/${idDoAnime(urlObra)}`)

  return {
    slug: 'animefire',

    async buscar(termo: string): Promise<ResultadoBusca[]> {
      const lista = await pedir<AnimeResumo[]>(`/animes?q=${encodeURIComponent(termo)}`)
      return lista.map((a) => ({ titulo: tituloPrincipal(a.titles), url: `${base}/anime/${a.id}`, capaUrl: a.poster_src }))
    },

    async lerObra(urlObra: string): Promise<DadosObra> {
      const { hero } = await lerAnime(urlObra)
      const titulo = tituloPrincipal(hero.titles)
      const outros = Object.values(hero.titles).filter((t): t is string => Boolean(t) && t !== titulo)
      // A capa vem do TMDB; a versão w500 basta para a miniatura
      const capaUrl = hero.poster_src?.replace('/t/p/original/', '/t/p/w500/') ?? null
      return { titulo, capaUrl, titulosAlternativos: [...new Set(outros)] }
    },

    async listarCapitulos(urlObra: string): Promise<CapituloRemoto[]> {
      const anime = await lerAnime(urlObra)
      const numeros = numerarEpisodios(anime.seasons, anime.episodes)
      const vistos = new Set<number>()

      return anime.episodes
        .map((e, i) => ({
          numero: numeros[i],
          titulo: e.title ? `Episódio ${numeros[i]} - ${e.title}` : `Episódio ${numeros[i]}`,
          url: `${base}/anime/${anime.hero.id}?episode=${e.id}`,
        }))
        .filter((c) => !vistos.has(c.numero) && vistos.add(c.numero))
        .sort((a, b) => a.numero - b.numero)
    },

    async listarPaginas(): Promise<string[]> {
      throw new Error('AnimeFire é site de anime: use listarVideos')
    },

    async listarVideos(urlEpisodio: string): Promise<VideoEpisodio[]> {
      const episodio = await pedir<{ streams: Stream[] }>(`/episode/${idDoEpisodio(urlEpisodio)}`)

      // Áudio fora do ar vem com url null
      return episodio.streams
        .filter((s): s is Stream & { url: string } => !s.is_offline && Boolean(s.url))
        .map((s) => ({ audio: s.audio, url: s.url, qualidades: s.qualities ?? [] }))
    },
  }
}
