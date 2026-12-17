import { useCallback, useEffect, useRef, useState } from 'react'
import {
  carregarObraECapitulos,
  carregarVideos,
  ErroSenhaIncorreta,
  lerAudioPreferido,
  lerPosicaoAnime,
  marcarLido,
  posicaoMaisRecente,
  salvarAudioPreferido,
  salvarPosicaoAnime,
  salvarProgressoNoBanco,
  type Capitulo,
  type ObraLeitor,
  type VideoEpisodio,
} from '../lib/dados'
import { ErroSemRede } from '../lib/rede'
import { esquecerSenha } from '../lib/senha'

// Player de anime: o vídeo do episódio toca aqui mesmo, num <video>, em vez de
// abrir o site de origem (que é cheio de anúncios). O vídeo é HLS, que o
// Safari do iPhone toca sozinho. Episódio assistido conta como capítulo lido.

// Passou desta fração do episódio (o resto costuma ser o encerramento): conta
// como assistido.
const FRACAO_ASSISTIDO = 0.9
// De quanto em quanto tempo o ponto do vídeo é gravado no aparelho e no banco
// (ao pausar, sair do app ou trocar de episódio, grava na hora).
const SALVAR_POSICAO_MS = 5000
const SALVAR_NO_BANCO_MS = 20000
// Ponto salvo muito no começo ou muito no fim não vale a pena retomar.
const RETOMAR_MINIMO_S = 5
const RETOMAR_FOLGA_FIM_S = 15
// Ficou fora do app menos que isto: o vídeo continua como estava.
const VOLTA_RAPIDA_MS = 5000

// Atalhos de teclado (computador): setas pulam, espaço pausa, 1/2/3 escolhem
// o tamanho do pulo e 4 liga/desliga a tela cheia. O pulo fica no aparelho.
const PULOS: Record<string, number> = { '1': 5, '2': 10, '3': 15 }
const CHAVE_PULO = 'manhua-anime-pulo'
// Quanto tempo o aviso do atalho ("+10 s") fica sobre o vídeo
const DICA_MS = 900
// Mouse parado por este tempo com o vídeo tocando: some a barra e o cursor
const PARADO_MS = 2500
// Player (hls.js) que não se recupera sozinho é remontado com link novo; mais
// que isto de vezes nesta janela de tempo, desiste e mostra o erro
const RECARGAS_MAXIMO = 3
const RECARGAS_JANELA_MS = 2 * 60 * 1000

function lerPulo(): number {
  try {
    const valor = Number(localStorage.getItem(CHAVE_PULO))
    return Object.values(PULOS).includes(valor) ? valor : 10
  } catch {
    return 10
  }
}

function salvarPulo(segundos: number) {
  try {
    localStorage.setItem(CHAVE_PULO, String(segundos))
  } catch {
    // Armazenamento indisponível: vale só até fechar a página
  }
}

type EstadoVideo =
  | { estado: 'carregando' }
  | { estado: 'pronto'; videos: VideoEpisodio[]; urlSite: string | null }
  | { estado: 'erro'; mensagem: string }

const NOMES_AUDIO: Record<string, string> = { dublado: 'Dublado', legendado: 'Legendado' }

// Episódio para abrir: o que estava sendo assistido (no aparelho ou, se for
// mais recente, em outro aparelho, pelo banco); senão o primeiro não
// assistido; senão o último. O ponto vencedor fica gravado no aparelho, que é
// de onde o player o lê ao carregar o vídeo.
function episodioInicial(obra: ObraLeitor, capitulos: Capitulo[]): number {
  const salvo = posicaoMaisRecente(lerPosicaoAnime(obra.id), obra)
  if (salvo && capitulos.some((c) => c.numero === salvo.numero)) {
    salvarPosicaoAnime(obra.id, salvo)
    return salvo.numero
  }
  return (capitulos.find((c) => !c.lido) ?? capitulos[capitulos.length - 1]).numero
}

