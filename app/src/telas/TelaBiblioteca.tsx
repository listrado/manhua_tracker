import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Logo } from '../componentes/Logo'
import { estadoDoDownload, pararDownload } from '../lib/baixar'
import {
  CRITERIOS,
  estaEmDia,
  estaQuente,
  fracaoLida,
  lerEsconderEmDia,
  lerOrdenacao,
  ordenar,
  salvarEsconderEmDia,
  salvarOrdenacao,
  type Criterio,
  type Ordenacao,
} from '../lib/ordenacao'
import { PainelAdicionar } from '../componentes/PainelAdicionar'
import { guardarCapasQueFaltam, TIPOS, urlDaCapa, type Capitulo, type ObraLeitor, type TipoObra } from '../lib/dados'
import {
  apagarCapitulos,
  apagarObra,
  capitulosDaObra,
  emFaixas,
  formatarBytes,
  lerCapas,
  obrasGuardadas,
  resumoPorObra,
  type CapaGuardada,
  type CapituloGuardado,
  type ResumoOffline,
} from '../lib/offline'
import { comPrazo, semConexao } from '../lib/rede'
import { supabase } from '../lib/supabase'

// Biblioteca: lista as obras em duas abas, com busca, ordenação e capa; tocar
// numa obra abre o leitor. Obras "hot" (capítulo novo em obra que estava em
// dia) ficam no topo por uma semana. Aba "Confirmar", adicionar obra e as
// ações por obra ainda não existem.
//
// Sem internet, entra no MODO OFFLINE: mostra só as obras baixadas no aparelho
// (de todas as abas), com a capa guardada, e volta sozinha quando a internet volta.

type Fonte = { url_obra: string; prioridade: number; ativa: boolean }

type Obra = {
  id: number
  titulo: string
  titulo_normalizado: string
  titulos_alternativos: string[]
  status: 'lendo' | 'nao_iniciada' | 'pausada' | 'concluida'
  capitulo_atual: number | null
  total_capitulos: number | null
  capa_path: string | null
  tem_novo: boolean
  ultima_leitura_em: string | null
  quente_ate: string | null
  // Listas guardadas antes do anime existir não têm o campo: são mangá
  tipo?: TipoObra
  fontes: Fonte[]
}

// "baixadas" não é um status da obra: mostra as obras (de qualquer aba) que têm
// algo guardado no aparelho, com o que está guardado e os botões de apagar
type Aba = 'lendo' | 'nao_iniciada' | 'baixadas'

const ABAS: { id: Aba; nome: string }[] = [
  { id: 'lendo', nome: 'Lendo' },
  { id: 'nao_iniciada', nome: 'Ler depois' },
  { id: 'baixadas', nome: 'Baixadas' },
]

const NOME_DO_TIPO = Object.fromEntries(TIPOS.map((t) => [t.id, t.nome])) as Record<TipoObra, string>

// Filtro por tipo, guardado no aparelho ('todos' = sem filtro)
type FiltroTipo = TipoObra | 'todos'
const CHAVE_FILTRO_TIPO = 'manhua-filtro-tipo'

function lerFiltroTipo(): FiltroTipo {
  try {
    const valor = localStorage.getItem(CHAVE_FILTRO_TIPO)
    return TIPOS.some((t) => t.id === valor) ? (valor as TipoObra) : 'todos'
  } catch {
    return 'todos'
  }
}

function salvarFiltroTipo(filtro: FiltroTipo) {
  try {
    localStorage.setItem(CHAVE_FILTRO_TIPO, filtro)
  } catch {
    // Armazenamento indisponível: vale só até fechar a página
  }
}

// Quanto a biblioteca espera pelo servidor antes de entrar no modo offline
const PRAZO_MS = 8000

// Mesma normalização do banco: minúsculas, sem acento, sem pontuação.
function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Link da fonte preferida (menor prioridade) que esteja ativa.
function linkDaObra(obra: Obra): string | null {
  const ativas = obra.fontes.filter((f) => f.ativa).sort((a, b) => a.prioridade - b.prioridade)
  return ativas[0]?.url_obra ?? null
}

// Última lista de obras, guardada no aparelho para a biblioteca abrir sem internet.
const CHAVE_BIBLIOTECA = 'manhua-biblioteca'

