// Testes do adaptador do AnimeFire (anime), com respostas da API montadas no
// formato que ela devolve (visto em 2026-12-16).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { numerarEpisodios } from '../../supabase/functions/_shared/adaptadores/animefire.ts'
import { criarAdaptador } from '../../supabase/functions/_shared/adaptadores/indice.ts'
import type { Http } from '../../supabase/functions/_shared/adaptadores/tipos.ts'

const ep = (season: number, number: number) => ({ id: `e${season}-${number}`, title: null, season, number })

test('numera os episódios de forma absoluta: a 2ª temporada continua de onde a 1ª parou', () => {
  // Black Clover: 170 na 1ª, a 2ª recomeça do 1 com first_episode_number 171
  const temporadas = [
    { number: 1, first_episode_number: 1 },
    { number: 2, first_episode_number: 171 },
  ]
  const episodios = [ep(1, 1), ep(1, 170), ep(2, 1), ep(2, 11)]
  assert.deepEqual(numerarEpisodios(temporadas, episodios), [1, 170, 171, 181])
})

test('temporada sem first_episode_number começa depois da anterior', () => {
  const temporadas = [
    { number: 1, first_episode_number: null },
    { number: 2, first_episode_number: null },
  ]
  assert.deepEqual(numerarEpisodios(temporadas, [ep(1, 1), ep(1, 12), ep(2, 1)]), [1, 12, 13])
})

test('lista os episódios e os vídeos pela API', async () => {
  const respostas: Record<string, unknown> = {
    'https://api.animefire.one/anime/abc': {
      data: {
        hero: { id: 'abc', titles: { BR: 'Black Clover' }, poster_src: null },
        seasons: [{ number: 1, first_episode_number: 1 }],
        episodes: [
          { id: 'x2', title: 'A Promessa', season: 1, number: 2 },
          { id: 'x1', title: 'Asta E Yuno', season: 1, number: 1 },
        ],
      },
    },
    'https://api.animefire.one/episode/x1': {
      data: {
        streams: [
          { audio: 'dublado', is_offline: false, url: 'https://video/h.jpg', qualities: ['480p'] },
          { audio: 'legendado', is_offline: true, url: null, qualities: ['480p'] },
        ],
      },
    },
  }
  const http: Http = async (url) => {
    if (!(url in respostas)) throw new Error(`pedido inesperado: ${url}`)
    return JSON.stringify(respostas[url])
  }
  const adaptador = criarAdaptador({ slug: 'animefire', adaptador: 'animefire', dominios: ['animefire.one'] }, http)

  const capitulos = await adaptador.listarCapitulos('https://animefire.one/anime/abc')
  assert.deepEqual(capitulos, [
    { numero: 1, titulo: 'Episódio 1 - Asta E Yuno', url: 'https://animefire.one/anime/abc?episode=x1' },
    { numero: 2, titulo: 'Episódio 2 - A Promessa', url: 'https://animefire.one/anime/abc?episode=x2' },
  ])

  // O áudio fora do ar (url null) fica de fora
  assert.deepEqual(await adaptador.listarVideos!(capitulos[0].url), [
    { audio: 'dublado', url: 'https://video/h.jpg', qualidades: ['480p'] },
  ])
})
