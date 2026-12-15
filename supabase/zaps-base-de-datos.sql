-- ════════════════════════════════════════════════════════════════════
--  ZAPS · Base de datos para Supabase
--  Cómo usarlo: Supabase → SQL Editor → New query → pega TODO este
--  archivo → Run. Se puede ejecutar más de una vez sin romper nada.
--
--  Qué crea:
--   · profiles  → perfil público de cada persona (usuario, nombre, bio, foto)
--   · records   → sus zapatillas (colección y wishlist)
--   · friendships → amistades: solicitud → aceptar / rechazar / eliminar
--   · folders   → carpetas con título dentro de la colección
--   · avatars   → carpeta de fotos de perfil (cada uno solo toca la suya)
--   · Reglas de seguridad: cada persona solo puede cambiar SUS datos.
--     Los demás pueden ver su perfil, sus carpetas y qué zapatillas tiene o busca.
--     Las notas personales solo las ven sus AMIGOS (solicitud aceptada).
--     El precio pagado y la fecha de compra no los ve NADIE más que el dueño.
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


-- ─── Carpetas de la colección ───────────────────────────────────────
create table if not exists public.folders (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now(),
  constraint folders_name_len check (char_length(btrim(name)) between 1 and 40),
  constraint folders_id_user unique (id, user_id)
);
-- Sin carpetas repetidas por persona (sin distinguir mayúsculas).
create unique index if not exists folders_user_name_idx on public.folders (user_id, lower(btrim(name)));

-- Cada zapatilla puede estar en una carpeta SUYA (si se borra la carpeta, la zapatilla se queda sin carpeta).
alter table public.records add column if not exists folder_id uuid;
alter table public.records drop constraint if exists records_folder_fkey;
alter table public.records add constraint records_folder_fkey
  foreign key (folder_id, user_id) references public.folders (id, user_id) on delete set null (folder_id);
create index if not exists records_folder_idx on public.records (folder_id);

alter table public.folders enable row level security;

drop policy if exists "Carpetas visibles para todos" on public.folders;
create policy "Carpetas visibles para todos" on public.folders
  for select to anon, authenticated using (true);

drop policy if exists "Cada uno crea sus carpetas" on public.folders;
create policy "Cada uno crea sus carpetas" on public.folders
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "Cada uno renombra sus carpetas" on public.folders;
create policy "Cada uno renombra sus carpetas" on public.folders
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Cada uno borra sus carpetas" on public.folders;
create policy "Cada uno borra sus carpetas" on public.folders
  for delete to authenticated using ((select auth.uid()) = user_id);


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


-- ─── Lo que otros ven de tu colección ───────────────────────────────
-- Todos: modelo, lista, talla, estado y carpeta. Solo tus amigos (y tú): además, tus notas.
-- Nadie más que tú: precio pagado y fecha de compra (no salen nunca de aquí).
create or replace function public.are_friends(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a))
  );
$$;
revoke all on function public.are_friends(uuid, uuid) from public, anon, authenticated;

drop function if exists public.get_public_records(uuid);
create function public.get_public_records(p_user uuid)
returns table (id uuid, shoe_id text, list text, size text, condition text, created_at timestamptz, folder_id uuid, notes text)
language sql stable security definer set search_path = '' as $$
  select r.id, r.shoe_id, r.list, r.size, r.condition, r.created_at, r.folder_id,
         case when (select auth.uid()) = p_user or public.are_friends((select auth.uid()), p_user)
              then r.notes else null end
  from public.records r
  where r.user_id = p_user
  order by r.created_at desc;
$$;
revoke all on function public.get_public_records(uuid) from public;
grant execute on function public.get_public_records(uuid) to anon, authenticated;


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


-- ════════════════════════════════════════════════════════════════════
--  Ampliación (v3): novedades de amigos y zapatillas propuestas
--  Solo AÑADE cosas: no borra ni cambia perfiles, zapatillas ni amistades.
-- ════════════════════════════════════════════════════════════════════

