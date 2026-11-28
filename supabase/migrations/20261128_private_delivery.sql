-- Archivos de productos y comprobantes privados. Ejecutar después de schema.sql.
alter table public.products add column if not exists file_path text;
alter table public.products add column if not exists file_size bigint;
alter table public.orders add column if not exists items_snapshot jsonb;
alter table public.orders add column if not exists receipt_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('product-files', 'product-files', false, 52428800, null),
  ('payment-receipts', 'payment-receipts', false, 5242880,
   array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- No crear políticas de lectura/escritura públicas para estos buckets.
-- El backend autoriza la compra o sesión antes de emitir URLs firmadas.
notify pgrst, 'reload schema';
