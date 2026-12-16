-- Anime (pedido do dono em 2026-12-16): assistir pelo próprio app, começando
-- por Black Clover no AnimeFire.
--
-- O anime usa as mesmas tabelas do mangá: o episódio é um "capítulo"
-- (capitulos.numero) e o link dele no site fica em capitulos_fonte.url.
-- Episódio assistido conta como capítulo lido (marcar_lido, capitulo_atual,
-- selo "novo" e verificação automática valem do mesmo jeito).
--
-- obras.tipo diz qual das duas telas o app abre: o leitor ou o player.
alter table manhua.obras add column if not exists tipo text not null default 'manga';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'obras_tipo_valido' and conrelid = 'manhua.obras'::regclass) then
    alter table manhua.obras add constraint obras_tipo_valido check (tipo in ('manga', 'anime'));
  end if;
end;
$$;

-- AnimeFire: os dados vêm da API em api.animefire.one (o adaptador monta o
-- endereço a partir do domínio). O vídeo carrega direto no player, sem proxy.
insert into manhua.sites (slug, nome, dominios, adaptador, referer, intervalo_ms, precisa_proxy)
values ('animefire', 'AnimeFire', array['animefire.one'], 'animefire', 'https://animefire.one/', 1500, false)
on conflict (slug) do nothing;