-- ─── Novedades de tus amigos ────────────────────────────────────────
-- Últimas zapatillas que han guardado tus amigos (solo modelo y lista: nada de precio ni fecha).
create or replace function public.get_friends_feed(p_limit integer default 20)
returns table (record_id uuid, user_id uuid, username text, display_name text, avatar_url text,
               shoe_id text, list text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with friends as (
    select case when f.requester = (select auth.uid()) then f.addressee else f.requester end as id
    from public.friendships f
    where f.status = 'accepted' and (select auth.uid()) in (f.requester, f.addressee)
  )
  select r.id, p.id, p.username, p.display_name, p.avatar_url, r.shoe_id, r.list, r.created_at
  from public.records r
  join friends fr on fr.id = r.user_id
  join public.profiles p on p.id = r.user_id
  order by r.created_at desc
  limit least(greatest(coalesce(p_limit, 20), 1), 50);
$$;
revoke all on function public.get_friends_feed(integer) from public, anon;
grant execute on function public.get_friends_feed(integer) to authenticated;
create index if not exists records_created_idx on public.records (user_id, created_at desc);


-- ─── Revisores (quién aprueba las zapatillas propuestas) ───────────
-- Para añadir a alguien:  insert into public.admins (user_id)
--                         select id from public.profiles where username = 'su_usuario';
create table if not exists public.admins (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;   -- sin reglas: nadie la lee ni la cambia desde la web

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins a where a.user_id = (select auth.uid()));
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;


-- ─── Zapatillas propuestas por la gente ─────────────────────────────
-- Cualquiera con cuenta propone una zapatilla que no está en el catálogo.
-- Un revisor la aprueba (con su rareza y descripción) y entonces aparece en el catálogo de todos.
create table if not exists public.sneaker_suggestions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  brand       text not null,
  model       text not null,
  year        integer,
  colorway    text not null default '',
  sku         text not null default '',
  category    text not null default '',
  comment     text not null default '',
  image_url   text,
  status      text not null default 'pending',
  rarity      text not null default 'Media',
  limited     boolean not null default false,
  description text not null default '',
  review_note text not null default '',
  reviewed_at timestamptz,
  created_at  timestamptz not null default now(),
  constraint sugg_brand_len check (char_length(btrim(brand)) between 1 and 40),
  constraint sugg_model_len check (char_length(btrim(model)) between 1 and 80),
  constraint sugg_year_ok check (year is null or year between 1900 and 2100),
  constraint sugg_colorway_len check (char_length(colorway) <= 80),
  constraint sugg_sku_len check (char_length(sku) <= 30),
  constraint sugg_category_len check (char_length(category) <= 30),
  constraint sugg_comment_len check (char_length(comment) <= 300),
  constraint sugg_image_len check (image_url is null or char_length(image_url) <= 500),
  constraint sugg_status_ok check (status in ('pending', 'approved', 'rejected')),
  constraint sugg_rarity_ok check (rarity in ('Media', 'Alta', 'Muy alta')),
  constraint sugg_description_len check (char_length(description) <= 600),
  constraint sugg_review_note_len check (char_length(review_note) <= 300)
);
create index if not exists sugg_status_idx on public.sneaker_suggestions (status, created_at desc);
create index if not exists sugg_user_idx on public.sneaker_suggestions (user_id);

-- Máximo 10 propuestas pendientes por persona (evita el spam).
create or replace function public.my_pending_suggestions()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.sneaker_suggestions s
  where s.user_id = (select auth.uid()) and s.status = 'pending';
$$;
revoke all on function public.my_pending_suggestions() from public, anon;
grant execute on function public.my_pending_suggestions() to authenticated;

alter table public.sneaker_suggestions enable row level security;

drop policy if exists "Ver aprobadas, las mías o todas si reviso" on public.sneaker_suggestions;
create policy "Ver aprobadas, las mías o todas si reviso" on public.sneaker_suggestions
  for select to anon, authenticated
  using (status = 'approved' or (select auth.uid()) = user_id or (select public.is_admin()));

drop policy if exists "Proponer una zapatilla" on public.sneaker_suggestions;
create policy "Proponer una zapatilla" on public.sneaker_suggestions
  for insert to authenticated
  with check ((select auth.uid()) = user_id and status = 'pending' and (select public.my_pending_suggestions()) < 10);

drop policy if exists "Revisar propuestas" on public.sneaker_suggestions;
create policy "Revisar propuestas" on public.sneaker_suggestions
  for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "Retirar mi propuesta pendiente o borrar si reviso" on public.sneaker_suggestions;