function guardarBiblioteca(obras: Obra[]) {
  try {
    localStorage.setItem(CHAVE_BIBLIOTECA, JSON.stringify(obras))
  } catch {
    // Sem espaço ou armazenamento indisponível: a biblioteca só abre com internet
  }
}

function lerBibliotecaGuardada(): Obra[] | null {
  try {
    return JSON.parse(localStorage.getItem(CHAVE_BIBLIOTECA) ?? 'null') as Obra[] | null
  } catch {
    return null
  }
}

// Obra baixada que não está na última lista guardada: monta o item a partir
// da cópia que o download guardou.
function obraDaCopia(obraId: number, obra: ObraLeitor, capitulos: Capitulo[]): Obra {
  return {
    id: obraId,
    titulo: obra.titulo,
    titulo_normalizado: normalizar(obra.titulo),
    titulos_alternativos: [],
    status: 'lendo',
    capitulo_atual: obra.capitulo_atual,
    total_capitulos: capitulos.length,
    capa_path: obra.capa_path ?? null,
    tem_novo: false,
    ultima_leitura_em: null,
    quente_ate: null,
    fontes: [],
  }
}

// Lista do modo offline: a última lista guardada mais as obras baixadas que
// não estão nela (o filtro de "só baixadas" é feito na hora de mostrar).
async function listaOffline(): Promise<Obra[]> {
  const porId = new Map((lerBibliotecaGuardada() ?? []).map((o) => [o.id, o]))
  const copias = await obrasGuardadas<ObraLeitor, Capitulo>().catch(() => [])

  for (const { obraId, guardada } of copias) {
    if (!porId.has(obraId)) porId.set(obraId, obraDaCopia(obraId, guardada.obra, guardada.capitulos))
  }
  return [...porId.values()]
}

// Capa da obra. Se a imagem não carregar (sem internet), fica o espaço vazio
// em vez do ícone de imagem quebrada.
function Capa({ src }: { src: string | null }) {
  const [falhou, setFalhou] = useState(false)
  if (!src || falhou) return <div className="capa capa-vazia" aria-hidden="true" />
  return <img className="capa" src={src} alt="" loading="lazy" onError={() => setFalhou(true)} />
}

// Aba "Baixadas": o que exatamente desta obra está no aparelho e os botões
// para liberar espaço (funciona com ou sem internet).
function GerenciarBaixada({ obra, aoApagar }: { obra: Obra; aoApagar: () => void }) {
  const [guardados, setGuardados] = useState<CapituloGuardado[] | null>(null)
  // Qual botão está esperando o segundo toque para confirmar
  const [confirmar, setConfirmar] = useState<'lidos' | 'tudo' | null>(null)
  const [apagando, setApagando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)

  useEffect(() => {
    let cancelado = false
    capitulosDaObra(obra.id)
      .then((mapa) => {
        if (!cancelado) setGuardados([...mapa.values()])
      })
      .catch((e: Error) => {
        if (!cancelado) setErro(e.message)
      })
    return () => {
      cancelado = true
    }
  }, [obra.id])

  if (guardados === null) return erro ? <p className="baixada-detalhe erro pequeno">{erro}</p> : null

  const anime = obra.tipo === 'anime'
  const completos = guardados.filter((c) => c.completo)
  const incompletos = guardados.filter((c) => !c.completo)
  // Já lidos: até o capítulo atual da obra
  const lidos = guardados.filter((c) => obra.capitulo_atual !== null && c.numero <= obra.capitulo_atual)
  const bytes = (lista: CapituloGuardado[]) => lista.reduce((soma, c) => soma + c.bytes, 0)

  async function apagar(qual: 'lidos' | 'tudo') {
    // Primeiro toque só arma o botão; o segundo apaga
    if (confirmar !== qual) {
      setConfirmar(qual)
      return
    }
    setConfirmar(null)
    setApagando(true)
    setErro(null)
    try {
      // Download desta obra em andamento: para antes, senão ele grava de novo
      if (estadoDoDownload()?.obraId === obra.id) pararDownload()
      if (qual === 'tudo' || lidos.length === guardados!.length) await apagarObra(obra.id)
      else await apagarCapitulos(obra.id, lidos.map((c) => c.numero))
      aoApagar()
    } catch (e) {
      setErro(`Não foi possível apagar: ${e instanceof Error ? e.message : String(e)}`)
      setApagando(false)
    }
  }

  return (
    <div className="baixada-detalhe">
      <span className="suave pequeno">
        {anime ? 'Ep.' : 'Cap.'} {emFaixas(completos.map((c) => c.numero)) || 'nenhum completo'}
        {incompletos.length > 0 && ` · incompletos: ${emFaixas(incompletos.map((c) => c.numero))}`}
      </span>

      <div className="baixada-botoes">
        {lidos.length > 0 && (
          <button type="button" className="secundario" disabled={apagando} onClick={() => void apagar('lidos')}>
            {confirmar === 'lidos'
              ? 'Tocar de novo para apagar'
              : `Apagar lidos (${lidos.length}, ${formatarBytes(bytes(lidos))})`}
          </button>
        )}
        <button type="button" className="secundario perigo" disabled={apagando} onClick={() => void apagar('tudo')}>
          {apagando ? 'Apagando…' : confirmar === 'tudo' ? 'Tocar de novo para apagar' : `Apagar tudo (${formatarBytes(bytes(guardados))})`}
        </button>
      </div>

      {erro && <span className="erro pequeno">{erro}</span>}
    </div>
  )
}

