-- Milk Ledger for Supabase. Paste ALL of this into SQL Editor and press Run, once.
-- Money = integer paise, milk = integer ml, fat = integer tenths.
begin;

create table public.staff(
  user_id uuid primary key references auth.users(id), name text not null,
  role text not null check (role in ('admin','operator')), active boolean not null default true);
create table public.farmers(
  id bigint generated always as identity primary key,
  code text not null unique check (code ~ '^[A-Z0-9-]{1,10}$'),
  name text not null check (length(name) between 2 and 60),
  phone text not null default '' check (phone = '' or phone ~ '^[0-9]{10}$'),
  village text not null default '',
  milk_type text not null check (milk_type in ('cow','buffalo')),
  active boolean not null default true);
create table public.charts(
  id bigint generated always as identity primary key,
  milk_type text not null check (milk_type in ('cow','buffalo')),
  effective_from date not null, created_by uuid not null references public.staff,
  created_at timestamptz not null default now());
create table public.rates(
  chart_id bigint not null references public.charts, fat_x10 int not null check (fat_x10 between 20 and 120),
  rate_paise int not null check (rate_paise between 1 and 50000), primary key (chart_id, fat_x10));
create table public.bills(
  id bigint generated always as identity primary key, farmer_id bigint not null references public.farmers,
  from_date date not null, to_date date not null, total_ml bigint not null, total_paise bigint not null,
  created_at timestamptz not null default now(), paid_at timestamptz, paid_mode text, paid_ref text,
  cancelled_at timestamptz, cancel_reason text);
create table public.entries(
  id bigint generated always as identity primary key, farmer_id bigint not null references public.farmers,
  day date not null, shift text not null check (shift in ('M','E')),
  ml int not null check (ml between 1 and 200000), fat_x10 int not null,
  rate_paise int not null, amount_paise bigint not null, chart_id bigint not null references public.charts,
  created_by uuid not null references public.staff, created_at timestamptz not null default now(),
  voided_at timestamptz, void_reason text, bill_id bigint references public.bills);
create unique index one_live_entry on public.entries(farmer_id, day, shift) where voided_at is null;
create table public.audit(
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  user_id uuid, action text not null, detail text not null);

-- History cannot be rewritten.
create function public.forbid() returns trigger language plpgsql set search_path = '' as
$$ begin raise exception 'This record is permanent'; end $$;
create trigger keep_entries before delete on public.entries for each row execute function public.forbid();
create trigger keep_entry_values before update of farmer_id,day,shift,ml,fat_x10,rate_paise,amount_paise,chart_id,created_by,created_at
  on public.entries for each row execute function public.forbid();
create trigger keep_audit before update or delete on public.audit for each row execute function public.forbid();
create trigger keep_rates before update or delete on public.rates for each row execute function public.forbid();

-- Who is calling?
create function public.my_role() returns text language sql stable security definer set search_path = '' as
$$ select role from public.staff where user_id = auth.uid() and active $$;

create function public.need(admin_only boolean) returns void language plpgsql security definer set search_path = '' as
$$ begin
  if public.my_role() is null then raise exception 'You are not staff of this dairy'; end if;
  if admin_only and public.my_role() <> 'admin' then raise exception 'Admin only'; end if;
end $$;

create function public.log_it(action text, detail text) returns void language sql security definer set search_path = '' as
$$ insert into public.audit(user_id, action, detail) values (auth.uid(), action, detail) $$;

create function public.today_ist() returns date language sql stable set search_path = '' as
$$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- Every write goes through one of these functions.
create function public.add_farmer(p_code text, p_name text, p_phone text, p_village text, p_milk text)
returns void language plpgsql security definer set search_path = '' as
$$ begin
  perform public.need(false);
  insert into public.farmers(code,name,phone,village,milk_type)
  values (upper(trim(p_code)), trim(p_name), trim(p_phone), left(trim(p_village),60), p_milk);
  perform public.log_it('farmer_add', upper(trim(p_code)) || ' ' || trim(p_name));
end $$;

create function public.set_farmer_active(p_id bigint, p_active boolean)
returns void language plpgsql security definer set search_path = '' as
$$ begin
  perform public.need(true);
  update public.farmers set active = p_active where id = p_id;
  perform public.log_it('farmer_active', p_id || ' ' || p_active);
end $$;