create policy "Retirar mi propuesta pendiente o borrar si reviso" on public.sneaker_suggestions
  for delete to authenticated
  using (((select auth.uid()) = user_id and status = 'pending') or (select public.is_admin()));

-- Quien propone solo rellena los datos de la zapatilla; estado, rareza y descripción las pone el revisor.
revoke insert, update on public.sneaker_suggestions from anon, authenticated;
grant insert (brand, model, year, colorway, sku, category, comment, image_url) on public.sneaker_suggestions to authenticated;
grant update (brand, model, year, colorway, sku, category, image_url, status, rarity, limited, description, review_note, reviewed_at)
  on public.sneaker_suggestions to authenticated;


-- ─── Fotos de las zapatillas propuestas ─────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('suggestions', 'suggestions', true, 3145728, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Ver mis fotos propuestas" on storage.objects;
create policy "Ver mis fotos propuestas" on storage.objects
  for select to authenticated
  using (bucket_id = 'suggestions' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));

drop policy if exists "Subir foto propuesta" on storage.objects;
create policy "Subir foto propuesta" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'suggestions' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Borrar foto propuesta" on storage.objects;
create policy "Borrar foto propuesta" on storage.objects
  for delete to authenticated
  using (bucket_id = 'suggestions' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));


-- ════════════════════════════════════════════════════════════════════
--  Ampliación (v4): qué amigos tienen cada zapatilla y avisos
--  Solo AÑADE cosas: no borra ni cambia perfiles, zapatillas ni amistades.
-- ════════════════════════════════════════════════════════════════════

-- ─── Zapatillas de tus amigos ("La tiene @ruben, talla 43") ────────
-- Solo modelo, lista y talla (lo mismo que ya se ve en su perfil): nunca precio ni fecha.
create or replace function public.get_friends_shoes()
returns table (shoe_id text, list text, size text, user_id uuid, username text, display_name text, avatar_url text)
language sql stable security definer set search_path = '' as $$
  with friends as (
    select case when f.requester = (select auth.uid()) then f.addressee else f.requester end as id
    from public.friendships f
    where f.status = 'accepted' and (select auth.uid()) in (f.requester, f.addressee)
  )
  select r.shoe_id, r.list, r.size, p.id, p.username, p.display_name, p.avatar_url
  from public.records r
  join friends fr on fr.id = r.user_id
  join public.profiles p on p.id = r.user_id;
$$;
revoke all on function public.get_friends_shoes() from public, anon;
grant execute on function public.get_friends_shoes() to authenticated;


