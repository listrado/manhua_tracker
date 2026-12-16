# Anime no app pelo AnimeFire (adiado)

Pedido do dono em 2026-12-16: colocar o **AnimeFire** no app e cadastrar **Black Clover**,
para assistir pelo próprio app. Ficou para depois por falta de tempo; nada foi implementado.

Hoje o app só lê mangá (páginas em imagem). Anime pede um adaptador novo, episódios no
banco e um player de vídeo.

## O que já se sabe do site (visto em 2026-12-16)

- Endereço: `https://animefire.one`.
- É um app Angular: o HTML chega quase vazio e o conteúdo é montado no navegador.
  A página inicial respondeu 200, sem o desafio do Cloudflare.
- Os dados vêm de uma API em `https://api.animefire.one` (o endereço está no
  `main-*.js` do site). As rotas ainda não foram mapeadas.
- O site é cheio de anúncios popunder. No navegador o dono usa o userscript
  [animefire-anti-popunder.user.js](animefire-anti-popunder.user.js) (Tampermonkey), que:
  - bloqueia `window.open` para fora do site (também o truque do iframe vazio);
  - só deixa carregar `<script>` de uma lista de domínios permitidos, porque os
    domínios de anúncio são aleatórios e trocam o tempo todo;
  - bloqueia cliques simulados e links gigantes que cobrem a tela;
  - desliga o clique de camadas invisíveis sobre a tela.

## Passos

1. Mapear a API: busca por nome, lista de episódios de um anime e o link do vídeo de
   cada episódio. Conferir o formato do vídeo (mp4 direto, m3u8 ou player embutido) e se
   ele exige Referer.
2. Banco: guardar o tipo da obra (mangá ou anime). Os episódios podem usar `capitulos`
   (número) e `capitulos_fonte` (link). Cadastrar o site em `manhua.sites` com o
   adaptador novo.
3. Adaptador `animefire` em `supabase/functions/_shared/adaptadores/`, registrado em
   `indice.ts`.
4. App: tocar o vídeo num player próprio (`<video>`) em vez de abrir o site, o que
   também evita os anúncios. Episódio assistido conta como capítulo lido.
5. Cadastrar Black Clover.
