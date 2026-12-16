# Anime no app pelo AnimeFire

Pedido do dono em 2026-12-16: colocar o **AnimeFire** no app e cadastrar **Black Clover**,
para assistir pelo próprio app em vez de abrir o site (que é cheio de anúncios).

## Como funciona

- **Banco:** o anime usa as mesmas tabelas do mangá. `obras.tipo` diz se é `manga` ou
  `anime`; o episódio é um "capítulo" (`capitulos.numero`) e o link dele no site fica em
  `capitulos_fonte.url`. Episódio assistido conta como capítulo lido (`marcar_lido`), então
  `capitulo_atual`, selo "novo", destaque "hot" e a verificação automática valem igual.
  Migração: `supabase/migrations/20261216000001_anime.sql`.
- **Adaptador** `animefire` (`supabase/functions/_shared/adaptadores/animefire.ts`): lê a
  API JSON do site. Tem o método `listarVideos` no lugar de `listarPaginas`.
- **Servidor:** a mesma função `paginas-capitulo` atende. Quando o adaptador do site tem
  `listarVideos`, ela devolve `videos` (um por áudio) em vez de `paginas`. É preciso ir pelo
  servidor porque a API do AnimeFire só libera CORS para o próprio site.
- **App:** obra de anime abre em `#/anime/<id>` (`app/src/telas/TelaAnime.tsx`), um player
  com `<video>`. Lembra o episódio e o segundo em que parou (no aparelho), o áudio preferido
  (dublado ou legendado), marca o episódio como assistido ao passar de 90% e, no fim, abre
  o próximo sozinho.

## A API do site (mapeada em 2026-12-16)

O site (`https://animefire.one`) é um app Angular; os dados vêm de `https://api.animefire.one`.
Não exige Origin, Referer nem login para ler.

| Rota | O que devolve |
| --- | --- |
| `GET /animes?q=<termo>` | busca: `data[]` com `id`, `titles` (`BR`, `JP`, `US`) e `poster_src` |
| `GET /anime/<id>` | `data.hero` (títulos, capa), `data.seasons[]` e `data.episodes[]` |
| `GET /episode/<id>` | `data.streams[]`: `audio`, `is_offline`, `url`, `qualities` |

- Os episódios vêm numerados **por temporada** (a 2ª de Black Clover recomeça do 1), mas
  cada temporada informa `first_episode_number`. O número guardado é o absoluto (1 a 181).
- O link do episódio guardado no banco é `https://animefire.one/anime/<anime>?episode=<id>`.
- O vídeo é **HLS**: o endereço termina em `.jpg`, mas é uma playlist `.m3u8` (os segmentos
  também se disfarçam de `.jpg`). Não exige Referer. Os segmentos não mandam CORS para outros
  sites, então só toca em navegador com HLS próprio — o **Safari do iPhone** toca; o Chrome
  do computador pode não tocar (o player mostra o aviso e o link "Abrir no site").
- O link do vídeo expira: é pedido na hora de assistir e o navegador guarda a resposta só
  por 10 minutos. Nunca vai para o banco.
- Áudio fora do ar vem com `url: null` (episódios novos costumam ter só legendado).

## Anúncios no site

No navegador o dono usa o userscript
[animefire-anti-popunder.user.js](animefire-anti-popunder.user.js) (Tampermonkey), que:

- bloqueia `window.open` para fora do site (também o truque do iframe vazio);
- só deixa carregar `<script>` de uma lista de domínios permitidos, porque os
  domínios de anúncio são aleatórios e trocam o tempo todo;
- bloqueia cliques simulados e links gigantes que cobrem a tela;
- desliga o clique de camadas invisíveis sobre a tela.

No app isso não é preciso: o vídeo toca direto, sem passar pela página do site.

## Cadastrar um anime

1. Achar o id do anime: `https://api.animefire.one/animes?q=<nome>`.
2. Inserir a obra com `tipo = 'anime'` e a fonte no site `animefire` (modelo em
   `dados/cadastrar-black-clover.sql`, fora do git).
3. `node scripts/sincronizar-obras.ts animefire novas` gera os episódios e a capa;
   aplicar os `.sql` gerados e subir a capa para o Storage, como nos outros sites.
