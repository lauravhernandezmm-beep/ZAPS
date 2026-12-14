-- ════════════════════════════════════════════════════════════════════
--  ZAPS · Base de datos para Supabase
--  Cómo usarlo: Supabase → SQL Editor → New query → pega TODO este
--  archivo → Run. Se puede ejecutar más de una vez sin romper nada.
--
--  Qué crea:
--   · profiles  → perfil público de cada persona (usuario, nombre, bio, foto)
--   · records   → sus zapatillas (colección y wishlist)
--   · friendships → amistades: solicitud → aceptar / rechazar / eliminar
--   · avatars   → carpeta de fotos de perfil (cada uno solo toca la suya)
--   · Reglas de seguridad: cada persona solo puede cambiar SUS datos.
--     Los demás pueden ver su perfil y qué zapatillas tiene o busca,
--     pero NUNCA el precio pagado, la fecha de compra ni las notas.
-- ════════════════════════════════════════════════════════════════════


-- ─── Perfiles ───────────────────────────────────────────────────────
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  username     text not null unique,
  display_name text not null default '',
  bio          text not null default '',
  avatar_url   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint profiles_username_format check (username ~ '^[a-z0-9._]{3,20}$'),
  constraint profiles_display_name_len check (char_length(display_name) <= 40),
  constraint profiles_bio_len check (char_length(bio) <= 160),
  constraint profiles_avatar_len check (avatar_url is null or char_length(avatar_url) <= 500)
);


-- ─── Zapatillas guardadas ───────────────────────────────────────────
create table if not exists public.records (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  shoe_id       text not null,
  list          text not null,
  size          text not null default '',
  condition     text not null default '',
  price         numeric(10, 2),
  purchase_date date,
  notes         text not null default '',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint records_one_per_list unique (user_id, shoe_id, list),
  constraint records_shoe_len check (char_length(shoe_id) between 1 and 40),
  constraint records_list_ok check (list in ('collection', 'wishlist')),
  constraint records_size_len check (char_length(size) <= 8),
  constraint records_condition_ok check (condition in ('', 'Nueva', 'Usada')),
  constraint records_price_ok check (price is null or price >= 0),
  constraint records_notes_len check (char_length(notes) <= 500)
);
create index if not exists records_user_idx on public.records (user_id);


-- ─── updated_at automático ──────────────────────────────────────────
create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists records_updated_at on public.records;
create trigger records_updated_at before update on public.records
  for each row execute function public.set_updated_at();


-- ─── Al registrarse se crea su perfil con el usuario elegido ────────
-- Si el usuario ya está cogido (dos personas a la vez), se le pone uno
-- provisional y puede cambiarlo después desde "Editar perfil".
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  wanted text := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
begin
  if wanted !~ '^[a-z0-9._]{3,20}$'
     or exists (select 1 from public.profiles p where p.username = wanted) then
    wanted := 'user' || substr(replace(new.id::text, '-', ''), 1, 8);
  end if;
  insert into public.profiles (id, username, display_name)
  values (new.id, wanted, wanted);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Funciones internas: solo las usan los disparadores, no se pueden llamar desde la web.
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;


-- ─── Reglas de seguridad (Row Level Security) ───────────────────────
alter table public.profiles enable row level security;
alter table public.records  enable row level security;

drop policy if exists "Perfiles visibles para todos" on public.profiles;
create policy "Perfiles visibles para todos" on public.profiles
  for select to anon, authenticated using (true);

drop policy if exists "Cada uno crea su perfil" on public.profiles;
create policy "Cada uno crea su perfil" on public.profiles
  for insert to authenticated with check ((select auth.uid()) = id);

drop policy if exists "Cada uno edita su perfil" on public.profiles;
create policy "Cada uno edita su perfil" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

drop policy if exists "Cada uno ve sus zapatillas" on public.records;
create policy "Cada uno ve sus zapatillas" on public.records
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Cada uno añade sus zapatillas" on public.records;
create policy "Cada uno añade sus zapatillas" on public.records
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "Cada uno edita sus zapatillas" on public.records;
create policy "Cada uno edita sus zapatillas" on public.records
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Cada uno borra sus zapatillas" on public.records;
create policy "Cada uno borra sus zapatillas" on public.records
  for delete to authenticated using ((select auth.uid()) = user_id);