type PropsItem = { obra: Obra; noAparelho: ResumoOffline | null; capaLocal: string | null; extra?: ReactNode }

function ItemObra({ obra, noAparelho, capaLocal, extra }: PropsItem) {
  const link = linkDaObra(obra)
  const fracao = fracaoLida(obra)
  const quente = estaQuente(obra)

  const anime = obra.tipo === 'anime'

  // "cap. 39 / 120 · 32%" (no anime: "ep. 39 / 181 · 22%")
  const progresso =
    obra.capitulo_atual === null
      ? obra.total_capitulos
        ? `${obra.total_capitulos} ${anime ? 'episódios' : 'capítulos'}`
        : anime
          ? 'nenhum episódio assistido'
          : 'sem capítulo lido'
      : `${anime ? 'ep.' : 'cap.'} ${obra.capitulo_atual}${obra.total_capitulos ? ` / ${obra.total_capitulos}` : ''}` +
        (fracao !== null ? ` · ${Math.round(fracao * 100)}%` : '')

  // A capa guardada no aparelho vale mais: abre sem internet e não gasta dados
  const capa = capaLocal ?? (obra.capa_path ? urlDaCapa(obra.capa_path) : null)

  const conteudo = (
    <>
      <Capa key={capa ?? ''} src={capa} />

      <div className="obra-texto">
        <span className="obra-titulo">{obra.titulo}</span>
        <span className="suave">
          {progresso}
          {quente && <span className="selo selo-hot">hot</span>}
          {obra.tem_novo && !quente && <span className="selo">novo</span>}
          <span className={`selo selo-tipo selo-${obra.tipo ?? 'manga'}`}>{NOME_DO_TIPO[obra.tipo ?? 'manga']}</span>
        </span>
        {!link && <span className="suave pequeno">link ainda não encontrado</span>}
        {noAparelho && noAparelho.bytes > 0 && (
          <span className="suave pequeno">
            ⬇ offline: {noAparelho.capitulos} cap., {formatarBytes(noAparelho.bytes)}
          </span>
        )}
      </div>
    </>
  )

  // Obra com capítulos cadastrados (ou baixados) abre no leitor do app; anime
  // abre no player
  if (obra.total_capitulos || (noAparelho?.capitulos ?? 0) > 0) {
    return (
      <li>
        <a className="obra" href={anime ? `#/anime/${obra.id}` : `#/obra/${obra.id}`}>
          {conteudo}
        </a>
        {extra}
      </li>
    )
  }

  // Sem capítulos ainda: se já tem link, abre o site de origem
  return (
    <li>
      {link ? (
        <a className="obra" href={link} target="_blank" rel="noreferrer">
          {conteudo}
        </a>
      ) : (
        <div className="obra">{conteudo}</div>
      )}
      {extra}
    </li>
  )
}