create function public.publish_chart(p_milk text, p_from date, p_rates jsonb)
returns void language plpgsql security definer set search_path = '' as
$$ declare cid bigint;
begin
  perform public.need(true);
  if p_from is null or p_from < public.today_ist() then raise exception 'A chart cannot start in the past'; end if;
  if coalesce(jsonb_array_length(p_rates),0) = 0 then raise exception 'Chart is empty'; end if;
  insert into public.charts(milk_type,effective_from,created_by) values (p_milk,p_from,auth.uid()) returning id into cid;
  insert into public.rates select cid, (x->>0)::int, (x->>1)::int from jsonb_array_elements(p_rates) x;
  if exists (select 1 from (select rate_paise - lag(rate_paise) over (order by fat_x10) d
                            from public.rates where chart_id = cid) t where d < 0) then
    raise exception 'A higher fat has a lower rate. That is a typing mistake';
  end if;
  perform public.log_it('chart_publish', '#' || cid || ' ' || p_milk || ' from ' || p_from);
end $$;

-- One place computes money. Preview and save both use it.
create function public.quote(p_code text, p_day date, p_shift text, p_ml int, p_fat int)
returns jsonb language plpgsql security definer set search_path = '' as
$$ declare f public.farmers; cid bigint; r int;
begin
  perform public.need(false);
  select * into f from public.farmers where code = upper(trim(p_code)) and active;
  if not found then raise exception 'No active farmer with that code'; end if;
  if p_day is null or p_day > public.today_ist() then raise exception 'Future date. No'; end if;
  if public.my_role() <> 'admin' and p_day <> public.today_ist() then
    raise exception 'Operators can enter only today''s milk'; end if;
  if p_shift is null or p_shift not in ('M','E') then raise exception 'Choose morning or evening'; end if;
  if p_ml is null or p_ml not between 1 and 200000 then raise exception 'Litres must be more than 0 and at most 200'; end if;
  if p_fat is null or p_fat not between 20 and 120 then raise exception 'Fat must be between 2.0 and 12.0'; end if;
  select id into cid from public.charts where milk_type = f.milk_type and effective_from <= p_day
    order by effective_from desc, id desc limit 1;
  if cid is null then raise exception 'No % rate chart is in force on %', f.milk_type, p_day; end if;
  select rate_paise into r from public.rates where chart_id = cid and fat_x10 = p_fat;
  if r is null then raise exception 'This fat is not on the rate chart. Re-test the sample'; end if;
  if exists (select 1 from public.entries where farmer_id = f.id and day = p_day and shift = p_shift and voided_at is null) then
    raise exception 'This farmer already has an entry for that shift'; end if;
  return jsonb_build_object('farmer_id', f.id, 'code', f.code, 'name', f.name, 'milk_type', f.milk_type,
    'chart_id', cid, 'rate', r, 'amount', (p_ml::bigint * r + 500) / 1000);
end $$;

create function public.save_entry(p_code text, p_day date, p_shift text, p_ml int, p_fat int, p_rate int, p_amount bigint)
returns bigint language plpgsql security definer set search_path = '' as
$$ declare q jsonb; eid bigint;
begin
  q := public.quote(p_code, p_day, p_shift, p_ml, p_fat);
  if (q->>'rate')::int is distinct from p_rate or (q->>'amount')::bigint is distinct from p_amount then
    raise exception 'The rate changed. Show the amount to the farmer again'; end if;
  insert into public.entries(farmer_id,day,shift,ml,fat_x10,rate_paise,amount_paise,chart_id,created_by)
  values ((q->>'farmer_id')::bigint, p_day, p_shift, p_ml, p_fat, p_rate, p_amount, (q->>'chart_id')::bigint, auth.uid())
  returning id into eid;
  perform public.log_it('entry_add', '#' || eid || ' ' || (q->>'code') || ' ' || p_ml || 'ml fat' || p_fat || ' amt' || p_amount);
  return eid;
end $$;

