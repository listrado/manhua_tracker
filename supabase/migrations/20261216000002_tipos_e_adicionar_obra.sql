-- =============================================================================
-- 1. Tipo da obra com mangá, manhua e manhwa (pedido do dono em 2026-12-16):
--    a biblioteca mostra a etiqueta e filtra por tipo. O anime continua igual.
--    As obras que já existiam foram classificadas pelo que os sites dizem
--    (campo "Type" ou gênero); obra sem essa informação ficou como manhua.
--
-- 2. Adicionar obra pelo link, direto do app. Quem lê o site é a Edge Function
--    adicionar-obra; ela grava por esta função, que confere a senha de acesso
--    (a mesma do marcar_lido). Não usa chave de administrador.
-- =============================================================================

alter table manhua.obras drop constraint if exists obras_tipo_valido;
alter table manhua.obras add constraint obras_tipo_valido check (tipo in ('manga', 'manhua', 'manhwa', 'anime'));

-- Grava uma obra nova (ou acrescenta a fonte a uma que já tem esse link).
--   p_capitulos: [{"n": 1, "t": "Chapter 1", "u": "https://..."}, ...]
--   p_capa_url: endereço da capa no site de origem (as obras importadas antes
--               têm a capa no Storage; as adicionadas pelo app, o endereço)
-- Devolve o id da obra.
create or replace function manhua.adicionar_obra(
  p_senha            text,
  p_site_slug        text,
  p_url_obra         text,
  p_titulo           text,
  p_titulos_alt      text[],
  p_tipo             text,
  p_status           text,
  p_capa_url         text,
  p_capitulos        jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_site_id  bigint;
  v_obra_id  bigint;
  v_fonte_id bigint;
  v_ultimo   numeric;
begin
  if not manhua.senha_confere(p_senha) then
    raise exception 'Senha incorreta.' using errcode = '28P01';
  end if;

  select id into v_site_id from manhua.sites where slug = p_site_slug;
  if v_site_id is null then
    raise exception 'Site % não está cadastrado.', p_site_slug;
  end if;

  -- Esse link já está na biblioteca: só atualiza os capítulos
  select obra_id, id into v_obra_id, v_fonte_id from manhua.fontes where url_obra = p_url_obra limit 1;

  if v_obra_id is null then
    insert into manhua.obras (titulo, titulos_alternativos, tipo, status, capa_path)
    values (p_titulo, coalesce(p_titulos_alt, '{}'), p_tipo, coalesce(p_status, 'lendo'), p_capa_url)
    returning id into v_obra_id;

    insert into manhua.fontes (obra_id, site_id, url_obra, prioridade, verificado_em)
    values (v_obra_id, v_site_id, p_url_obra, 1, now())
    returning id into v_fonte_id;
  end if;

  insert into manhua.capitulos (obra_id, numero, titulo)
  select v_obra_id, (c->>'n')::numeric, c->>'t'
    from jsonb_array_elements(coalesce(p_capitulos, '[]'::jsonb)) c
  on conflict (obra_id, numero) do nothing;

  insert into manhua.capitulos_fonte (capitulo_id, fonte_id, url)
  select cap.id, v_fonte_id, c->>'u'
    from jsonb_array_elements(coalesce(p_capitulos, '[]'::jsonb)) c
    join manhua.capitulos cap on cap.obra_id = v_obra_id and cap.numero = (c->>'n')::numeric
  on conflict (capitulo_id, fonte_id) do update set url = excluded.url;

  -- Obra recém-adicionada: o total não é lançamento (sem selo "novo")
  select max((c->>'n')::numeric) into v_ultimo from jsonb_array_elements(coalesce(p_capitulos, '[]'::jsonb)) c;
  update manhua.obras set total_capitulos = greatest(coalesce(total_capitulos, 0), coalesce(v_ultimo, 0)) where id = v_obra_id;
  update manhua.fontes set ultimo_capitulo = v_ultimo, verificado_em = now(), erro_ultimo = null where id = v_fonte_id;

  return v_obra_id;
end;
$$;

-- Troca o tipo de uma obra (a classificação automática pode errar).
create or replace function manhua.definir_tipo(p_senha text, p_obra_id bigint, p_tipo text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not manhua.senha_confere(p_senha) then
    raise exception 'Senha incorreta.' using errcode = '28P01';
  end if;
  update manhua.obras set tipo = p_tipo where id = p_obra_id;
end;
$$;

-- A Edge Function e o app chamam com a chave pública (papel anon); quem
-- protege é a senha.
revoke execute on function manhua.adicionar_obra(text, text, text, text, text[], text, text, text, jsonb) from public;
revoke execute on function manhua.definir_tipo(text, bigint, text) from public;
grant execute on function manhua.adicionar_obra(text, text, text, text, text[], text, text, text, jsonb) to anon, authenticated;
grant execute on function manhua.definir_tipo(text, bigint, text) to anon, authenticated;