-- ─── Avisos ─────────────────────────────────────────────────────────
-- Los crea la propia base de datos (disparadores); cada persona solo ve, marca como leídos y borra los suyos.
create table if not exists public.notifications (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  kind          text not null,
  actor_id      uuid references public.profiles (id) on delete cascade,
  shoe_id       text,
  suggestion_id uuid references public.sneaker_suggestions (id) on delete cascade,
  detail        text not null default '',
  read_at       timestamptz,
  created_at    timestamptz not null default now(),
  constraint notifications_kind_ok check (kind in ('friend_request', 'friend_accepted', 'same_shoe', 'proposal_approved', 'proposal_rejected'))
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
-- "Tu amigo también tiene X": solo una vez por amigo y zapatilla.
create unique index if not exists notifications_same_shoe_once on public.notifications (user_id, actor_id, shoe_id) where kind = 'same_shoe';

alter table public.notifications enable row level security;

drop policy if exists "Ver mis avisos" on public.notifications;
create policy "Ver mis avisos" on public.notifications
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Marcar mis avisos como leídos" on public.notifications;
create policy "Marcar mis avisos como leídos" on public.notifications
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "Borrar mis avisos" on public.notifications;
create policy "Borrar mis avisos" on public.notifications
  for delete to authenticated using ((select auth.uid()) = user_id);

-- Nadie los crea desde la web; solo se puede cambiar "leído".
revoke insert, update on public.notifications from anon, authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Solicitudes de amistad: recibida, aceptada (y se limpia si la cancelan o rechazan).
create or replace function public.notify_friendship()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.notifications (user_id, kind, actor_id) values (new.addressee, 'friend_request', new.requester);
  elsif tg_op = 'UPDATE' then
    if old.status = 'pending' and new.status = 'accepted' then
      delete from public.notifications where user_id = new.addressee and actor_id = new.requester and kind = 'friend_request';
      insert into public.notifications (user_id, kind, actor_id) values (new.requester, 'friend_accepted', new.addressee);
    end if;
  elsif tg_op = 'DELETE' then
    delete from public.notifications where user_id = old.addressee and actor_id = old.requester and kind = 'friend_request';
  end if;
  return null;
end $$;
drop trigger if exists friendships_notify on public.friendships;
create trigger friendships_notify after insert or update or delete on public.friendships
  for each row execute function public.notify_friendship();

-- Un amigo guarda una zapatilla que tú también tienes o quieres.
create or replace function public.notify_same_shoe()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.list is not distinct from old.list then
    return null;
  end if;
  insert into public.notifications (user_id, kind, actor_id, shoe_id, detail)
  select distinct r.user_id, 'same_shoe', new.user_id, new.shoe_id, new.list
  from public.records r
  join public.friendships f on f.status = 'accepted'
    and ((f.requester = new.user_id and f.addressee = r.user_id) or (f.addressee = new.user_id and f.requester = r.user_id))
  where r.shoe_id = new.shoe_id and r.user_id <> new.user_id
  on conflict do nothing;
  return null;
end $$;
drop trigger if exists records_notify_same_shoe on public.records;
create trigger records_notify_same_shoe after insert or update of list on public.records
  for each row execute function public.notify_same_shoe();

-- Tu propuesta se aprueba o se rechaza.
create or replace function public.notify_suggestion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status
     and (new.status = 'approved' or (old.status = 'pending' and new.status = 'rejected')) then
    insert into public.notifications (user_id, kind, suggestion_id, detail)
    values (new.user_id, case when new.status = 'approved' then 'proposal_approved' else 'proposal_rejected' end,
            new.id, new.brand || ' ' || new.model);
  end if;
  return null;
end $$;
drop trigger if exists suggestions_notify on public.sneaker_suggestions;
create trigger suggestions_notify after update of status on public.sneaker_suggestions
  for each row execute function public.notify_suggestion();

revoke all on function public.notify_friendship() from public, anon, authenticated;
revoke all on function public.notify_same_shoe() from public, anon, authenticated;
revoke all on function public.notify_suggestion() from public, anon, authenticated;


-- ════════════════════════════════════════════════════════════════════
--  Ampliación (v5): colecciones con color y portada, y "me gusta"
--  Solo AÑADE cosas: las carpetas que ya existen se quedan igual (azul, con
--  el símbolo de zapatilla) y no se borra nada.
-- ════════════════════════════════════════════════════════════════════

-- ─── Color del título y portada de cada colección ───────────────────
alter table public.folders add column if not exists color text not null default 'blue';
alter table public.folders add column if not exists cover_kind text not null default 'icon';
alter table public.folders add column if not exists cover_value text not null default 'sneaker';
alter table public.folders drop constraint if exists folders_color_ok;
alter table public.folders add constraint folders_color_ok
  check (color in ('blue', 'red', 'green', 'orange', 'purple', 'pink', 'teal', 'ink'));
alter table public.folders drop constraint if exists folders_cover_kind_ok;
alter table public.folders add constraint folders_cover_kind_ok check (cover_kind in ('icon', 'shoe', 'photo'));
alter table public.folders drop constraint if exists folders_cover_value_len;
alter table public.folders add constraint folders_cover_value_len check (char_length(cover_value) between 1 and 500);

-- Fotos de portada: carpeta pública "covers"; cada persona solo toca la suya (covers/<su id>/...). Máx. 2 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('covers', 'covers', true, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Ver mis portadas" on storage.objects;
create policy "Ver mis portadas" on storage.objects
  for select to authenticated
  using (bucket_id = 'covers' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Subir mi portada" on storage.objects;
create policy "Subir mi portada" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'covers' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Borrar mi portada" on storage.objects;
create policy "Borrar mi portada" on storage.objects
  for delete to authenticated
  using (bucket_id = 'covers' and (storage.foldername(name))[1] = (select auth.uid())::text);


-- ─── "Me gusta" en las colecciones de tus amigos ────────────────────
create table if not exists public.folder_likes (
  folder_id  uuid not null references public.folders (id) on delete cascade,
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (folder_id, user_id)
);
create index if not exists folder_likes_user_idx on public.folder_likes (user_id, created_at desc);

-- Solo se puede dar "me gusta" a colecciones de tus amigos (y no a las tuyas).
create or replace function public.can_like_folder(p_folder uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.folders f
    where f.id = p_folder and f.user_id <> (select auth.uid())
      and public.are_friends((select auth.uid()), f.user_id)
  );
$$;
revoke all on function public.can_like_folder(uuid) from public, anon;
grant execute on function public.can_like_folder(uuid) to authenticated;

alter table public.folder_likes enable row level security;

drop policy if exists "Ver mis me gusta y los de mis colecciones" on public.folder_likes;
create policy "Ver mis me gusta y los de mis colecciones" on public.folder_likes
  for select to authenticated
  using ((select auth.uid()) = user_id
         or exists (select 1 from public.folders f where f.id = folder_id and f.user_id = (select auth.uid())));

drop policy if exists "Dar me gusta a una colección de un amigo" on public.folder_likes;
create policy "Dar me gusta a una colección de un amigo" on public.folder_likes
  for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.can_like_folder(folder_id)));

drop policy if exists "Quitar mi me gusta" on public.folder_likes;
create policy "Quitar mi me gusta" on public.folder_likes
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke update on public.folder_likes from anon, authenticated;

-- Cuántos "me gusta" tiene cada colección de alguien (público) y si el tuyo está.
create or replace function public.get_folder_likes(p_user uuid)
returns table (folder_id uuid, likes integer, liked_by_me boolean)
language sql stable security definer set search_path = '' as $$
  select f.id, count(l.user_id)::int, coalesce(bool_or(l.user_id = (select auth.uid())), false)
  from public.folders f
  left join public.folder_likes l on l.folder_id = f.id
  where f.user_id = p_user
  group by f.id;
$$;
revoke all on function public.get_folder_likes(uuid) from public;
grant execute on function public.get_folder_likes(uuid) to anon, authenticated;

-- "Colecciones que te han gustado": de quién son, su portada y cuántas zapatillas tienen.
create or replace function public.get_liked_collections()
returns table (folder_id uuid, name text, color text, cover_kind text, cover_value text,
               owner_id uuid, username text, display_name text, avatar_url text, shoes integer, liked_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select f.id, f.name, f.color, f.cover_kind, f.cover_value,
         p.id, p.username, p.display_name, p.avatar_url,
         (select count(*) from public.records r where r.folder_id = f.id)::int,
         l.created_at
  from public.folder_likes l
  join public.folders f on f.id = l.folder_id
  join public.profiles p on p.id = f.user_id
  where l.user_id = (select auth.uid())
  order by l.created_at desc;
$$;
revoke all on function public.get_liked_collections() from public, anon;
grant execute on function public.get_liked_collections() to authenticated;


-- ─── Aviso: "le ha gustado tu colección" ────────────────────────────
alter table public.notifications add column if not exists folder_id uuid references public.folders (id) on delete cascade;
alter table public.notifications drop constraint if exists notifications_kind_ok;
alter table public.notifications add constraint notifications_kind_ok
  check (kind in ('friend_request', 'friend_accepted', 'same_shoe', 'proposal_approved', 'proposal_rejected', 'collection_like'));
create unique index if not exists notifications_like_once on public.notifications (user_id, actor_id, folder_id) where kind = 'collection_like';

create or replace function public.notify_folder_like()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.notifications (user_id, kind, actor_id, folder_id, detail)
    select f.user_id, 'collection_like', new.user_id, f.id, f.name
    from public.folders f where f.id = new.folder_id
    on conflict do nothing;
  elsif tg_op = 'DELETE' then
    delete from public.notifications
    where kind = 'collection_like' and actor_id = old.user_id and folder_id = old.folder_id;
  end if;
  return null;
end $$;
drop trigger if exists folder_likes_notify on public.folder_likes;
create trigger folder_likes_notify after insert or delete on public.folder_likes
  for each row execute function public.notify_folder_like();
revoke all on function public.notify_folder_like() from public, anon, authenticated;
