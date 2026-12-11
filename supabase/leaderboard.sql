-- =====================================================================
-- Paper Land: Egypt Conquest — Hardened Leaderboard Schema & RPC
-- Safe for direct execution in Supabase SQL Editor (idempotent).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

create table if not exists public.leaderboard_players (
  profile_id uuid primary key,
  public_nickname text not null,
  color_id text not null,
  avatar_shape text not null,
  total_score integer not null check (total_score >= 0),
  completed_govs integer not null check (completed_govs between 0 and 27),
  conquered_centers integer not null check (conquered_centers between 0 and 245),
  total_stars integer not null check (total_stars between 0 and 84),
  full_egypt_completed boolean not null default false,
  full_egypt_capitals integer not null check (full_egypt_capitals between 0 and 27),
  total_attempts integer not null check (total_attempts >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.leaderboard_secrets (
  profile_id uuid primary key references public.leaderboard_players(profile_id) on delete cascade,
  write_token_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.leaderboard_daily (
  day_date date not null,
  profile_id uuid not null references public.leaderboard_players(profile_id) on delete cascade,
  daily_score integer not null check (daily_score >= 0),
  daily_govs integer not null check (daily_govs between 0 and 27),
  daily_centers integer not null check (daily_centers between 0 and 245),
  daily_stars integer not null check (daily_stars between 0 and 84),
  daily_attempts integer not null check (daily_attempts >= 0),
  updated_at timestamptz not null default now(),
  primary key (day_date, profile_id)
);

-- ---------------------------------------------------------------------
-- 2. Leaderboard & Anti-Abuse Indexes
-- ---------------------------------------------------------------------

create index if not exists idx_leaderboard_players_rank
  on public.leaderboard_players (
    total_score desc,
    completed_govs desc,
    conquered_centers desc,
    total_attempts asc
  );

create index if not exists idx_leaderboard_daily_rank
  on public.leaderboard_daily (
    day_date desc,
    daily_score desc,
    daily_govs desc,
    daily_centers desc,
    daily_attempts asc
  );

create index if not exists idx_leaderboard_secrets_created_at
  on public.leaderboard_secrets (created_at desc);

-- ---------------------------------------------------------------------
-- 3. Strict Row-Level Security (RLS)
-- ---------------------------------------------------------------------

alter table public.leaderboard_players enable row level security;
alter table public.leaderboard_secrets enable row level security;
alter table public.leaderboard_daily enable row level security;

-- Lock down secrets table completely from client roles
revoke all on table public.leaderboard_secrets from public, anon, authenticated;

-- Allow read-only SELECT on leaderboard tables; disallow all direct writes
revoke insert, update, delete on table public.leaderboard_players from public, anon, authenticated;
revoke insert, update, delete on table public.leaderboard_daily from public, anon, authenticated;
grant select on table public.leaderboard_players to anon, authenticated;
grant select on table public.leaderboard_daily to anon, authenticated;

drop policy if exists leaderboard_players_public_select on public.leaderboard_players;
create policy leaderboard_players_public_select
  on public.leaderboard_players
  for select
  to anon, authenticated
  using (true);

drop policy if exists leaderboard_daily_public_select on public.leaderboard_daily;
create policy leaderboard_daily_public_select
  on public.leaderboard_daily
  for select
  to anon, authenticated
  using (true);

-- ---------------------------------------------------------------------
-- 4. Hardened Score Submission RPC (SECURITY DEFINER)
-- ---------------------------------------------------------------------

create or replace function public.submit_leaderboard_score(
  p_profile_id uuid,
  p_write_token text,
  p_public_nickname text,
  p_color_id text,
  p_avatar_shape text,
  p_completed_govs integer,
  p_conquered_centers integer,
  p_total_stars integer,
  p_full_egypt_completed boolean,
  p_full_egypt_capitals integer,
  p_total_attempts integer,
  p_daily_govs integer,
  p_daily_centers integer,
  p_daily_stars integer,
  p_daily_attempts integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_allowed_bases text[] := array[
    'صقر الدلتا',
    'نجم الصعيد',
    'بطل النيل',
    'فارس الواحة',
    'شمس القاهرة',
    'أسد الإسكندرية',
    'نسر سيناء',
    'برق القناة',
    'قمر النوبة',
    'سهم الصحراء',
    'موج المتوسط',
    'مرجان البحر الأحمر',
    'نسيم الفيوم',
    'جوهرة أسوان',
    'تاج الأقصر',
    'شعاع الجيزة',
    'ربيع القليوبية',
    'فجر بورسعيد',
    'نسر السويس',
    'درع دمياط',
    'زهرة المنصورة',
    'لؤلؤة رشيد',
    'شهاب طنطا',
    'عصفور الزقازيق',
    'غزال مطروح',
    'فهد الوادي',
    'نور المنيا',
    'بدر أسيوط',
    'سند سوهاج',
    'رعد قنا',
    'نورس العريش',
    'مجد طابا',
    'صفاء سيوة',
    'ربان النهر',
    'كوكب الشرق',
    'نجم الفراعنة',
    'بطل الأهرام',
    'حارس المعبد',
    'قائد الألوان',
    'رسام الخريطة'
  ];
  v_allowed_colors text[] := array[
    'red', 'yellow', 'green', 'blue', 'orange', 'pink', 'cyan', 'purple', 'black', 'gray'
  ];
  v_allowed_shapes text[] := array[
    'rounded_square', 'circle', 'hexagon', 'diamond', 'star_badge', 'pill'
  ];
  v_match text[];
  v_clean_nickname text;
  v_hash text;
  v_total_score integer;
  v_daily_score integer;
  v_existing public.leaderboard_players%rowtype;
  v_secret public.leaderboard_secrets%rowtype;
  v_recent_new_count integer;
  v_allowed_gov_delta integer;
  v_day_date date;
begin
  if p_profile_id is null then
    raise exception 'invalid_profile_id';
  end if;

  if p_write_token is null or char_length(p_write_token) < 16 then
    raise exception 'invalid_write_token';
  end if;

  if p_public_nickname is null then
    raise exception 'invalid_public_nickname';
  end if;

  v_clean_nickname := btrim(p_public_nickname);
  v_match := regexp_match(v_clean_nickname, '^(.+) #([1-9][0-9])$');
  if v_match is null or not (v_match[1] = any(v_allowed_bases)) then
    raise exception 'invalid_public_nickname';
  end if;

  if p_color_id is null or not (p_color_id = any(v_allowed_colors)) then
    raise exception 'invalid_avatar_config';
  end if;

  if p_avatar_shape is null or not (p_avatar_shape = any(v_allowed_shapes)) then
    raise exception 'invalid_avatar_config';
  end if;

  -- Strict domain bounds (reject rather than silently clamping)
  if p_completed_govs is null or p_completed_govs < 0 or p_completed_govs > 27 then
    raise exception 'invalid_progress_stats';
  end if;
  if p_conquered_centers is null or p_conquered_centers < 0 or p_conquered_centers > 245 then
    raise exception 'invalid_progress_stats';
  end if;
  if p_total_stars is null or p_total_stars < 0 or p_total_stars > 84 then
    raise exception 'invalid_progress_stats';
  end if;
  if p_full_egypt_capitals is null or p_full_egypt_capitals < 0 or p_full_egypt_capitals > 27 then
    raise exception 'invalid_progress_stats';
  end if;
  if p_total_attempts is null or p_total_attempts < 0 then
    raise exception 'invalid_progress_stats';
  end if;
  if p_daily_govs is null or p_daily_govs < 0
     or p_daily_centers is null or p_daily_centers < 0
     or p_daily_stars is null or p_daily_stars < 0
     or p_daily_attempts is null or p_daily_attempts < 0 then
    raise exception 'invalid_daily_stats';
  end if;

  -- Strict mathematical consistency checks
  if p_full_egypt_completed and p_full_egypt_capitals <> 27 then
    raise exception 'inconsistent_full_egypt_capitals';
  end if;

  if p_total_stars > p_completed_govs * 3 + (case when p_full_egypt_completed then 3 else 0 end) then
    raise exception 'inconsistent_stars_total';
  end if;

  if p_conquered_centers < p_completed_govs then
    raise exception 'inconsistent_centers_total';
  end if;

  if p_total_attempts < p_completed_govs + (case when p_full_egypt_completed then 1 else 0 end) then
    raise exception 'inconsistent_attempts_total';
  end if;

  if p_daily_govs > p_completed_govs
     or p_daily_centers > p_conquered_centers
     or p_daily_stars > p_total_stars
     or p_daily_attempts > p_total_attempts
     or p_daily_stars > p_daily_govs * 3 + 3 then
    raise exception 'inconsistent_daily_stats';
  end if;

  v_hash := encode(extensions.digest(convert_to(p_write_token, 'UTF8'), 'sha256'), 'hex');

  -- Authoritative server-side score calculation matching src/core/game/scoring.ts
  v_total_score :=
    p_completed_govs * 100
    + p_conquered_centers * 10
    + p_total_stars * 25
    + (case when p_full_egypt_completed then 500 else 0 end)
    + p_full_egypt_capitals * 10;

  v_daily_score :=
    p_daily_govs * 100
    + p_daily_centers * 10
    + p_daily_stars * 25;

  select *
    into v_existing
    from public.leaderboard_players
   where profile_id = p_profile_id
   for update;

  if not found then
    select count(*)
      into v_recent_new_count
      from public.leaderboard_secrets
     where created_at >= now() - interval '1 hour';

    if v_recent_new_count >= 50 then
      raise exception 'global_profile_rate_limit';
    end if;

    insert into public.leaderboard_players (
      profile_id,
      public_nickname,
      color_id,
      avatar_shape,
      total_score,
      completed_govs,
      conquered_centers,
      total_stars,
      full_egypt_completed,
      full_egypt_capitals,
      total_attempts
    ) values (
      p_profile_id,
      v_clean_nickname,
      p_color_id,
      p_avatar_shape,
      v_total_score,
      p_completed_govs,
      p_conquered_centers,
      p_total_stars,
      p_full_egypt_completed,
      p_full_egypt_capitals,
      p_total_attempts
    );

    insert into public.leaderboard_secrets (
      profile_id,
      write_token_hash
    ) values (
      p_profile_id,
      v_hash
    );
  else
    select *
      into v_secret
      from public.leaderboard_secrets
     where profile_id = p_profile_id
     for update;

    if not found or v_secret.write_token_hash <> v_hash then
      raise exception 'unauthorized_profile_token';
    end if;

    -- Strict monotonicity on cumulative progress
    if p_completed_govs < v_existing.completed_govs
       or p_conquered_centers < v_existing.conquered_centers
       or p_total_stars < v_existing.total_stars
       or p_full_egypt_capitals < v_existing.full_egypt_capitals
       or p_total_attempts < v_existing.total_attempts
       or (v_existing.full_egypt_completed and not p_full_egypt_completed) then
      raise exception 'non_monotonic_progress';
    end if;

    -- Offline-aware hourly governorate rate limit
    v_allowed_gov_delta := least(
      27,
      greatest(
        4,
        (ceil(greatest(0::double precision, extract(epoch from (now() - v_existing.updated_at))) / 3600.0))::integer * 4
      )
    );

    if (p_completed_govs - v_existing.completed_govs) > v_allowed_gov_delta then
      raise exception 'gov_rate_limit_exceeded';
    end if;

    update public.leaderboard_players
       set public_nickname = v_clean_nickname,
           color_id = p_color_id,
           avatar_shape = p_avatar_shape,
           total_score = v_total_score,
           completed_govs = p_completed_govs,
           conquered_centers = p_conquered_centers,
           total_stars = p_total_stars,
           full_egypt_completed = p_full_egypt_completed,
           full_egypt_capitals = p_full_egypt_capitals,
           total_attempts = p_total_attempts,
           updated_at = now()
     where profile_id = p_profile_id;
  end if;

  v_day_date := (now() at time zone 'Africa/Cairo')::date;

  if v_daily_score > 0 or p_daily_attempts > 0 then
    insert into public.leaderboard_daily (
      day_date,
      profile_id,
      daily_score,
      daily_govs,
      daily_centers,
      daily_stars,
      daily_attempts,
      updated_at
    ) values (
      v_day_date,
      p_profile_id,
      v_daily_score,
      p_daily_govs,
      p_daily_centers,
      p_daily_stars,
      p_daily_attempts,
      now()
    )
    on conflict (day_date, profile_id) do update
      set daily_govs = greatest(public.leaderboard_daily.daily_govs, excluded.daily_govs),
          daily_centers = greatest(public.leaderboard_daily.daily_centers, excluded.daily_centers),
          daily_stars = greatest(public.leaderboard_daily.daily_stars, excluded.daily_stars),
          daily_attempts = greatest(public.leaderboard_daily.daily_attempts, excluded.daily_attempts),
          daily_score = (
            greatest(public.leaderboard_daily.daily_govs, excluded.daily_govs) * 100
            + greatest(public.leaderboard_daily.daily_centers, excluded.daily_centers) * 10
            + greatest(public.leaderboard_daily.daily_stars, excluded.daily_stars) * 25
          ),
          updated_at = now();
  end if;

  return jsonb_build_object(
    'ok', true,
    'total_score', v_total_score,
    'daily_score', v_daily_score,
    'day_date', v_day_date
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Hardened Profile Delete RPC (Idempotent + Token-Authenticated)
-- ---------------------------------------------------------------------

create or replace function public.delete_leaderboard_profile(
  p_profile_id uuid,
  p_write_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_secret public.leaderboard_secrets%rowtype;
begin
  if p_profile_id is null then
    raise exception 'invalid_profile_id';
  end if;

  if p_write_token is null or char_length(p_write_token) < 16 then
    raise exception 'invalid_write_token';
  end if;

  select *
    into v_secret
    from public.leaderboard_secrets
   where profile_id = p_profile_id
   for update;

  if not found then
    return jsonb_build_object(
      'ok', true,
      'deleted', false,
      'reason', 'not_found'
    );
  end if;

  v_hash := encode(extensions.digest(convert_to(p_write_token, 'UTF8'), 'sha256'), 'hex');
  if v_secret.write_token_hash <> v_hash then
    raise exception 'unauthorized_profile_token';
  end if;

  delete from public.leaderboard_players
   where profile_id = p_profile_id;

  return jsonb_build_object(
    'ok', true,
    'deleted', true
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Explicit Function Execution Privileges
-- ---------------------------------------------------------------------

revoke all on function public.submit_leaderboard_score(
  uuid, text, text, text, text,
  integer, integer, integer, boolean, integer, integer,
  integer, integer, integer, integer
) from public;

grant execute on function public.submit_leaderboard_score(
  uuid, text, text, text, text,
  integer, integer, integer, boolean, integer, integer,
  integer, integer, integer, integer
) to anon, authenticated;

revoke all on function public.delete_leaderboard_profile(uuid, text) from public;
grant execute on function public.delete_leaderboard_profile(uuid, text) to anon, authenticated;
