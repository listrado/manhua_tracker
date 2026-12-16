import { useEffect, useState } from 'react'

// Aviso de versão nova. O app é de uma página só: aba aberta continua rodando
// o código de quando foi carregada, mesmo depois de publicada uma versão nova
// (foi assim que os atalhos do player "não funcionaram" numa aba antiga).
// Ao voltar para a aba e a cada 10 minutos, compara o JavaScript que a página
// publicada usa com o desta aba; se mudou, oferece atualizar. Não recarrega
// sozinho, para não cortar um vídeo ou uma leitura no meio.

const INTERVALO_MS = 10 * 60 * 1000

// Nome do JavaScript principal ("assets/index-XXXX.js") numa página
function scriptPrincipal(html: string): string | null {
  return html.match(/assets\/index-[\w-]+\.js/)?.[0] ?? null
}

export function AvisoAtualizacao() {
  const [temNova, setTemNova] = useState(false)

  useEffect(() => {
    // Só na versão publicada (no ambiente de desenvolvimento não há esse arquivo)
    if (!import.meta.env.PROD) return
    const atual = scriptPrincipal(document.documentElement.innerHTML)
    if (!atual) return

    const conferir = () => {
      if (document.visibilityState !== 'visible') return
      // "?versao": o Service Worker deixa passar direto (sem a página guardada)
      fetch(`${import.meta.env.BASE_URL}?versao`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.text() : null))
        .then((html) => {
          const publicada = html ? scriptPrincipal(html) : null
          if (publicada && publicada !== atual) setTemNova(true)
        })
        .catch(() => {
          // Sem internet: confere na próxima vez
        })
    }

    const intervalo = setInterval(conferir, INTERVALO_MS)
    document.addEventListener('visibilitychange', conferir)
    return () => {
      clearInterval(intervalo)
      document.removeEventListener('visibilitychange', conferir)
    }
  }, [])

  if (!temNova) return null

  return (
    <div className="aviso-atualizacao" role="status">
      <span>Nova versão disponível</span>
      <button type="button" onClick={() => window.location.reload()}>
        Atualizar
      </button>
    </div>
  )
}
