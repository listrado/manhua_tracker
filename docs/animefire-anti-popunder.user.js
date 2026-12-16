// ==UserScript==
// @name         AnimeFire - Anti Popunder
// @namespace    lucas.animefire.antipop
// @version      1.0.0
// @description  Bloqueia popunder, clique sequestrado e scripts de anuncio no AnimeFire inteiro
// @match        https://animefire.one/*
// @match        https://*.animefire.one/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    // true = mostra no console (F12) tudo que foi bloqueado, com o prefixo [AntiPop]
    DEBUG: true,

    // Dominios que PODEM carregar <script> na pagina. Todo o resto e bloqueado.
    // (lista de permitidos, porque os dominios de anuncio sao aleatorios e trocam toda hora)
    SCRIPTS_PERMITIDOS: [
      'animefire.one',
      'cloudflareinsights.com',
      'challenges.cloudflare.com',
      'google.com',
      'gstatic.com',
      'googleapis.com',
    ],

    // Dominios que PODEM ser abertos em nova aba/janela por codigo (ex.: login)
    JANELAS_PERMITIDAS: [
      'animefire.one',
      'accounts.google.com',
      'discord.com',
    ],

    // Desliga o clique de qualquer camada invisivel que cubra a tela inteira
    ANTI_OVERLAY: true,
  };

  const log = (...a) => { if (CONFIG.DEBUG) console.log('%c[AntiPop]', 'color:#21d3ff;font-weight:bold', ...a); };
  const hostDe = (url) => { try { return new URL(String(url), location.href).hostname; } catch (e) { return ''; } };
  const naLista = (host, lista) => lista.some((h) => host === h || host.endsWith('.' + h));
  // host vazio = data:/blob:/javascript: (nao sai do site), tratado como interno
  const scriptPermitido = (url) => { const h = hostDe(url); return !h || naLista(h, CONFIG.SCRIPTS_PERMITIDOS); };
  const destinoPermitido = (url) => { const h = hostDe(url); return !h || naLista(h, CONFIG.JANELAS_PERMITIDAS); };

  /* ---------- 1) window.open ---------- */
  const abrirOriginal = window.open;
  const abrirProtegido = function (url, ...resto) {
    if (url && destinoPermitido(url)) return abrirOriginal.call(window, url, ...resto);
    log('window.open bloqueado ->', url || '(janela em branco)');
    return null;
  };
  try {
    Object.defineProperty(window, 'open', { value: abrirProtegido, writable: false, configurable: false });
  } catch (e) {
    window.open = abrirProtegido;
  }

  // Truque comum: criar um iframe vazio e usar o window.open "limpo" dele
  const descCW = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
  if (descCW && descCW.get) {
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      enumerable: true,
      get() {
        const w = descCW.get.call(this);
        try { if (w && w.open !== abrirProtegido) w.open = abrirProtegido; } catch (e) { /* iframe de outro dominio */ }
        return w;
      },
    });
  }

  /* ---------- 2) scripts de terceiros ---------- */
  const descSrc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
  Object.defineProperty(HTMLScriptElement.prototype, 'src', {
    configurable: true,
    enumerable: true,
    get() { return descSrc.get.call(this); },
    set(valor) {
      if (!scriptPermitido(valor)) {
        log('script bloqueado ->', String(valor));
        this.type = 'javascript/blocked';
        return;
      }
      descSrc.set.call(this, valor);
    },
  });

  const setAttrOriginal = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (nome, valor) {
    if (this instanceof HTMLScriptElement && String(nome).toLowerCase() === 'src' && !scriptPermitido(valor)) {
      log('script bloqueado ->', String(valor));
      this.type = 'javascript/blocked';
      return;
    }
    return setAttrOriginal.call(this, nome, valor);
  };

  // Scripts que ja vem escritos no HTML (ou via document.write)
  const checarScript = (s) => {
    const src = s.getAttribute('src');
    if (src && !scriptPermitido(src)) {
      s.type = 'javascript/blocked';
      s.remove();
      log('script bloqueado (HTML) ->', src);
    }
  };
  new MutationObserver((mutacoes) => {
    for (const m of mutacoes) {
      for (const no of m.addedNodes) {
        if (no.nodeType !== 1) continue;
        if (no.tagName === 'SCRIPT') checarScript(no);
        else if (no.querySelectorAll) no.querySelectorAll('script[src]').forEach(checarScript);
      }
    }
  }).observe(document, { childList: true, subtree: true });

  /* ---------- 3) cliques falsos e links gigantes ---------- */
  const cliqueOriginal = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.href && !destinoPermitido(this.href)) {
      log('a.click() via codigo bloqueado ->', this.href);
      return;
    }
    return cliqueOriginal.call(this);
  };

  const dispatchOriginal = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function (ev) {
    if (this instanceof HTMLAnchorElement && ev && ev.type === 'click' && this.href && !destinoPermitido(this.href)) {
      log('clique sintetico bloqueado ->', this.href);
      return false;
    }
    return dispatchOriginal.call(this, ev);
  };

  const guardaClique = (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || destinoPermitido(a.href)) return;
    const r = a.getBoundingClientRect();
    const gigante = r.width >= innerWidth * 0.7 && r.height >= innerHeight * 0.7;
    if (!e.isTrusted || gigante) {
      e.preventDefault();
      e.stopImmediatePropagation();
      log(gigante ? 'link gigante sobre a tela removido ->' : 'clique falso bloqueado ->', a.href);
      if (gigante) a.remove();
    }
  };
  window.addEventListener('click', guardaClique, true);
  window.addEventListener('auxclick', guardaClique, true);

  /* ---------- 4) camadas invisiveis cobrindo a tela ---------- */
  if (CONFIG.ANTI_OVERLAY) {
    const ignorar = new Set(['APP-ROOT', 'SCRIPT', 'STYLE', 'LINK', 'HEAD', 'BODY']);
    const varrer = () => {
      if (!document.body) return;
      const candidatos = [...document.body.children, ...document.documentElement.children];
      for (const el of candidatos) {
        if (ignorar.has(el.tagName) || el.classList.contains('cdk-overlay-container')) continue;
        const cs = getComputedStyle(el);
        if (cs.pointerEvents === 'none' || (cs.position !== 'fixed' && cs.position !== 'absolute')) continue;
        const r = el.getBoundingClientRect();
        if (r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9) {
          el.style.setProperty('pointer-events', 'none', 'important');
          log('camada sobre a tela neutralizada ->', el);
        }
      }
    };
    setInterval(varrer, 1500);
  }

  log('ativo em', location.href);
})();
