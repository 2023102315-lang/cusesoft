-- ============================================================================
-- CuseSoft Store · Esquema de base de datos para Supabase (PostgreSQL)
-- Script idempotente: se puede ejecutar múltiples veces de forma segura.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Función auxiliar para actualizar updated_at automáticamente
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 1. Usuarios (public.users)
-- ----------------------------------------------------------------------------
create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(btrim(email))),
  name text not null,
  last_name text not null default '',
  birth_year integer check (birth_year is null or (birth_year >= 1900 and birth_year <= 2100)),
  avatar text,
  provider text not null default 'email' check (provider in ('email', 'google')),
  google_sub text unique,
  password_hash text,
  role text not null default 'customer' check (role in ('customer', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 2. Códigos OTP temporales (public.otps)
-- ----------------------------------------------------------------------------
create table if not exists public.otps (
  email text primary key check (email = lower(btrim(email))),
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0),
  last_sent_at timestamptz not null default now(),
  window_start timestamptz not null default now(),
  sent_count integer not null default 1 check (sent_count >= 0),
  mode text not null check (mode in ('login', 'signup')),
  profile jsonb,
  created_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 3. Catálogo de productos digitales (public.products)
-- ----------------------------------------------------------------------------
create table if not exists public.products (
  id text primary key,
  name text not null,
  category text not null,
  tagline text not null default '',
  description text not null default '',
  price numeric(10, 2) not null check (price > 0),
  compare_at numeric(10, 2) check (compare_at is null or compare_at > 0),
  cover text not null default '/assets/covers/freelance-os.svg',
  cover_path text,
  accent text not null default '#8b5cf6',
  includes jsonb not null default '[]'::jsonb,
  rating numeric(3, 2) not null default 5.0 check (rating >= 0 and rating <= 5),
  reviews integer not null default 0 check (reviews >= 0),
  sales integer not null default 0 check (sales >= 0),
  badge text,
  file_type text not null default 'PDF',
  file_name text not null,
  tutorial_url text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 4. Pedidos / órdenes de compra (public.orders)
-- ----------------------------------------------------------------------------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  user_id uuid not null references public.users(id) on delete restrict,
  total numeric(10, 2) not null check (total >= 0),
  status text not null default 'pending' check (status in ('pending', 'verifying', 'paid', 'expired')),
  qr_payload text not null default '',
  operation_code text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  paid_at timestamptz,
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 5. Ítems de cada pedido (public.order_items)
-- ----------------------------------------------------------------------------
create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id text references public.products(id) on delete set null,
  product_name text not null,
  price numeric(10, 2) not null check (price >= 0),
  created_at timestamptz not null default now(),
  unique (order_id, product_id)
);

-- ----------------------------------------------------------------------------
-- 6. Configuración de la tienda (public.store_settings - singleton id = 1)
-- ----------------------------------------------------------------------------
create table if not exists public.store_settings (
  id integer primary key default 1 check (id = 1),
  store_name text not null default 'CuseSoft',
  support_email text not null default 'soporte@cusesoft.com',
  require_manual_approval boolean not null default false,
  yape_name text not null default 'CuseSoft Store',
  yape_phone text not null default '999 999 999',
  yape_qr_image text not null default '',
  featured_ids jsonb not null default '["freelance-os","react-desde-cero"]'::jsonb,
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- Índices de consulta e integridad
-- ----------------------------------------------------------------------------
create index if not exists idx_orders_user_id_created_at
  on public.orders (user_id, created_at desc);

create index if not exists idx_orders_status_created_at
  on public.orders (status, created_at desc);

create unique index if not exists idx_orders_unique_active_operation_code
  on public.orders (operation_code)
  where operation_code is not null and status in ('paid', 'verifying');

create index if not exists idx_order_items_order_id
  on public.order_items (order_id);

create index if not exists idx_order_items_product_id
  on public.order_items (product_id);

create index if not exists idx_products_category
  on public.products (category);

create index if not exists idx_otps_expires_at
  on public.otps (expires_at);

-- ----------------------------------------------------------------------------
-- Triggers de updated_at
-- ----------------------------------------------------------------------------
drop trigger if exists trg_users_updated_at on public.users;
create trigger trg_users_updated_at
  before update on public.users
  for each row execute function public.set_updated_at();

drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

drop trigger if exists trg_orders_updated_at on public.orders;
create trigger trg_orders_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

drop trigger if exists trg_store_settings_updated_at on public.store_settings;
create trigger trg_store_settings_updated_at
  before update on public.store_settings
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Seguridad (Row Level Security + permisos exclusivos para service_role)
-- ----------------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.otps enable row level security;
alter table public.products enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.store_settings enable row level security;

revoke all on table
  public.users,
  public.otps,
  public.products,
  public.orders,
  public.order_items,
  public.store_settings
from anon, authenticated;

grant usage on schema public to service_role;

grant all privileges on table
  public.users,
  public.otps,
  public.products,
  public.orders,
  public.order_items,
  public.store_settings
to service_role;

notify pgrst, 'reload schema';