export function TelaBiblioteca() {
  const [obras, setObras] = useState<Obra[] | null>(null)
  const [aba, setAba] = useState<Aba>('lendo')
  const [busca, setBusca] = useState('')
  const [ordenacao, setOrdenacao] = useState<Ordenacao>(() => lerOrdenacao())
  const [esconderEmDia, setEsconderEmDia] = useState(() => lerEsconderEmDia())
  // O que está baixado no aparelho, por obra (null = ainda lendo do aparelho)
  const [noAparelho, setNoAparelho] = useState<Map<number, ResumoOffline> | null>(null)
  // Capas guardadas no aparelho, já como endereços que a <img> entende
  const [capas, setCapas] = useState<Map<number, string>>(() => new Map())
  // Muda a cada exclusão na aba "Baixadas": relê o que está no aparelho
  const [versaoAparelho, setVersaoAparelho] = useState(0)
  const [filtroTipo, setFiltroTipo] = useState<FiltroTipo>(() => lerFiltroTipo())
  const [adicionando, setAdicionando] = useState(false)

  // Modo offline: sem internet, só as obras baixadas aparecem
  const [modoOffline, setModoOffline] = useState(false)
  // Por que entrou no modo offline quando o aparelho diz que TEM conexão
  // ("a internet não respondeu a tempo", erro do servidor); null quando está
  // mesmo sem conexão
  const [motivoOffline, setMotivoOffline] = useState<string | null>(null)
  // Cada mudança tenta falar com o servidor de novo
  const [tentativa, setTentativa] = useState(0)
  const [conectando, setConectando] = useState(false)

  // Troca a ordenação e guarda a escolha no aparelho
  function mudarOrdenacao(nova: Ordenacao) {
    setOrdenacao(nova)
    salvarOrdenacao(nova)
  }

  // O que está baixado no aparelho e as capas guardadas dessas obras
  useEffect(() => {
    let cancelado = false
    const enderecos: string[] = []

    void (async () => {
      const resumo = await resumoPorObra().catch(() => new Map<number, ResumoOffline>())
      if (cancelado) return
      setNoAparelho(resumo)

      // Os bytes de cada capa viram um endereço temporário, liberado ao sair da tela
      const guardadas = await lerCapas([...resumo.keys()]).catch(() => new Map<number, CapaGuardada>())
      if (cancelado) return
      const mapa = new Map<number, string>()
      for (const [id, capa] of guardadas) {
        const endereco = URL.createObjectURL(new Blob([capa.dados], { type: capa.tipo }))
        enderecos.push(endereco)
        mapa.set(id, endereco)
      }
      setCapas(mapa)
    })()

    return () => {
      cancelado = true
      for (const endereco of enderecos) URL.revokeObjectURL(endereco)
    }
  }, [versaoAparelho])

  // A lista de obras: do servidor; sem internet, do aparelho (modo offline)
  useEffect(() => {
    const cliente = supabase
    if (!cliente) return
    let cancelado = false

    const entrarNoModoOffline = async (motivo: string | null) => {
      const lista = await listaOffline()
      if (cancelado) return
      setObras(lista)
      setModoOffline(true)
      setMotivoOffline(motivo)
      setConectando(false)
    }

    // O aparelho já sabe que está sem conexão: nem tenta o servidor
    if (semConexao()) {
      void entrarNoModoOffline(null)
      return () => {
        cancelado = true
      }
    }

    // Todas as obras de uma vez (são algumas centenas), já com as fontes. Sem
    // as novas tentativas automáticas do Supabase: sem internet elas só atrasam.
    comPrazo(PRAZO_MS, (sinal) =>
      cliente
        .from('obras')
        .select(
          'id,titulo,titulo_normalizado,titulos_alternativos,status,capitulo_atual,total_capitulos,capa_path,tem_novo,ultima_leitura_em,quente_ate,tipo,fontes(url_obra,prioridade,ativa)',
        )
        .order('titulo')
        .abortSignal(sinal)
        .retry(false),
    )
      .then(({ data, error }) => {
        if (cancelado) return
        if (error) throw new Error(error.message)

        const lista = data as Obra[]
        setObras(lista)
        setModoOffline(false)
        setMotivoOffline(null)
        setConectando(false)

        // Guarda a lista no aparelho, para a biblioteca abrir sem internet, e
        // a capa das obras baixadas que ainda não têm
        guardarBiblioteca(lista)
        void guardarCapasQueFaltam(lista).catch(() => {})
      })
      .catch((erro: unknown) => {
        if (cancelado) return
        void entrarNoModoOffline(semConexao() ? null : erro instanceof Error ? erro.message : String(erro))
      })

    return () => {
      cancelado = true
    }
  }, [tentativa])

  // No modo offline, a internet voltou: busca a lista de novo
  useEffect(() => {
    if (!modoOffline) return
    const voltou = () => setTentativa((t) => t + 1)

    window.addEventListener('online', voltou)
    return () => window.removeEventListener('online', voltou)
  }, [modoOffline])

  // Obras da aba aberta (no modo offline: as baixadas, de todas as abas),
  // filtradas pela busca (título e títulos alternativos) e na ordem escolhida
  const visiveis = useMemo(() => {
    const termo = normalizar(busca)

    const filtradas = (obras ?? []).filter((obra) => {
      if (filtroTipo !== 'todos' && (obra.tipo ?? 'manga') !== filtroTipo) return false
      if (modoOffline || aba === 'baixadas') {
        // Conta também obra só com capítulo incompleto: ela ocupa espaço
        if ((noAparelho?.get(obra.id)?.bytes ?? 0) === 0) return false
      } else {
        if (obra.status !== aba) return false
        if (esconderEmDia && estaEmDia(obra)) return false
      }
      if (termo === '') return true
      return obra.titulo_normalizado.includes(termo) || obra.titulos_alternativos.some((t) => normalizar(t).includes(termo))
    })

    return ordenar(filtradas, ordenacao)
  }, [obras, aba, busca, ordenacao, esconderEmDia, modoOffline, noAparelho, filtroTipo])

  // As contagens das abas seguem o filtro de tipo
  const doTipo = (obras ?? []).filter((o) => filtroTipo === 'todos' || (o.tipo ?? 'manga') === filtroTipo)
  const totalBaixadas = doTipo.filter((o) => (noAparelho?.get(o.id)?.bytes ?? 0) > 0).length
  const total = (id: Aba) => (id === 'baixadas' ? totalBaixadas : doTipo.filter((o) => o.status === id).length)
  // Espaço ocupado por tudo o que está baixado
  const bytesNoAparelho = [...(noAparelho?.values() ?? [])].reduce((soma, r) => soma + r.bytes, 0)
  // Aba "Baixadas" (ou modo offline, que só mostra as baixadas): cada obra vem
  // com o que está guardado e os botões de apagar
  const gerenciando = modoOffline || aba === 'baixadas'
  // No modo offline a lista depende do que está no aparelho
  const carregando = obras === null || (modoOffline && noAparelho === null)

  return (
    <main className="biblioteca">
      <header className="topo">
        <div className="linha-cabecalho">
          <h1 className="cabecalho-logo">
            <Logo />
          </h1>
          {/* Adicionar obra pelo link (precisa de internet: o servidor lê o site) */}
          {!modoOffline && (
            <button
              type="button"
              className={adicionando ? 'secundario botao-adicionar ligado' : 'secundario botao-adicionar'}
              aria-expanded={adicionando}
              onClick={() => setAdicionando(!adicionando)}
            >
              + Adicionar
            </button>
          )}
        </div>

        {modoOffline && (
          <div className="faixa-offline" role="status">
            <div className="faixa-offline-texto">
              <strong>Modo offline</strong>
              <span className="suave pequeno">
                Só as obras baixadas no aparelho.{motivoOffline && ` (${motivoOffline})`}
              </span>
            </div>
            <button
              type="button"
              className="secundario"
              disabled={conectando}
              onClick={() => {
                setConectando(true)
                setTentativa((t) => t + 1)
              }}
            >
              {conectando ? 'Conectando…' : 'Tentar conectar'}
            </button>
          </div>
        )}

        <div className="linha-busca">
          <input
            type="search"
            placeholder="Buscar obra…"
            aria-label="Buscar obra"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />

          {/* Esconde as obras em que já se leu tudo o que foi lançado (nas
              baixadas não se aplica: lá aparecem todas) */}
          {!gerenciando && (
            <button
              type="button"
              className={esconderEmDia ? 'secundario filtro ligado' : 'secundario filtro'}
              aria-pressed={esconderEmDia}
              onClick={() => {
                salvarEsconderEmDia(!esconderEmDia)
                setEsconderEmDia(!esconderEmDia)
              }}
            >
              {esconderEmDia ? '✓ Sem em dia' : 'Esconder em dia'}
            </button>
          )}
        </div>

        {/* Modo offline: no lugar das abas, uma só com as obras baixadas */}
        {modoOffline ? (
          <div className="abas">
            <span className="aba ativa aba-unica">
              Baixadas no aparelho {noAparelho && <span className="contagem">{totalBaixadas}</span>}
            </span>
          </div>
        ) : (
          <nav className="abas">
            {ABAS.map((a) => (
              <button key={a.id} type="button" className={a.id === aba ? 'aba ativa' : 'aba'} onClick={() => setAba(a.id)}>
                {a.nome} {obras && <span className="contagem">{total(a.id)}</span>}
              </button>
            ))}
          </nav>
        )}

        {/* Filtro por tipo: todos, manhua, manhwa, mangá ou anime */}
        <div className="filtro-tipo" role="group" aria-label="Filtrar por tipo">
          {[{ id: 'todos' as const, nome: 'Todos' }, ...TIPOS].map((t) => (
            <button
              key={t.id}
              type="button"
              className={t.id === filtroTipo ? 'chip ligado' : 'chip'}
              aria-pressed={t.id === filtroTipo}
              onClick={() => {
                setFiltroTipo(t.id)
                salvarFiltroTipo(t.id)
              }}
            >
              {t.nome}
            </button>
          ))}
        </div>

        {/* Ordenação: o critério e o sentido (de cima para baixo ou o contrário) */}
        <div className="ordenacao">
          <select
            aria-label="Ordenar por"
            value={ordenacao.criterio}
            onChange={(e) => {
              const criterio = e.target.value as Criterio
              const inicial = CRITERIOS.find((c) => c.id === criterio)?.sentidoInicial ?? 'crescente'
              mudarOrdenacao({ criterio, sentido: inicial })
            }}
          >
            {CRITERIOS.map((c) => (
              <option key={c.id} value={c.id}>
                Ordenar: {c.nome}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="secundario sentido"
            aria-label={ordenacao.sentido === 'crescente' ? 'Ordem crescente. Tocar para inverter' : 'Ordem decrescente. Tocar para inverter'}
            onClick={() =>
              mudarOrdenacao({ ...ordenacao, sentido: ordenacao.sentido === 'crescente' ? 'decrescente' : 'crescente' })
            }
          >
            {ordenacao.sentido === 'crescente' ? '↑ menor primeiro' : '↓ maior primeiro'}
          </button>
        </div>
      </header>

      {adicionando && !modoOffline && (
        <PainelAdicionar aoFechar={() => setAdicionando(false)} aoAdicionar={() => setTentativa((t) => t + 1)} />
      )}

      {carregando && <p className="suave aviso">Carregando…</p>}

      {/* Quanto tudo o que está baixado ocupa no aparelho */}
      {gerenciando && !carregando && totalBaixadas > 0 && (
        <p className="suave pequeno baixadas-total">
          No aparelho: {totalBaixadas} {totalBaixadas === 1 ? 'obra' : 'obras'}, {formatarBytes(bytesNoAparelho)}
        </p>
      )}

      {!carregando && visiveis.length === 0 && (
        <p className="suave aviso">
          {gerenciando && totalBaixadas === 0
            ? 'Nenhuma obra baixada no aparelho. Para ler sem internet, abra a obra com internet e use o menu ☰ › Baixar para ler offline.'
            : 'Nenhuma obra aqui.'}
        </p>
      )}

      <ul className="lista">
        {visiveis.map((obra) => (
          <ItemObra
            key={obra.id}
            obra={obra}
            noAparelho={noAparelho?.get(obra.id) ?? null}
            capaLocal={capas.get(obra.id) ?? null}
            extra={
              gerenciando && (
                // A key relê o que está guardado depois de cada exclusão
                <GerenciarBaixada key={versaoAparelho} obra={obra} aoApagar={() => setVersaoAparelho((v) => v + 1)} />
              )
            }
          />
        ))}
      </ul>
    </main>
  )
}
