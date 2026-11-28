-- ============================================================================
-- CuseSoft Store · Migración: portadas de productos en Supabase Storage
-- Script idempotente: se puede ejecutar múltiples veces de forma segura.
-- ============================================================================

-- 1. Columna para guardar la ruta del objeto en Storage junto a la URL pública
alter table public.products
  add column if not exists cover_path text;

-- 2. Bucket exclusivo y público para lectura de portadas (máx. 5 MB, JPEG/PNG/WebP)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-covers',
  'product-covers',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 3. Política RLS de solo lectura pública limitada a este bucket
--    (las escrituras/eliminaciones se realizan únicamente desde el backend con secret key)
drop policy if exists "Public read product covers" on storage.objects;
create policy "Public read product covers"
  on storage.objects
  for select
  to public
  using (bucket_id = 'product-covers');

notify pgrst, 'reload schema';
