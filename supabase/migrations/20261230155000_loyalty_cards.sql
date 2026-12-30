begin;

create table public.loyalty_cards (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null unique references public.customers(id) on delete cascade,
  stamps integer not null default 0 check (stamps >= 0),
  rewards_redeemed integer not null default 0 check (rewards_redeemed >= 0),
  wallet_object_id text not null unique,
  wallet_synced_at timestamptz,
  wallet_sync_error text,
  wallet_sync_token uuid,
  wallet_sync_started_at timestamptz,
  version integer not null default 1 check (version > 0),
  consent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table public.loyalty_events (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references public.loyalty_cards(id) on delete cascade on update cascade,
  kind text not null check (kind in ('timbro', 'premio', 'sostituzione')),
  staff_user_id uuid not null,
  created_at timestamptz not null default now()
);
create index loyalty_events_by_card on public.loyalty_events (card_id, created_at desc);

create table public.loyalty_wallet_revocations (
  wallet_object_id text primary key,
  attempts integer not null default 0 check (attempts between 0 and 5),
  last_error text,
  last_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
alter table public.loyalty_cards enable row level security;
alter table public.loyalty_events enable row level security;
alter table public.loyalty_wallet_revocations enable row level security;
revoke all on public.loyalty_cards, public.loyalty_events, public.loyalty_wallet_revocations
  from public, anon, authenticated, service_role;
grant select on public.loyalty_cards, public.loyalty_events, public.loyalty_wallet_revocations to authenticated;
grant select, insert, update, delete on public.loyalty_cards, public.loyalty_events,
  public.loyalty_wallet_revocations to service_role;
create policy staff_read_loyalty_cards on public.loyalty_cards for select to authenticated using (private.is_staff());
create policy staff_read_loyalty_events on public.loyalty_events for select to authenticated using (private.is_staff());
create policy staff_read_loyalty_revocations on public.loyalty_wallet_revocations for select to authenticated using (private.is_staff());

create function private.queue_deleted_loyalty_card()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.loyalty_wallet_revocations(wallet_object_id)
    values (old.wallet_object_id) on conflict (wallet_object_id) do nothing;
  return old;
end;
$$;
revoke all on function private.queue_deleted_loyalty_card() from public, anon, authenticated, service_role;
create trigger loyalty_cards_queue_revocation before delete on public.loyalty_cards
  for each row execute function private.queue_deleted_loyalty_card();

create function public.create_loyalty_card(p_phone text, p_name text, p_email text, p_issuer_id text, p_consent boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_phone_key text;
  v_customer_id uuid;
  v_card public.loyalty_cards;
begin
  if p_consent is distinct from true or p_phone is null or pg_catalog.length(pg_catalog.btrim(p_phone)) > 30
    or p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) > 120
    or pg_catalog.btrim(p_name) !~ '^\S+[[:space:]]+\S+'
    or p_issuer_id is null or p_issuer_id !~ '^[0-9]{1,32}$'
    or (p_email is not null and (pg_catalog.length(pg_catalog.btrim(p_email)) > 254
      or (pg_catalog.btrim(p_email) <> '' and pg_catalog.btrim(p_email) !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))) then
    raise exception 'Dati non validi' using errcode = '22023';
  end if;
  v_phone_key := pg_catalog.regexp_replace(p_phone, '[^0-9]', '', 'g');
  if pg_catalog.length(v_phone_key) >= 12 and pg_catalog.left(v_phone_key, 4) = '0039' then
    v_phone_key := pg_catalog.substr(v_phone_key, 5);
  elsif pg_catalog.length(v_phone_key) >= 12 and pg_catalog.left(v_phone_key, 2) = '39' then
    v_phone_key := pg_catalog.substr(v_phone_key, 3);
  end if;
  if v_phone_key !~ '^[0-9]{6,15}$' then raise exception 'Dati non validi' using errcode = '22023'; end if;
  insert into public.customers (phone_key, name, phone, email)
    values (v_phone_key, pg_catalog.btrim(p_name), pg_catalog.btrim(p_phone), nullif(pg_catalog.btrim(coalesce(p_email, '')), ''))
    on conflict (phone_key) do nothing;
  select id into strict v_customer_id from public.customers where phone_key = v_phone_key for update;
  if exists (select 1 from public.loyalty_cards where customer_id = v_customer_id) then
    raise exception 'Carta già presente' using errcode = 'P0001';
  end if;
  v_card.id := pg_catalog.gen_random_uuid();
  insert into public.loyalty_cards (id, customer_id, wallet_object_id, wallet_sync_error)
    values (v_card.id, v_customer_id, p_issuer_id || '.' || v_card.id::text, 'pending')
    returning * into v_card;
  return pg_catalog.jsonb_build_object('id', v_card.id, 'wallet_object_id', v_card.wallet_object_id,
    'stamps', v_card.stamps, 'version', v_card.version);
end;
$$;

create function public.add_loyalty_stamp(p_card_id uuid, p_staff_user_id uuid, p_cooldown_hours integer, p_max_stamps integer)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_card public.loyalty_cards;
  v_last timestamptz;
begin
  if p_card_id is null or p_staff_user_id is null or p_cooldown_hours is null
    or p_cooldown_hours not between 0 and 8760 or p_max_stamps is null or p_max_stamps not between 1 and 1000
    or not exists (select 1 from public.staff_users where user_id = p_staff_user_id) then
    raise exception 'Dati non validi' using errcode = '22023';
  end if;
  select * into v_card from public.loyalty_cards where id = p_card_id for update;
  if not found then raise exception 'Carta non trovata' using errcode = 'P0002'; end if;
  if v_card.stamps >= p_max_stamps then raise exception 'Premio disponibile' using errcode = 'P0001'; end if;
  select max(created_at) into v_last from public.loyalty_events where card_id = p_card_id and kind = 'timbro';
  if v_last is not null and v_last + pg_catalog.make_interval(hours => p_cooldown_hours) > pg_catalog.clock_timestamp() then
    raise exception 'Attendere prima del prossimo timbro' using errcode = 'P0001';
  end if;
  insert into public.loyalty_events(card_id, kind, staff_user_id) values (p_card_id, 'timbro', p_staff_user_id);
  update public.loyalty_cards set stamps = stamps + 1, version = version + 1,
    wallet_sync_error = 'pending' where id = p_card_id returning * into v_card;
  return pg_catalog.jsonb_build_object('id', v_card.id, 'wallet_object_id', v_card.wallet_object_id,
    'stamps', v_card.stamps, 'version', v_card.version);
end;
$$;

create function public.redeem_loyalty_reward(p_card_id uuid, p_staff_user_id uuid, p_stamps_for_reward integer)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare v_card public.loyalty_cards;
begin
  if p_card_id is null or p_staff_user_id is null or p_stamps_for_reward is null
    or p_stamps_for_reward not between 1 and 1000
    or not exists (select 1 from public.staff_users where user_id = p_staff_user_id) then
    raise exception 'Dati non validi' using errcode = '22023';
  end if;
  select * into v_card from public.loyalty_cards where id = p_card_id for update;
  if not found then raise exception 'Carta non trovata' using errcode = 'P0002'; end if;
  if v_card.stamps < p_stamps_for_reward then raise exception 'Premio non disponibile' using errcode = 'P0001'; end if;
  insert into public.loyalty_events(card_id, kind, staff_user_id) values (p_card_id, 'premio', p_staff_user_id);
  update public.loyalty_cards set stamps = 0, rewards_redeemed = rewards_redeemed + 1,
    version = version + 1, wallet_sync_error = 'pending' where id = p_card_id returning * into v_card;
  return pg_catalog.jsonb_build_object('id', v_card.id, 'wallet_object_id', v_card.wallet_object_id,
    'stamps', v_card.stamps, 'version', v_card.version);
end;
$$;

create function public.replace_loyalty_card(p_card_id uuid, p_staff_user_id uuid, p_issuer_id text)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_card public.loyalty_cards;
  v_new_id uuid := pg_catalog.gen_random_uuid();
  v_old_object_id text;
begin
  if p_card_id is null or p_staff_user_id is null or p_issuer_id is null or p_issuer_id !~ '^[0-9]{1,32}$'
    or not exists (select 1 from public.staff_users where user_id = p_staff_user_id) then
    raise exception 'Dati non validi' using errcode = '22023';
  end if;
  select * into v_card from public.loyalty_cards where id = p_card_id for update;
  if not found then raise exception 'Carta non trovata' using errcode = 'P0002'; end if;
  if v_card.wallet_sync_token is not null then
    raise exception 'Sincronizzazione in corso' using errcode = '40001';
  end if;
  v_old_object_id := v_card.wallet_object_id;
  insert into public.loyalty_wallet_revocations(wallet_object_id) values (v_card.wallet_object_id)
    on conflict (wallet_object_id) do nothing;
  update public.loyalty_cards set id = v_new_id, wallet_object_id = p_issuer_id || '.' || v_new_id::text,
    version = version + 1, wallet_synced_at = null, wallet_sync_error = 'pending'
    where id = p_card_id returning * into v_card;
  insert into public.loyalty_events(card_id, kind, staff_user_id) values (v_new_id, 'sostituzione', p_staff_user_id);
  return pg_catalog.jsonb_build_object('id', v_card.id, 'wallet_object_id', v_card.wallet_object_id,
    'stamps', v_card.stamps, 'version', v_card.version, 'old_wallet_object_id', v_old_object_id);
end;
$$;

create function public.begin_loyalty_sync(p_card_id uuid)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_card public.loyalty_cards;
  v_token uuid := pg_catalog.gen_random_uuid();
begin
  select * into v_card from public.loyalty_cards where id = p_card_id for update;
  if not found then raise exception 'Carta non trovata' using errcode = 'P0002'; end if;
  if v_card.wallet_sync_token is not null
    and v_card.wallet_sync_started_at > pg_catalog.clock_timestamp() - interval '2 minutes' then
    raise exception 'Sincronizzazione in corso' using errcode = '40001';
  end if;
  update public.loyalty_cards set wallet_sync_token = v_token,
    wallet_sync_started_at = pg_catalog.clock_timestamp(), wallet_sync_error = 'pending'
    where id = p_card_id returning * into v_card;
  return pg_catalog.jsonb_build_object('id', v_card.id, 'wallet_object_id', v_card.wallet_object_id,
    'stamps', v_card.stamps, 'version', v_card.version, 'token', v_token);
end;
$$;

create function public.finish_loyalty_sync(p_card_id uuid, p_token uuid, p_version integer, p_success boolean)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare v_changed boolean;
begin
  if p_card_id is null or p_token is null or p_version is null or p_success is null then
    raise exception 'Dati non validi' using errcode = '22023';
  end if;
  update public.loyalty_cards set
    wallet_synced_at = case when p_success and version = p_version then pg_catalog.clock_timestamp() else wallet_synced_at end,
    wallet_sync_error = case when p_success and version = p_version then null else 'sync_failed' end,
    wallet_sync_token = null, wallet_sync_started_at = null
  where id = p_card_id and wallet_sync_token = p_token
  returning wallet_sync_error is null into v_changed;
  return coalesce(v_changed, false);
end;
$$;

create function public.claim_loyalty_revocations()
returns table(wallet_object_id text, attempts integer)
language sql security invoker set search_path = ''
as $$
  update public.loyalty_wallet_revocations r
    set attempts = r.attempts + 1, last_attempt_at = pg_catalog.clock_timestamp(),
      last_error = 'Tentativo non completato'
  where r.wallet_object_id in (
    select q.wallet_object_id from public.loyalty_wallet_revocations q
    where q.done_at is null and q.attempts < 5
      and (q.last_attempt_at is null or q.last_attempt_at < pg_catalog.clock_timestamp() - interval '5 minutes')
    order by q.created_at limit 5 for update skip locked
  )
  returning r.wallet_object_id, r.attempts;
$$;

create function public.claim_loyalty_revocation(p_object_id text)
returns integer language plpgsql security invoker set search_path = ''
as $$
declare v_attempt integer;
begin
  update public.loyalty_wallet_revocations set attempts = attempts + 1,
    last_attempt_at = pg_catalog.clock_timestamp(), last_error = 'Tentativo non completato'
  where wallet_object_id = p_object_id and done_at is null and attempts < 5
    and (last_attempt_at is null or last_attempt_at < pg_catalog.clock_timestamp() - interval '5 minutes')
  returning attempts into v_attempt;
  return v_attempt;
end;
$$;

create function public.finish_loyalty_revocation(p_object_id text, p_attempt integer, p_success boolean)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
  if p_object_id is null or p_attempt not between 1 and 5 or p_success is null then
    raise exception 'Dati non validi' using errcode = '22023';
  end if;
  update public.loyalty_wallet_revocations set
    done_at = case when p_success then pg_catalog.clock_timestamp() else null end,
    last_error = case when p_success then null else 'Disattivazione Wallet non riuscita' end
  where wallet_object_id = p_object_id and attempts = p_attempt and done_at is null;
  return found;
end;
$$;

revoke all on function public.create_loyalty_card(text,text,text,text,boolean),
  public.add_loyalty_stamp(uuid,uuid,integer,integer), public.redeem_loyalty_reward(uuid,uuid,integer),
  public.replace_loyalty_card(uuid,uuid,text), public.begin_loyalty_sync(uuid),
  public.finish_loyalty_sync(uuid,uuid,integer,boolean), public.claim_loyalty_revocations(),
  public.claim_loyalty_revocation(text), public.finish_loyalty_revocation(text,integer,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.create_loyalty_card(text,text,text,text,boolean),
  public.add_loyalty_stamp(uuid,uuid,integer,integer), public.redeem_loyalty_reward(uuid,uuid,integer),
  public.replace_loyalty_card(uuid,uuid,text), public.begin_loyalty_sync(uuid),
  public.finish_loyalty_sync(uuid,uuid,integer,boolean), public.claim_loyalty_revocations(),
  public.claim_loyalty_revocation(text), public.finish_loyalty_revocation(text,integer,boolean) to service_role;

create or replace function private.purge_expired_booking_data()
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_cutoff date := ((now() at time zone 'Europe/Rome')::date - interval '24 months')::date;
begin
  delete from public.notifications n using public.reservations r
  where n.reservation_id = r.id and (
    (r.customer_id is null and r.date < v_cutoff)
    or (r.customer_id is not null
      and not exists (select 1 from public.reservations recent where recent.customer_id = r.customer_id and recent.date >= v_cutoff)
      and not exists (select 1 from public.loyalty_cards c where c.customer_id = r.customer_id
        and (c.created_at >= (v_cutoff::timestamp at time zone 'Europe/Rome')
          or exists (select 1 from public.loyalty_events e where e.card_id = c.id
            and e.created_at >= (v_cutoff::timestamp at time zone 'Europe/Rome')))))
  );
  delete from public.reservations r
  where (r.customer_id is null and r.date < v_cutoff)
    or (r.customer_id is not null
      and not exists (select 1 from public.reservations recent where recent.customer_id = r.customer_id and recent.date >= v_cutoff)
      and not exists (select 1 from public.loyalty_cards c where c.customer_id = r.customer_id
        and (c.created_at >= (v_cutoff::timestamp at time zone 'Europe/Rome')
          or exists (select 1 from public.loyalty_events e where e.card_id = c.id
            and e.created_at >= (v_cutoff::timestamp at time zone 'Europe/Rome')))));
  delete from public.customers c
  where c.created_at < (v_cutoff::timestamp at time zone 'Europe/Rome')
    and not exists (select 1 from public.reservations r where r.customer_id = c.id)
    and not exists (select 1 from public.loyalty_cards lc where lc.customer_id = c.id
      and (lc.created_at >= (v_cutoff::timestamp at time zone 'Europe/Rome')
        or exists (select 1 from public.loyalty_events e where e.card_id = lc.id
          and e.created_at >= (v_cutoff::timestamp at time zone 'Europe/Rome'))));
end;
$$;

commit;
