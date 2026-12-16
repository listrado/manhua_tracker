import { useEffect, useState } from 'react'
import { adicionarObra, listarSites, TIPOS, type SiteCadastrado, type TipoObra } from '../lib/dados'

// Adicionar obra pelo link: mostra os sites cadastrados (tocar abre o site,
// para pesquisar a obra lá e copiar o link), recebe o link colado e manda o
// servidor ler a obra e guardar na biblioteca.

const semWww = (host: string) => host.toLowerCase().replace(/^www\./, '')

// Site cadastrado dono do link colado (null = link inválido ou de outro site)
function siteDoLink(link: string, sites: SiteCadastrado[]): SiteCadastrado | null {
  try {
    const host = semWww(new URL(link.trim()).hostname)
    return sites.find((s) => s.dominios.some((d) => semWww(d) === host)) ?? null
  } catch {
    return null
  }
}

type Props = { aoFechar: () => void; aoAdicionar: () => void }

export function PainelAdicionar({ aoFechar, aoAdicionar }: Props) {
  const [sites, setSites] = useState<SiteCadastrado[] | null>(null)
  const [erroSites, setErroSites] = useState<string | null>(null)
  const [link, setLink] = useState('')
  const [tipo, setTipo] = useState<TipoObra>('manhua')
  const [status, setStatus] = useState<'lendo' | 'nao_iniciada'>('lendo')
  const [enviando, setEnviando] = useState(false)
  const [resultado, setResultado] = useState<{ ok: true; texto: string; href: string } | { ok: false; texto: string } | null>(null)

  useEffect(() => {
    listarSites()
      .then(setSites)
      .catch((e: Error) => setErroSites(e.message))
  }, [])

  const site = sites ? siteDoLink(link, sites) : null
  // Site de anime: o tipo é sempre anime
  const ehAnime = site?.adaptador === 'animefire'
  const linkPreenchido = link.trim() !== ''

  async function enviar() {
    setEnviando(true)
    setResultado(null)
    try {
      const r = await adicionarObra(link.trim(), ehAnime ? 'anime' : tipo, status)
      const unidade = r.tipo === 'anime' ? 'episódios' : 'capítulos'
      setResultado({
        ok: true,
        texto: `${r.titulo} adicionado, com ${r.capitulos} ${unidade}.`,
        href: r.tipo === 'anime' ? `#/anime/${r.obra_id}` : `#/obra/${r.obra_id}`,
      })
      setLink('')
      aoAdicionar()
    } catch (e) {
      setResultado({ ok: false, texto: e instanceof Error ? e.message : String(e) })
    } finally {
      setEnviando(false)
    }
  }

  return (
    <section className="painel-adicionar">
      <div className="painel-cabecalho">
        <strong>Adicionar obra</strong>
        <button type="button" className="secundario painel-fechar" onClick={aoFechar} aria-label="Fechar">
          ✕
        </button>
      </div>

      <p className="suave pequeno">Abra um site, pesquise a obra, copie o link da página dela e cole aqui embaixo.</p>

      {erroSites && <p className="erro pequeno">Não foi possível listar os sites: {erroSites}</p>}
      {!sites && !erroSites && <p className="suave pequeno">Carregando sites…</p>}

      {sites && (
        <ul className="lista-sites">
          {sites.map((s) => (
            <li key={s.slug}>
              <a href={`https://${s.dominios[0]}`} target="_blank" rel="noreferrer" className={s.slug === site?.slug ? 'atual' : undefined}>
                {s.nome}
                {s.adaptador === 'animefire' && <span className="selo selo-anime">anime</span>}
                <span className="suave pequeno">{s.dominios[0]}</span>
              </a>
            </li>
          ))}
        </ul>
      )}

      <input
        type="url"
        inputMode="url"
        placeholder="https://… link da obra"
        aria-label="Link da obra"
        value={link}
        onChange={(e) => setLink(e.target.value)}
      />

      {linkPreenchido && sites && !site && <p className="erro pequeno">Esse link não é de nenhum dos sites da lista.</p>}

      <div className="painel-linha">
        {ehAnime ? (
          <span className="suave pequeno">Tipo: anime</span>
        ) : (
          <select aria-label="Tipo" value={tipo} onChange={(e) => setTipo(e.target.value as TipoObra)}>
            {TIPOS.filter((t) => t.id !== 'anime').map((t) => (
              <option key={t.id} value={t.id}>
                {t.nome}
              </option>
            ))}
          </select>
        )}
        <select aria-label="Aba" value={status} onChange={(e) => setStatus(e.target.value as 'lendo' | 'nao_iniciada')}>
          <option value="lendo">Em "Lendo"</option>
          <option value="nao_iniciada">Em "Ler depois"</option>
        </select>
      </div>

      <button type="button" disabled={!site || enviando} onClick={() => void enviar()}>
        {enviando ? 'Lendo a obra no site…' : 'Adicionar'}
      </button>

      {resultado?.ok && (
        <p className="pequeno">
          ✓ {resultado.texto} <a href={resultado.href}>Abrir</a>
        </p>
      )}
      {resultado && !resultado.ok && <p className="erro pequeno">{resultado.texto}</p>}
    </section>
  )
}
