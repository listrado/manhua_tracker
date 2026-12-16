-- Onde o anime parou (episódio e segundo), guardado no banco para continuar de
-- qualquer aparelho (pedido do dono em 2026-12-16). Antes ficava só no
-- aparelho em que se assistiu.
--
-- progresso_em é o momento em que o aparelho gravou: vence o mais recente,
-- então um aparelho com dado velho não apaga o ponto de outro.
alter table manhua.obras add column if not exists progresso_episodio numeric;
alter table manhua.obras add column if not exists progresso_segundos real;
alter table manhua.obras add column if not exists progresso_em timestamptz;

create or replace function manhua.salvar_progresso_anime(p_senha text, p_obra_id bigint, p_episodio numeric, p_segundos real, p_em timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not manhua.senha_confere(p_senha) then
    raise exception 'Senha incorreta.' using errcode = '28P01';
  end if;

  update manhua.obras
     set progresso_episodio = p_episodio,
         progresso_segundos = greatest(p_segundos, 0),
         progresso_em = p_em,
         ultima_leitura_em = greatest(coalesce(ultima_leitura_em, p_em), p_em)
   where id = p_obra_id
     and (progresso_em is null or progresso_em < p_em);
end;
$$;

revoke execute on function manhua.salvar_progresso_anime(text, bigint, numeric, real, timestamptz) from public;
grant execute on function manhua.salvar_progresso_anime(text, bigint, numeric, real, timestamptz) to anon, authenticated;
