-- Rug Visualizer — Supabase schema
-- Storage bucket for room layers, rugs, placements + lightweight metadata tables.
-- Run with:  supabase db push    (or paste into the SQL editor)

-- ---------- Storage bucket ----------
insert into storage.buckets (id, name, public)
values ('rug-visualizer', 'rug-visualizer', true)
on conflict (id) do nothing;

-- DEV policies: anon can read + write this bucket only.
-- NOTE: tighten before production (scope to authenticated users / per-room ownership).
drop policy if exists "rugviz read" on storage.objects;
create policy "rugviz read" on storage.objects
  for select using (bucket_id = 'rug-visualizer');

drop policy if exists "rugviz insert" on storage.objects;
create policy "rugviz insert" on storage.objects
  for insert with check (bucket_id = 'rug-visualizer');

drop policy if exists "rugviz update" on storage.objects;
create policy "rugviz update" on storage.objects
  for update using (bucket_id = 'rug-visualizer');

drop policy if exists "rugviz delete" on storage.objects;
create policy "rugviz delete" on storage.objects
  for delete using (bucket_id = 'rug-visualizer');

-- ---------- Metadata tables ----------
-- A "room" = one uploaded photo and its decomposed layers (stored under rooms/<id>/ in the bucket).
create table if not exists rugviz_rooms (
  id          uuid primary key default gen_random_uuid(),
  name        text,
  storage_prefix text not null,          -- e.g. rooms/<id>/
  scene       jsonb,                     -- vanishing points, lighting, furniture bboxes
  created_at  timestamptz not null default now()
);

-- A "placement" = one saved rug position for a room (corners + optional baked shadow path).
create table if not exists rugviz_placements (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references rugviz_rooms(id) on delete cascade,
  corners     jsonb not null,            -- {TL,TR,BR,BL} normalized + flip
  shadow_path text,                      -- storage path of shadow_multiply.png
  created_at  timestamptz not null default now()
);

alter table rugviz_rooms      enable row level security;
alter table rugviz_placements enable row level security;

-- DEV policies: anon full access. Tighten before production.
drop policy if exists "rooms anon all" on rugviz_rooms;
create policy "rooms anon all" on rugviz_rooms for all using (true) with check (true);

drop policy if exists "placements anon all" on rugviz_placements;
create policy "placements anon all" on rugviz_placements for all using (true) with check (true);
