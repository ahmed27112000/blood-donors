-- متبرعين بالدم — قاعدة بيانات Supabase
-- الصق الملف ده كله في Supabase: SQL Editor ثم New query ثم Run
-- الحماية: RLS مفعّلة ومفيش أي سياسات عامة، يعني محدش يقدر يوصل للجداول
-- من المتصفح. السيرفر بس (بمفتاح service_role اللي في متغيرات Render) هو اللي يوصل،
-- وهو اللي بيخفي أرقام المتبرعين لحد القبول.

create extension if not exists pgcrypto;

create table if not exists public.donors (
  id uuid primary key default gen_random_uuid(),
  owner_token_hash text not null unique,
  name text not null check (char_length(name) between 2 and 80),
  blood_type text not null check (blood_type in ('O-','O+','A-','A+','B-','B+','AB-','AB+')),
  area text not null check (char_length(area) between 2 and 120),
  phone text not null check (phone ~ '^01[0125][0-9]{8}$'),
  last_donation date check (last_donation is null or last_donation <= current_date),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.requests (
  id uuid primary key default gen_random_uuid(),
  owner_token_hash text not null,
  blood_type text not null check (blood_type in ('O-','O+','A-','A+','B-','B+','AB-','AB+')),
  hospital text not null check (char_length(hospital) between 2 and 160),
  bags int not null check (bags between 1 and 20),
  contact_phone text not null check (contact_phone ~ '^01[0125][0-9]{8}$'),
  status text not null default 'searching'
    check (status in ('searching','found','completed','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.responses (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.requests(id) on delete cascade,
  donor_id uuid not null references public.donors(id) on delete cascade,
  status text not null check (status in ('accepted','declined','withdrawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (request_id, donor_id)
);

create index if not exists idx_donors_blood on public.donors (blood_type);
create index if not exists idx_requests_status on public.requests (status, created_at desc);
create index if not exists idx_requests_owner on public.requests (owner_token_hash);
create index if not exists idx_responses_request on public.responses (request_id);

alter table public.donors enable row level security;
alter table public.requests enable row level security;
alter table public.responses enable row level security;
-- قصدًا مفيش create policy: الوصول العام مقفول تمامًا، والسيرفر بيعدي بـ service_role.

grant all on public.donors, public.requests, public.responses to service_role;
grant usage, select on all sequences in schema public to service_role;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_token_hash text not null,
  endpoint text not null unique,
  subscription jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null
);
alter table public.push_subscriptions enable row level security;
alter table public.app_settings enable row level security;
grant all on public.push_subscriptions, public.app_settings to service_role;

-- نسخ احتياطية مشفرة من برنامج محل الملابس (الكاشير) — الحمولة مشفرة عند
-- المحل بكلمة سره، والجدول بيخزنها base64 زي ما وصلت. آخر 7 نسخ لكل محل.
create table if not exists public.shop_backups (
  id uuid primary key default gen_random_uuid(),
  shop_id text not null check (char_length(shop_id) between 8 and 64),
  shop_name text not null default '' check (char_length(shop_name) <= 120),
  day date not null,
  payload text not null,
  created_at timestamptz not null default now(),
  unique (shop_id, day)
);
create index if not exists idx_shop_backups_shop on public.shop_backups (shop_id, created_at desc);
alter table public.shop_backups enable row level security;
grant all on public.shop_backups to service_role;
