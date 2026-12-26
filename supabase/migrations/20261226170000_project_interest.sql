-- Reacciones e interesados de mobileapp.cl, en el proyecto Supabase compartido de AComprarYa.
-- Solo crea objetos nuevos con prefijo mob_; no modifica los existentes.

-- Una fila por navegador, proyecto y tipo de reacción. No contiene datos de contacto.
create table if not exists public.mob_project_reactions (
  project text not null check (project ~ '^[a-z0-9-]{2,40}$'),
  kind text not null check (kind in ('me_gusta', 'interesado', 'informacion')),
  visitor uuid not null,
  network_key text,
  created_at timestamptz not null default now(),
  primary key (project, kind, visitor)
);

create index if not exists mob_project_reactions_network_idx
  on public.mob_project_reactions (network_key, created_at) where network_key is not null;

-- Personas que dejaron sus datos para que Mobileapp las contacte.
create table if not exists public.mob_project_contacts (
  id uuid primary key default gen_random_uuid(),
  project text not null check (project ~ '^[a-z0-9-]{2,40}$'),
  kind text not null check (kind in ('interesado', 'informacion')),
  full_name text not null,
  email text,
  phone text,
  participation text,
  message text,
  status text not null default 'nuevo'
    check (status in ('nuevo', 'en_revision', 'respondido', 'cliente', 'descartado')),
  consent_at timestamptz not null default now(),
  consent_version text not null,
  network_key text,
  created_at timestamptz not null default now(),
  check (email is not null or phone is not null)
);

create index if not exists mob_project_contacts_created_idx on public.mob_project_contacts (created_at);

comment on column public.mob_project_contacts.status is
  'Los contactos se eliminan a los 12 meses, salvo los marcados como cliente.';

alter table public.mob_project_reactions enable row level security;
alter table public.mob_project_contacts enable row level security;
revoke all on table public.mob_project_reactions from anon, authenticated;
revoke all on table public.mob_project_contacts from anon, authenticated;

-- Cumple los plazos publicados en /privacidad/. Se ejecuta con cada consulta del conteo.
create or replace function public.mob_purge_interest()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.mob_project_contacts
    where created_at < now() - interval '12 months' and status <> 'cliente';
  update public.mob_project_contacts set network_key = null
    where network_key is not null and created_at < now() - interval '2 days';
  update public.mob_project_reactions set network_key = null
    where network_key is not null and created_at < now() - interval '2 days';
$$;

create or replace function public.mob_project_counts()
returns table (project text, kind text, total bigint)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.mob_purge_interest();
  return query
    select r.project, r.kind, count(*)
    from public.mob_project_reactions r
    group by r.project, r.kind;
end;
$$;

create or replace function public.mob_set_reaction(
  p_project text, p_kind text, p_visitor uuid, p_network text, p_active boolean
)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if not p_active then
    delete from public.mob_project_reactions
      where project = p_project and kind = p_kind and visitor = p_visitor;
    return 'saved';
  end if;

  if p_network is not null then
    perform pg_advisory_xact_lock(hashtext('mob-reaction:' || p_network));
    if (select count(*) from public.mob_project_reactions
        where network_key = p_network and created_at >= now() - interval '1 day') >= 60 then
      return 'rate_limited';
    end if;
  end if;

  insert into public.mob_project_reactions (project, kind, visitor, network_key)
  values (p_project, p_kind, p_visitor, p_network)
  on conflict do nothing;
  return 'saved';
end;
$$;

create or replace function public.mob_register_contact(payload jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := nullif(lower(btrim(payload->>'email')), '');
  v_phone text := nullif(btrim(payload->>'phone'), '');
  v_network text := nullif(payload->>'network_key', '');
begin
  perform pg_advisory_xact_lock(hashtext('mob-contact'));

  if (select count(*) from public.mob_project_contacts
      where created_at >= now() - interval '1 hour'
        and (email = v_email or phone = v_phone)) >= 6
    or (select count(*) from public.mob_project_contacts
        where created_at >= now() - interval '1 hour' and network_key = v_network) >= 12 then
    return 'rate_limited';
  end if;

  insert into public.mob_project_contacts
    (project, kind, full_name, email, phone, participation, message, consent_version, network_key)
  values (
    payload->>'project', payload->>'kind', payload->>'full_name', v_email, v_phone,
    nullif(payload->>'participation', ''), nullif(payload->>'message', ''),
    payload->>'consent_version', v_network
  );
  return 'inserted';
end;
$$;

revoke all on function public.mob_purge_interest() from public, anon, authenticated;
revoke all on function public.mob_project_counts() from public, anon, authenticated;
revoke all on function public.mob_set_reaction(text, text, uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.mob_register_contact(jsonb) from public, anon, authenticated;
grant execute on function public.mob_project_counts() to service_role;
grant execute on function public.mob_set_reaction(text, text, uuid, text, boolean) to service_role;
grant execute on function public.mob_register_contact(jsonb) to service_role;