create function public.void_entry(p_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = '' as
$$ begin
  perform public.need(true);
  if length(trim(coalesce(p_reason,''))) < 5 then raise exception 'Give a real reason (5+ characters)'; end if;
  update public.entries set voided_at = now(), void_reason = trim(p_reason)
    where id = p_id and voided_at is null and bill_id is null;
  if not found then raise exception 'Already void, or on a bill (cancel the bill first)'; end if;
  perform public.log_it('entry_void', '#' || p_id || ': ' || trim(p_reason));
end $$;

create function public.generate_bills(p_from date, p_to date, p_code text default '')
returns int language plpgsql security definer set search_path = '' as
$$ declare g record; bid bigint; n int := 0;
begin
  perform public.need(true);
  if p_from is null or p_to is null or p_from > p_to or p_to > public.today_ist() then
    raise exception 'Check the date range'; end if;
  lock table public.entries in share row exclusive mode;  -- totals cannot shift while billing
  for g in select e.farmer_id, sum(e.ml) ml, sum(e.amount_paise) amt from public.entries e
      join public.farmers f on f.id = e.farmer_id
      where e.day between p_from and p_to and e.voided_at is null and e.bill_id is null
        and (coalesce(trim(p_code),'') = '' or f.code = upper(trim(p_code)))
      group by e.farmer_id loop
    insert into public.bills(farmer_id,from_date,to_date,total_ml,total_paise)
      values (g.farmer_id,p_from,p_to,g.ml,g.amt) returning id into bid;
    update public.entries set bill_id = bid where farmer_id = g.farmer_id and day between p_from and p_to
      and voided_at is null and bill_id is null;
    perform public.log_it('bill_create', '#' || bid || ' ' || g.amt || 'p');
    n := n + 1;
  end loop;
  return n;
end $$;

create function public.pay_bill(p_id bigint, p_mode text, p_ref text)
returns void language plpgsql security definer set search_path = '' as
$$ begin
  perform public.need(true);
  if p_mode is null or p_mode not in ('cash','bank','upi') then raise exception 'Choose cash, bank or upi'; end if;
  if p_mode <> 'cash' and trim(coalesce(p_ref,'')) = '' then raise exception 'Bank and UPI need a reference number'; end if;
  update public.bills set paid_at = now(), paid_mode = p_mode, paid_ref = left(trim(coalesce(p_ref,'')),60)
    where id = p_id and paid_at is null and cancelled_at is null;
  if not found then raise exception 'Bill is already paid or cancelled'; end if;
  perform public.log_it('bill_paid', '#' || p_id || ' ' || p_mode);
end $$;

create function public.cancel_bill(p_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = '' as
$$ begin
  perform public.need(true);
  if length(trim(coalesce(p_reason,''))) < 5 then raise exception 'Give a real reason (5+ characters)'; end if;
  update public.bills set cancelled_at = now(), cancel_reason = trim(p_reason)
    where id = p_id and paid_at is null and cancelled_at is null;
  if not found then raise exception 'Bill is already paid or cancelled'; end if;
  update public.entries set bill_id = null where bill_id = p_id;
  perform public.log_it('bill_cancel', '#' || p_id || ': ' || trim(p_reason));
end $$;

create function public.set_staff(p_email text, p_name text, p_role text, p_active boolean)
returns void language plpgsql security definer set search_path = '' as
$$ declare uid uuid;
begin
  perform public.need(true);
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then raise exception 'First create this user in Supabase: Authentication > Users'; end if;
  if uid = auth.uid() then raise exception 'You cannot change your own access'; end if;
  insert into public.staff values (uid, trim(p_name), p_role, p_active)
    on conflict (user_id) do update set name = excluded.name, role = excluded.role, active = excluded.active;
  perform public.log_it('staff_set', p_email || ' ' || p_role || ' ' || p_active);
end $$;

-- Lock down. Staff may read; nobody writes to a table directly; strangers get nothing.
do $$ declare t text; begin
  foreach t in array array['staff','farmers','charts','rates','bills','entries','audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
  foreach t in array array['farmers','charts','rates','bills','entries'] loop
    execute format('create policy staff_read on public.%I for select to authenticated using (public.my_role() is not null)', t);
  end loop;
end $$;
create policy own_or_admin on public.staff for select to authenticated using (user_id = auth.uid() or public.my_role() = 'admin');
create policy admin_read on public.audit for select to authenticated using (public.my_role() = 'admin');

-- Close only OUR functions, so other things in this project are left alone.
do $$ declare f regprocedure; begin
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace and proname in
    ('forbid','my_role','need','log_it','today_ist','add_farmer','set_farmer_active','publish_chart','quote',
     'save_entry','void_entry','generate_bills','pay_bill','cancel_bill','set_staff') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.my_role(), public.add_farmer(text,text,text,text,text),
  public.set_farmer_active(bigint,boolean), public.publish_chart(text,date,jsonb),
  public.quote(text,date,text,int,int), public.save_entry(text,date,text,int,int,int,bigint),
  public.void_entry(bigint,text), public.generate_bills(date,date,text), public.pay_bill(bigint,text,text),
  public.cancel_bill(bigint,text), public.set_staff(text,text,text,boolean) to authenticated;
commit;
