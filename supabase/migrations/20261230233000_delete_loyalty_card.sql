begin;

create function public.delete_loyalty_card(p_card_id uuid, p_staff_user_id uuid)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_card public.loyalty_cards;
begin
  if p_card_id is null or p_staff_user_id is null
    or not exists (select 1 from public.staff_users where user_id = p_staff_user_id) then
    raise exception 'Dati non validi' using errcode = '22023';
  end if;
  select * into v_card from public.loyalty_cards where id = p_card_id for update;
  if not found then raise exception 'Carta non trovata' using errcode = 'P0002'; end if;
  if v_card.wallet_sync_token is not null then
    raise exception 'Sincronizzazione in corso' using errcode = '40001';
  end if;
  delete from public.loyalty_cards where id = p_card_id;
  return pg_catalog.jsonb_build_object('wallet_object_id', v_card.wallet_object_id);
end;
$$;

revoke all on function public.delete_loyalty_card(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.delete_loyalty_card(uuid,uuid) to service_role;

commit;