// Toca o HLS pelo player do próprio navegador só no Safari/iPhone (onde ele é
// confiável) ou quando não há MediaSource para o hls.js. O Chrome/Edge/Opera
// recentes também dizem que tocam HLS sozinhos, mas o player deles parava a
// cada 1 a 3 minutos sem chance de recuperação (visto no Opera, 2026-12-17):
// neles vai sempre o hls.js pelo proxy, que insiste e se recupera.
const TOCA_HLS_NATIVO = (() => {
  if (typeof document === 'undefined') return false
  if (document.createElement('video').canPlayType('application/vnd.apple.mpegurl') === '') return false
  const ua = navigator.userAgent
  const safari = /Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Android/.test(ua)
  const semMediaSource = !('MediaSource' in window) && !('ManagedMediaSource' in window)
  return safari || /iPhone|iPad|iPod/.test(ua) || semMediaSource
})()

export function TelaAnime({ obraId, aoPerderAcesso }: { obraId: number; aoPerderAcesso: () => void }) {
  const [obra, setObra] = useState<ObraLeitor | null>(null)
  const [capitulos, setCapitulos] = useState<Capitulo[]>([])
  const [erroObra, setErroObra] = useState<{ mensagem: string; semRede: boolean } | null>(null)
  // Número do episódio aberto
  const [numero, setNumero] = useState<number | null>(null)
  const [resultado, setResultado] = useState<{ chave: string; video: EstadoVideo } | null>(null)
  const [audio, setAudio] = useState(() => lerAudioPreferido())
  const [tentativa, setTentativa] = useState(0)
  // Pedido em que o <video> não conseguiu tocar o endereço
  const [falhaNaChave, setFalhaNaChave] = useState<string | null>(null)
  // Código técnico da última falha (aparece na tela de erro, para diagnóstico)
  const [detalheFalha, setDetalheFalha] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [pulo, setPulo] = useState(() => lerPulo())
  // Aviso rápido do atalho sobre o vídeo ("+10 s", "Pulo: 5 s")
  const [dica, setDica] = useState<{ texto: string; id: number } | null>(null)
  const elementoPlayer = useRef<HTMLDivElement>(null)
  const elementoVideo = useRef<HTMLVideoElement>(null)
  // Quando o player foi remontado por erro (para não ficar em laço)
  const recargas = useRef<number[]>([])

  // Atalhos de teclado. Ficam na janela inteira (não só com o vídeo em foco) e
  // cancelam o comportamento padrão: sem isso, com o vídeo em foco, o próprio
  // player também pularia (pulo em dobro) e o espaço rolaria a página.
  useEffect(() => {
    const mostrar = (texto: string) => setDica({ texto, id: Date.now() })

    const aoTeclar = (e: KeyboardEvent) => {
      // Digitando num campo, ou com Ctrl/Alt/Cmd (atalhos do navegador): não mexe
      const alvo = e.target as HTMLElement | null
      if (alvo && (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA' || alvo.tagName === 'SELECT' || alvo.isContentEditable)) return
      if (e.ctrlKey || e.altKey || e.metaKey) return

      const el = elementoVideo.current

      if (e.key in PULOS) {
        e.preventDefault()
        setPulo(PULOS[e.key])
        salvarPulo(PULOS[e.key])
        mostrar(`Pulo: ${PULOS[e.key]} s`)
        return
      }

      if (e.key === '4') {
        e.preventDefault()
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
        else void elementoPlayer.current?.requestFullscreen().catch(() => {})
        return
      }

      if (!el) return

      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        const sinal = e.key === 'ArrowRight' ? 1 : -1
        const fim = Number.isFinite(el.duration) ? el.duration : Infinity
        el.currentTime = Math.min(fim, Math.max(0, el.currentTime + sinal * pulo))
        mostrar(`${sinal > 0 ? '+' : '−'}${pulo} s`)
        return
      }

      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        if (el.paused) {
          void el.play().catch(() => {})
          mostrar('▶')
        } else {
          el.pause()
          mostrar('❚❚')
        }
      }
    }

    // Fase de captura: chega antes do controle do próprio <video>
    window.addEventListener('keydown', aoTeclar, true)
    return () => window.removeEventListener('keydown', aoTeclar, true)
  }, [pulo])

  // Barra do player e cursor somem com o mouse parado e o vídeo tocando. O
  // navegador sozinho não faz isso direito: com o vídeo em foco (depois de um
  // clique) a barra fica presa, e na tela cheia do quadro (tecla 4) o cursor
  // não some. Só no computador (com mouse); no iPhone o player fica como é.
  const [ocioso, setOcioso] = useState(false)
  const temPlayer = obra !== null && capitulos.length > 0
  useEffect(() => {
    const player = elementoPlayer.current
    if (!player || !window.matchMedia('(hover: hover)').matches) return
    let timer: ReturnType<typeof setTimeout> | undefined

    const agendar = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const el = elementoVideo.current
        if (el && !el.paused) setOcioso(true)
      }, PARADO_MS)
    }
    const mexeu = () => {
      setOcioso(false)
      agendar()
    }
    const pausou = () => {
      clearTimeout(timer)
      setOcioso(false)
    }

    player.addEventListener('mousemove', mexeu)
    player.addEventListener('mousedown', mexeu)
    // play/pause do <video> não sobem pela página: captura no quadro do player
    player.addEventListener('play', agendar, true)
    player.addEventListener('pause', pausou, true)
    return () => {
      clearTimeout(timer)
      player.removeEventListener('mousemove', mexeu)
      player.removeEventListener('mousedown', mexeu)
      player.removeEventListener('play', agendar, true)
      player.removeEventListener('pause', pausou, true)
    }
  }, [temPlayer])

  // O aviso do atalho some sozinho
  useEffect(() => {
    if (!dica) return
    const t = setTimeout(() => setDica(null), DICA_MS)
    return () => clearTimeout(t)
  }, [dica])

  const ultimoSalvo = useRef(0)
  const ultimoNoBanco = useRef(0)
  // Já marcou este episódio como assistido nesta sessão (não repete a cada segundo)
  const jaMarcou = useRef<number | null>(null)
  // Ao acabar um episódio o próximo começa sozinho
  const tocarAoCarregar = useRef(false)
  const itemAtual = useRef<HTMLLIElement>(null)
  const elementoLista = useRef<HTMLUListElement>(null)

  // A obra e os episódios
  useEffect(() => {
    let cancelado = false
    carregarObraECapitulos(obraId)
      .then(({ obra, capitulos }) => {
        if (cancelado) return
        setObra(obra)
        setCapitulos(capitulos)
        if (capitulos.length > 0) setNumero(episodioInicial(obra, capitulos))
      })
      .catch((e: Error) => {
        if (!cancelado) setErroObra({ mensagem: e.message, semRede: e instanceof ErroSemRede })
      })
    return () => {
      cancelado = true
    }
  }, [obraId])

  const capitulo = capitulos.find((c) => c.numero === numero) ?? null
  const indice = capitulo ? capitulos.indexOf(capitulo) : -1
  const anterior = indice > 0 ? capitulos[indice - 1] : null
  const proximo = indice >= 0 && indice < capitulos.length - 1 ? capitulos[indice + 1] : null

  // Os vídeos do episódio aberto (o link expira: pede de novo a cada episódio).
  // O resultado vem marcado com a chave do pedido: se o episódio (ou a
  // tentativa) mudou, o que estava guardado é de outro pedido e a tela mostra
  // "carregando".
  const capituloId = capitulo?.id ?? null
  const chave = `${capituloId}-${tentativa}`
  useEffect(() => {
    if (capituloId === null) return
    let cancelado = false

    // Nova tentativa (ou volta do segundo plano): link novo, sem a cópia do navegador
    carregarVideos(capituloId, tentativa > 0)
      .then(({ videos, urlSite }) => {
        if (!cancelado) setResultado({ chave, video: { estado: 'pronto', videos, urlSite } })
      })
      .catch((e: Error) => {
        if (!cancelado) setResultado({ chave, video: { estado: 'erro', mensagem: e.message } })
      })
    return () => {
      cancelado = true
    }
  }, [capituloId, chave, tentativa])

  // Saiu do app (outra conversa, tela bloqueada): o iPhone suspende o vídeo e,
  // na volta, o player fica preso na conexão derrubada — o play não faz nada.
  // Ao sair, guarda o segundo exato; ao voltar com o vídeo pausado, pede um
  // link novo e monta o player de novo, no mesmo ponto.
  useEffect(() => {
    let saiuEm = 0

    const aoMudarVisibilidade = () => {
      const el = elementoVideo.current
      if (document.visibilityState === 'hidden') {
        saiuEm = Date.now()
        if (el && numero !== null && el.currentTime > 0) {
          // No aparelho e no banco (para continuar de outro aparelho)
          const posicao = { numero, segundos: el.currentTime, em: new Date().toISOString() }
          salvarPosicaoAnime(obraId, posicao)
          void salvarProgressoNoBanco(obraId, posicao).catch(() => {})
        }
        return
      }
      // Voltou. Uma olhada rápida (menos de 5 s) não derruba nada
      if (saiuEm === 0 || Date.now() - saiuEm < VOLTA_RAPIDA_MS) return
      saiuEm = 0
      if (el && !el.paused) return
      setTentativa((t) => t + 1)
    }

    document.addEventListener('visibilitychange', aoMudarVisibilidade)
    return () => document.removeEventListener('visibilitychange', aoMudarVisibilidade)
  }, [obraId, numero])

  const video: EstadoVideo = resultado?.chave === chave ? resultado.video : { estado: 'carregando' }
  const falhaPlayer = falhaNaChave === chave

  // A lista rola até o episódio aberto (só a lista: a página fica parada, com
  // o player à vista)
  useEffect(() => {
    const lista = elementoLista.current
    const item = itemAtual.current
    if (lista && item) lista.scrollTop = item.offsetTop - lista.clientHeight / 2 + item.clientHeight / 2
  }, [numero, capitulos.length])

  // O vídeo do áudio escolhido; se ele não existe para este episódio, o outro
  const videos = video.estado === 'pronto' ? video.videos : []
  const escolhido = videos.find((v) => v.audio === audio) ?? videos[0] ?? null

  // Navegador sem HLS próprio (Chrome, Opera, Firefox no computador): o hls.js
  // toca o vídeo pelo proxy, que dá a permissão (CORS) que o servidor de vídeo
  // não dá. Só é baixado nesses navegadores.
  const urlProxy = TOCA_HLS_NATIVO ? null : (escolhido?.url_proxy ?? null)
  const semCaminho = !TOCA_HLS_NATIVO && escolhido !== null && !urlProxy
  useEffect(() => {
    const el = elementoVideo.current
    if (!urlProxy || !el) return
    let cancelado = false
    let hls: { destroy: () => void } | null = null
    let removerErroDoVideo = () => {}

    void import('hls.js').then(({ default: Hls }) => {
      if (cancelado) return
      if (!Hls.isSupported()) {
        setFalhaNaChave(chave)
        return
      }
      // Mais paciência que o padrão com cada pedaço do vídeo: pela rede de
      // casa/celular, um pedaço às vezes demora ou falha uma vez, e o padrão
      // desistia e parava o vídeo a cada 1 a 3 minutos (visto em 2026-12-17)
      const insistir = {
        maxTimeToFirstByteMs: 15000,
        maxLoadTimeMs: 60000,
        timeoutRetry: { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
        errorRetry: { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
      }
      const instancia = new Hls({
        fragLoadPolicy: { default: insistir },
        playlistLoadPolicy: { default: insistir },
        manifestLoadPolicy: { default: insistir },
        // Carrega bem à frente (até 10 min, ou ~300 MB): se um pedaço falhar,
        // sobra tempo para tentar de novo sem o vídeo parar
        maxBufferLength: 600,
        maxMaxBufferLength: 600,
        // O navegador limita a memória do vídeo (~150 MB no Chromium): fica abaixo
        // disso e descarta o que já passou (mais de 90 s atrás) para abrir espaço
        maxBufferSize: 100 * 1000 * 1000,
        backBufferLength: 90,
      })
      hls = instancia
      // Recuperações nesta montagem do player; volta a zero quando um pedaço chega
      let recuperacoes = 0

      // A playlist oferece o vídeo em AV1 e em H.264. O H.264 é mais leve de
      // decodificar e funciona em todo navegador: fica com a melhor versão
      // H.264, quando existe
      instancia.on(Hls.Events.MANIFEST_PARSED, (_evento, dados) => {
        let melhor = -1
        dados.levels.forEach((nivel, i) => {
          const h264 = (nivel.videoCodec ?? nivel.attrs?.CODECS ?? '').includes('avc1')
          if (h264 && (melhor < 0 || nivel.height > dados.levels[melhor].height)) melhor = i
        })
        if (melhor >= 0) instancia.currentLevel = melhor
      })

      instancia.on(Hls.Events.FRAG_LOADED, () => {
        recuperacoes = 0
      })

      const falhar = (detalhe: string, media: boolean) => {
        // 1º e 2º erro grave: recupera ali mesmo, do ponto onde está
        if (recuperacoes < 2) {
          recuperacoes++
          if (media) instancia.recoverMediaError()
          else instancia.startLoad(el.currentTime)
          return
        }

        // Continua falhando: link novo do vídeo, do mesmo segundo, já tocando.
        // Se isso já aconteceu 3 vezes em 2 minutos, desiste e mostra o erro.
        const agora = Date.now()
        recargas.current = recargas.current.filter((t) => agora - t < RECARGAS_JANELA_MS)
        if (recargas.current.length >= RECARGAS_MAXIMO || numero === null) {
          setDetalheFalha(detalhe)
          setFalhaNaChave(chave)
          return
        }
        recargas.current.push(agora)
        salvarPosicaoAnime(obraId, { numero, segundos: el.currentTime })
        tocarAoCarregar.current = !el.paused || el.readyState < 3
        setTentativa((t) => t + 1)
      }

      instancia.on(Hls.Events.ERROR, (_evento, dados) => {
        if (dados.fatal) falhar(`${dados.type} / ${dados.details}`, dados.type === Hls.ErrorTypes.MEDIA_ERROR)
      })

      // Erro do próprio <video> (ex.: pedaço que não decodificou): também passa
      // pela recuperação, em vez de parar na hora
      const aoErroDoVideo = () => falhar(`video / código ${el.error?.code ?? '?'}`, true)
      el.addEventListener('error', aoErroDoVideo)
      removerErroDoVideo = () => el.removeEventListener('error', aoErroDoVideo)

      instancia.loadSource(urlProxy)
      instancia.attachMedia(el)
    })

    return () => {
      cancelado = true
      removerErroDoVideo()
      hls?.destroy()
    }
    // falhaPlayer: ao falhar, o <video> sai da tela e o hls.js é desligado
  }, [urlProxy, chave, falhaPlayer, obraId, numero])

  // Marca ou desmarca o episódio como assistido
  const aoMarcar = useCallback(
    (alvo: Capitulo, lido: boolean) => {
      const aplicar = (valor: boolean) => setCapitulos((lista) => lista.map((c) => (c.id === alvo.id ? { ...c, lido: valor } : c)))

      // Mostra na hora; se o banco recusar, desfaz
      aplicar(lido)
      setAviso(null)

      marcarLido(alvo.id, lido).catch((e: Error) => {
        aplicar(!lido)
        if (e instanceof ErroSenhaIncorreta) {
          esquecerSenha()
          aoPerderAcesso()
          return
        }
        setAviso(`Não foi possível salvar o episódio ${alvo.numero} (sem internet?): ${e.message}`)
      })
    },
    [aoPerderAcesso],
  )

  // Grava onde parou: no aparelho sempre; no banco quando "noBanco" (pausou,
  // saiu do app, trocou de episódio) ou a cada SALVAR_NO_BANCO_MS tocando.
  // Falha no banco (sem internet) não atrapalha: fica o do aparelho.
  function guardarPonto(episodio: number, segundos: number, noBanco: boolean) {
    const posicao = { numero: episodio, segundos, em: new Date().toISOString() }
    salvarPosicaoAnime(obraId, posicao)
    if (!noBanco && Date.now() - ultimoNoBanco.current < SALVAR_NO_BANCO_MS) return
    ultimoNoBanco.current = Date.now()
    void salvarProgressoNoBanco(obraId, posicao).catch(() => {})
  }

  function abrirEpisodio(novo: number) {
    jaMarcou.current = null
    ultimoSalvo.current = 0
    guardarPonto(novo, 0, true)
    setNumero(novo)
  }

  function trocarAudio(novo: string) {
    // Guarda onde estava, para o outro áudio continuar do mesmo ponto
    const el = elementoVideo.current
    if (el && numero !== null) salvarPosicaoAnime(obraId, { numero, segundos: el.currentTime })
    tocarAoCarregar.current = el ? !el.paused : false
    salvarAudioPreferido(novo)
    setAudio(novo)
  }

  // Vídeo pronto: volta ao ponto salvo e, vindo do episódio anterior, já toca
  function aoCarregarVideo() {
    const el = elementoVideo.current
    if (!el || numero === null) return

    const salvo = lerPosicaoAnime(obraId)
    if (salvo?.numero === numero && salvo.segundos > RETOMAR_MINIMO_S && salvo.segundos < el.duration - RETOMAR_FOLGA_FIM_S) {
      el.currentTime = salvo.segundos
    }
    if (tocarAoCarregar.current) {
      tocarAoCarregar.current = false
      void el.play().catch(() => {})
    }
  }

  // Enquanto toca: grava o ponto de tempos em tempos e, perto do fim, marca
  // o episódio como assistido
  function aoAvancar() {
    const el = elementoVideo.current
    if (!el || !capitulo) return

    if (Date.now() - ultimoSalvo.current > SALVAR_POSICAO_MS) {
      ultimoSalvo.current = Date.now()
      guardarPonto(capitulo.numero, el.currentTime, false)
    }

    if (el.duration > 0 && el.currentTime / el.duration >= FRACAO_ASSISTIDO && jaMarcou.current !== capitulo.id) {
      jaMarcou.current = capitulo.id
      if (!capitulo.lido) aoMarcar(capitulo, true)
    }
  }

  // Acabou o episódio: abre o próximo, que começa sozinho
  function aoTerminar() {
    if (!proximo) return
    tocarAoCarregar.current = true
    abrirEpisodio(proximo.numero)
  }

  if (erroObra) {
    return (
      <main className="tela-centro">
        <section className="cartao">
          <p className="erro">Não foi possível abrir o anime: {erroObra.mensagem}</p>
          {erroObra.semRede && <p className="suave pequeno">Anime só toca com internet.</p>}
          <a href="#/">‹ Biblioteca</a>
        </section>
      </main>
    )
  }

  if (!obra) return <main className="tela-centro suave">Carregando…</main>

  if (capitulos.length === 0 || !capitulo) {
    return (
      <main className="tela-centro">
        <section className="cartao">
          <h1>{obra.titulo}</h1>
          <p className="suave">Este anime ainda não tem episódios cadastrados.</p>
          <a href="#/">‹ Biblioteca</a>
        </section>
      </main>
    )
  }

  const urlSite = video.estado === 'pronto' ? video.urlSite : null

  return (
    <main className="anime">
      <header className="anime-topo">
        <a className="menu-voltar" href="#/">
          ‹ Biblioteca
        </a>
        <span className="anime-titulo">{obra.titulo}</span>
      </header>

      {/* Player: proporção 16:9 reservada, para a página não pular ao carregar */}
      <div className={ocioso ? 'anime-player ocioso' : 'anime-player'} ref={elementoPlayer}>
        {dica && (
          <span key={dica.id} className="anime-dica" aria-live="polite">
            {dica.texto}
          </span>
        )}
        {video.estado === 'carregando' && <p className="suave">Carregando episódio {capitulo.numero}…</p>}

        {video.estado === 'erro' && (
          <div className="anime-player-aviso">
            <p className="erro">Não foi possível carregar o episódio {capitulo.numero}.</p>
            <p className="suave pequeno">{video.mensagem}</p>
            <button type="button" className="secundario" onClick={() => setTentativa((t) => t + 1)}>
              Tentar de novo
            </button>
          </div>
        )}

        {video.estado === 'pronto' && escolhido && !falhaPlayer && !semCaminho && (
          <video
            key={escolhido.url}
            ref={elementoVideo}
            src={TOCA_HLS_NATIVO ? escolhido.url : undefined}
            controls={!ocioso}
            playsInline
            preload="metadata"
            onLoadedMetadata={aoCarregarVideo}
            onTimeUpdate={aoAvancar}
            onPause={(e) => {
              // O "pause" do fim do episódio não conta: quem grava ali é o próximo episódio
              if (!e.currentTarget.ended) guardarPonto(capitulo.numero, e.currentTarget.currentTime, true)
            }}
            onEnded={aoTerminar}
            // Com o hls.js, o erro do vídeo passa pela recuperação (no efeito do hls.js)
            onError={TOCA_HLS_NATIVO ? () => setFalhaNaChave(chave) : undefined}
          />
        )}

        {(falhaPlayer || (video.estado === 'pronto' && semCaminho)) && (
          <div className="anime-player-aviso">
            <p className="erro">Não foi possível tocar o vídeo.</p>
            <p className="suave pequeno">
              {semCaminho
                ? 'Este navegador precisa do proxy de vídeo, que não respondeu. No Safari do iPhone o vídeo toca direto.'
                : 'O link do vídeo pode ter expirado: tente de novo.'}
            </p>
            {detalheFalha && <p className="suave pequeno">Detalhe: {detalheFalha}</p>}
            <button type="button" className="secundario" onClick={() => setTentativa((t) => t + 1)}>
              Tentar de novo
            </button>
            {urlSite && (
              <a href={urlSite} target="_blank" rel="noreferrer">
                Abrir no site
              </a>
            )}
          </div>
        )}
      </div>

      <div className="anime-controles">
        <h2 className="anime-episodio">{capitulo.titulo ?? `Episódio ${capitulo.numero}`}</h2>
        <p className="suave pequeno anime-atalhos">
          Teclado: ← → pulam {pulo} s · espaço pausa · 1/2/3 = pulo de 5/10/15 s · 4 = tela cheia
        </p>

        {/* Áudio: só aparece quando o episódio tem mais de um */}
        {videos.length > 1 && (
          <div className="anime-audios">
            {videos.map((v) => (
              <button
                key={v.audio}
                type="button"
                className={v === escolhido ? 'aba ativa' : 'aba'}
                aria-pressed={v === escolhido}
                onClick={() => trocarAudio(v.audio)}
              >
                {NOMES_AUDIO[v.audio] ?? v.audio}
              </button>
            ))}
          </div>
        )}
        {videos.length === 1 && <p className="suave pequeno">Só {NOMES_AUDIO[videos[0].audio]?.toLowerCase() ?? videos[0].audio} neste episódio.</p>}

        <div className="anime-navegacao">
          <button type="button" className="secundario" disabled={!anterior} onClick={() => anterior && abrirEpisodio(anterior.numero)}>
            ‹ Anterior
          </button>
          <button
            type="button"
            className={capitulo.lido ? 'marcado' : 'secundario'}
            onClick={() => {
              jaMarcou.current = capitulo.id
              aoMarcar(capitulo, !capitulo.lido)
            }}
          >
            {capitulo.lido ? '✓ Assistido' : 'Marcar assistido'}
          </button>
          <button type="button" className="secundario" disabled={!proximo} onClick={() => proximo && abrirEpisodio(proximo.numero)}>
            Próximo ›
          </button>
        </div>

        {aviso && (
          <button type="button" className="aviso-flutuante" onClick={() => setAviso(null)}>
            {aviso}
          </button>
        )}
      </div>

      <ul ref={elementoLista} className="anime-lista">
        {capitulos.map((c) => (
          <li key={c.id} ref={c.numero === numero ? itemAtual : undefined}>
            <button
              type="button"
              className={c.numero === numero ? 'anime-item atual' : 'anime-item'}
              onClick={() => abrirEpisodio(c.numero)}
            >
              <span className="anime-item-titulo">{c.titulo ?? `Episódio ${c.numero}`}</span>
              {c.lido && <span className="anime-item-visto">✓</span>}
            </button>
          </li>
        ))}
      </ul>
    </main>
  )
}
