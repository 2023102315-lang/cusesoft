-- Run in Supabase SQL Editor before deploying the verified email signup/reset flow.
create table if not exists public.email_challenges (
  id uuid primary key,
  email text not null,
  purpose text not null check (purpose in ('signup', 'reset')),
  code_hash text not null,
  profile jsonb,
  attempts integer not null default 0,
  consumed boolean not null default false,
  expires_at bigint not null,
  resend_at bigint not null,
  window_start bigint not null,
  sent_count integer not null,
  unique (email, purpose)
);
alter table public.email_challenges enable row level security;
revoke all on public.email_challenges from public, anon, authenticated;
grant select, insert, update, delete on public.email_challenges to service_role;
notify pgrst, 'reload schema';
