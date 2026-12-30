-- Eseguire come postgres solo su un database locale con tutte le migrazioni.
-- Con psql usare -v ON_ERROR_STOP=1. I dati sono annullati dal ROLLBACK.
begin;

do $$
declare
  v_staff uuid := gen_random_uuid();
  v_phone text := '8' || (floor(random() * 9000000000) + 1000000000)::bigint::text;
  v_customer uuid;
  v_no_card uuid;
  v_card uuid;
  v_new_card uuid;
  v_object text;
  v_new_object text;
  v_result jsonb;
  v_sync jsonb;
  v_rejected boolean;
  v_i integer;
  v_attempt integer;
  v_count integer;
  v_table uuid;
  v_reservation uuid;
  v_date date;
begin
  insert into auth.users(id) values (v_staff);
  insert into public.staff_users(user_id) values (v_staff);
  insert into public.customers(phone_key, name, phone, created_at)
    values (v_phone, 'Cliente Esistente', v_phone, now() - interval '30 months') returning id into v_customer;
  insert into public.customers(phone_key, name, phone, created_at)
    values ('7' || v_phone, 'Cliente Scaduto', '7' || v_phone, now() - interval '30 months') returning id into v_no_card;

  if has_table_privilege('anon', 'public.loyalty_cards', 'SELECT')
    or has_table_privilege('authenticated', 'public.loyalty_cards', 'INSERT')
    or has_function_privilege('authenticated', 'public.create_loyalty_card(text,text,text,text,boolean)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.create_loyalty_card(text,text,text,text,boolean)', 'EXECUTE') then
    raise exception 'Permessi carta non corretti';
  end if;
  v_result := public.create_loyalty_card(v_phone, 'Nome Diverso', 'fake@example.test', '123456789', true);
  v_card := (v_result->>'id')::uuid;
  v_object := v_result->>'wallet_object_id';
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  execute 'set local role authenticated';
  select count(*) into v_count from public.loyalty_cards where id = v_card;
  if v_count <> 0 then raise exception 'Carta visibile a utente non staff'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_staff)::text, true);
  execute 'set local role authenticated';
  select count(*) into v_count from public.loyalty_cards where id = v_card;
  if v_count <> 1 then raise exception 'Carta non visibile allo staff'; end if;
  execute 'reset role';
  if (select name from public.customers where id = v_customer) <> 'Cliente Esistente'
    or (select email from public.customers where id = v_customer) is not null then
    raise exception 'Iscrizione ha modificato un cliente esistente';
  end if;
  v_rejected := false;
  begin
    perform public.create_loyalty_card(v_phone, 'Nome Diverso', null, '123456789', true);
  exception when sqlstate 'P0001' then v_rejected := true;
  end;
  if not v_rejected then raise exception 'Carta duplicata accettata'; end if;

  perform public.add_loyalty_stamp(v_card, v_staff, 12, 6);
  v_rejected := false;
  begin
    perform public.add_loyalty_stamp(v_card, v_staff, 12, 6);
  exception when sqlstate 'P0001' then v_rejected := true;
  end;
  if not v_rejected then raise exception 'Cooldown non applicato'; end if;
  for v_i in 2..6 loop
    update public.loyalty_events set created_at = now() - interval '13 hours'
      where card_id = v_card and kind = 'timbro';
    perform public.add_loyalty_stamp(v_card, v_staff, 12, 6);
  end loop;
  v_rejected := false;
  begin
    perform public.add_loyalty_stamp(v_card, v_staff, 0, 6);
  exception when sqlstate 'P0001' then v_rejected := true;
  end;
  if not v_rejected then raise exception 'Superato il massimo dei timbri'; end if;
  perform public.redeem_loyalty_reward(v_card, v_staff, 6);
  if not exists (select 1 from public.loyalty_cards where id = v_card and stamps = 0 and rewards_redeemed = 1) then
    raise exception 'Riscatto non corretto';
  end if;
  v_sync := public.begin_loyalty_sync(v_card);
  perform public.add_loyalty_stamp(v_card, v_staff, 0, 6);
  if public.finish_loyalty_sync(v_card, (v_sync->>'token')::uuid, (v_sync->>'version')::integer, true) then
    raise exception 'Sincronizzazione obsoleta segnata come completa';
  end if;
  v_result := public.replace_loyalty_card(v_card, v_staff, '123456789');
  v_new_card := (v_result->>'id')::uuid;
  v_new_object := v_result->>'wallet_object_id';
  if v_new_card = v_card or not exists (select 1 from public.loyalty_cards
      where id = v_new_card and stamps = 1 and rewards_redeemed = 1)
    or not exists (select 1 from public.loyalty_events where card_id = v_new_card and kind = 'sostituzione')
    or not exists (select 1 from public.loyalty_wallet_revocations where wallet_object_id = v_object and done_at is null) then
    raise exception 'Sostituzione non corretta';
  end if;
  for v_i in 1..5 loop
    v_attempt := public.claim_loyalty_revocation(v_object);
    if v_attempt is distinct from v_i then raise exception 'Conteggio revoche errato'; end if;
    if not public.finish_loyalty_revocation(v_object, v_attempt, false) then
      raise exception 'Esito revoca non registrato';
    end if;
    update public.loyalty_wallet_revocations set last_attempt_at = now() - interval '6 minutes'
      where wallet_object_id = v_object;
  end loop;
  if public.claim_loyalty_revocation(v_object) is not null then
    raise exception 'Superato il limite di tentativi di revoca';
  end if;
  update public.loyalty_cards set created_at = now() - interval '30 months' where id = v_new_card;
  perform private.purge_expired_booking_data();
  if not exists (select 1 from public.customers where id = v_customer)
    or exists (select 1 from public.customers where id = v_no_card) then
    raise exception 'Conservazione attività carta non corretta';
  end if;
  update public.loyalty_events set created_at = now() - interval '30 months' where card_id = v_new_card;
  perform private.purge_expired_booking_data();
  if exists (select 1 from public.customers where id = v_customer)
    or exists (select 1 from public.loyalty_cards where id = v_new_card)
    or exists (select 1 from public.loyalty_events where card_id = v_new_card)
    or not exists (select 1 from public.loyalty_wallet_revocations where wallet_object_id = v_new_object) then
    raise exception 'Cascade o coda revoche non corretta';
  end if;

  if has_function_privilege('anon', 'public.delete_loyalty_card(uuid,uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.delete_loyalty_card(uuid,uuid)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.delete_loyalty_card(uuid,uuid)', 'EXECUTE') then
    raise exception 'Permessi eliminazione carta non corretti';
  end if;
  v_result := public.create_loyalty_card(v_phone, 'Cliente Verifica', null, '123456789', true);
  v_card := (v_result->>'id')::uuid;
  v_object := v_result->>'wallet_object_id';
  select customer_id into v_customer from public.loyalty_cards where id = v_card;
  insert into public.tables(name, capacity, shape, pos_x, pos_y)
    values ('Verifica fedeltà ' || v_card::text, 4, 'round', 50, 50) returning id into v_table;
  v_date := (now() at time zone 'Europe/Rome')::date + 7
    + ((2 - extract(isodow from now() at time zone 'Europe/Rome')::integer + 7) % 7);
  insert into public.reservations(date, service, arrival_time, party_size, name, phone, table_id, customer_id, status, source)
    values (v_date, 'pranzo', '13:00', 2, 'Cliente Verifica', v_phone, v_table, v_customer, 'confermata', 'staff')
    returning id into v_reservation;
  perform public.add_loyalty_stamp(v_card, v_staff, 12, 6);
  v_sync := public.begin_loyalty_sync(v_card);
  v_rejected := false;
  begin
    perform public.delete_loyalty_card(v_card, v_staff);
  exception when sqlstate '40001' then v_rejected := true;
  end;
  if not v_rejected or not exists (select 1 from public.loyalty_cards where id = v_card) then
    raise exception 'Eliminazione durante sincronizzazione consentita';
  end if;
  perform public.finish_loyalty_sync(v_card, (v_sync->>'token')::uuid, (v_sync->>'version')::integer, true);
  v_rejected := false;
  begin
    perform public.delete_loyalty_card(v_card, pg_catalog.gen_random_uuid());
  exception when sqlstate '22023' then v_rejected := true;
  end;
  if not v_rejected then raise exception 'Eliminazione da utente non staff consentita'; end if;
  v_result := public.delete_loyalty_card(v_card, v_staff);
  if v_result->>'wallet_object_id' <> v_object
    or not exists (select 1 from public.customers where id = v_customer)
    or not exists (select 1 from public.reservations where id = v_reservation and customer_id = v_customer)
    or exists (select 1 from public.loyalty_cards where id = v_card)
    or exists (select 1 from public.loyalty_events where card_id = v_card)
    or not exists (select 1 from public.loyalty_wallet_revocations where wallet_object_id = v_object and done_at is null) then
    raise exception 'Eliminazione carta o coda revoche non corretta';
  end if;
  v_result := public.create_loyalty_card(v_phone, 'Cliente Verifica', null, '123456789', true);
  if (v_result->>'id')::uuid = v_card
    or not exists (select 1 from public.loyalty_cards where id = (v_result->>'id')::uuid and customer_id = v_customer) then
    raise exception 'Nuova iscrizione non consentita o cliente modificato';
  end if;
end;
$$;

rollback;