-- ─── Lo que otros ven de tu colección (sin precio, fecha ni notas) ──
create or replace function public.get_public_records(p_user uuid)
returns table (id uuid, shoe_id text, list text, size text, condition text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id, r.shoe_id, r.list, r.size, r.condition, r.created_at
  from public.records r
  where r.user_id = p_user
  order by r.created_at desc;
$$;
revoke all on function public.get_public_records(uuid) from public;
grant execute on function public.get_public_records(uuid) to anon, authenticated;


-- ─── Amigos (solicitud → aceptar) ──────────────────────────────────
-- Una fila por pareja. status: 'pending' (enviada) o 'accepted' (amigos).
-- Rechazar, cancelar o eliminar una amistad = borrar la fila.
create table if not exists public.friendships (
  id           uuid primary key default gen_random_uuid(),
  requester    uuid not null default auth.uid(),
  addressee    uuid not null,
  status       text not null default 'pending',
  created_at   timestamptz not null default now(),
  responded_at timestamptz,
  constraint friendships_requester_fkey foreign key (requester) references public.profiles (id) on delete cascade,
  constraint friendships_addressee_fkey foreign key (addressee) references public.profiles (id) on delete cascade,
  constraint friendships_not_self check (requester <> addressee),
  constraint friendships_status_ok check (status in ('pending', 'accepted'))
);
-- Solo una relación por pareja, sea quien sea quien la empezó.
create unique index if not exists friendships_pair_idx
  on public.friendships (least(requester, addressee), greatest(requester, addressee));
create index if not exists friendships_addressee_idx on public.friendships (addressee);

alter table public.friendships enable row level security;

drop policy if exists "Ver mis amistades" on public.friendships;
create policy "Ver mis amistades" on public.friendships
  for select to authenticated
  using ((select auth.uid()) in (requester, addressee));

drop policy if exists "Enviar solicitud" on public.friendships;
create policy "Enviar solicitud" on public.friendships
  for insert to authenticated
  with check ((select auth.uid()) = requester and status = 'pending' and responded_at is null);

drop policy if exists "Aceptar solicitud recibida" on public.friendships;
create policy "Aceptar solicitud recibida" on public.friendships
  for update to authenticated
  using ((select auth.uid()) = addressee and status = 'pending')
  with check ((select auth.uid()) = addressee and status = 'accepted');

drop policy if exists "Rechazar, cancelar o eliminar" on public.friendships;
create policy "Rechazar, cancelar o eliminar" on public.friendships
  for delete to authenticated
  using ((select auth.uid()) in (requester, addressee));

-- Al aceptar solo se puede cambiar el estado (nunca quién es quién).
revoke update on public.friendships from anon, authenticated;
grant update (status, responded_at) on public.friendships to authenticated;

-- Número de amigos de cualquier perfil (público, sin decir quiénes son).
create or replace function public.get_friend_count(p_user uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.friendships f
  where f.status = 'accepted' and p_user in (f.requester, f.addressee);
$$;
revoke all on function public.get_friend_count(uuid) from public;
grant execute on function public.get_friend_count(uuid) to anon, authenticated;


-- ─── Borrar mi cuenta (y con ella perfil y zapatillas) ──────────────
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Hay que iniciar sesión';
  end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;


-- ─── Fotos de perfil ────────────────────────────────────────────────
-- Carpeta pública "avatars": cada persona solo puede subir/borrar
-- dentro de su propia subcarpeta (avatars/<su id>/...). Máx. 2 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Ver mis fotos" on storage.objects;
create policy "Ver mis fotos" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Subir mi foto" on storage.objects;
create policy "Subir mi foto" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Cambiar mi foto" on storage.objects;
create policy "Cambiar mi foto" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Borrar mi foto" on storage.objects;
create policy "Borrar mi foto" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
