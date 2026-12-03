-- Phase 38: "Spot the original" — registered players' scores, streaks and rounds.
--
-- FOR REVIEW. Not applied to production. Isolated from everything else: two new tables and four functions, all
-- prefixed game_. No existing table, policy, grant or record is modified.
--
-- Security model:
--  * Answers live only in the server's question bank. A round stores which option (0/1) is correct for THAT round,
--    so neither table may ever be readable by browsers: RLS is on with no policies, and anon/authenticated have no
--    privileges at all.
--  * Scores can only change through public.game_submit_answer (security definer). Even the service role (the app
--    server) has no INSERT/UPDATE/DELETE on the tables, so a bug elsewhere in the app cannot write points directly.
--  * Every round is answered at most once (row lock + status), so double submissions and replays never add points.
--    Issuing a new round supersedes the player's previous open round, so refreshing or a stale tab can't score.
--  * Points, bonus and streaks are computed here from the stored round, never taken from the client.
--  * Scoring (mirrors src/lib/game/scoring.ts): +10 correct, 0 incorrect, +20 bonus on every 5th consecutive
--    correct answer, an incorrect answer resets the run. Daily streak = consecutive Africa/Lagos days with at least
--    one answered round (kept separate from the run).

create table public.game_players (
  user_id uuid primary key references auth.users (id) on delete cascade,
  points integer not null default 0 check (points >= 0),
  current_run integer not null default 0 check (current_run >= 0),
  best_run integer not null default 0 check (best_run >= 0),
  daily_streak integer not null default 0 check (daily_streak >= 0),
  last_played_on date,
  rounds_played integer not null default 0 check (rounds_played >= 0),
  correct_answers integer not null default 0 check (correct_answers >= 0),
  -- When the current points total was reached: earlier wins a tie on the leaderboard.
  points_reached_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index game_players_leaderboard on public.game_players (points desc, points_reached_at asc, user_id asc) where points > 0;

create table public.game_rounds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  question_id text not null check (question_id ~ '^[a-z0-9-]{1,64}$'),
  correct_option smallint not null check (correct_option in (0, 1)),
  status text not null default 'open' check (status in ('open', 'answered', 'superseded')),
  chosen_option smallint check (chosen_option in (0, 1)),
  is_correct boolean,
  points_awarded integer check (points_awarded >= 0),
  bonus_awarded integer check (bonus_awarded >= 0),
  issued_at timestamptz not null default now(),
  answered_at timestamptz,
  check ((status = 'answered') = (answered_at is not null and chosen_option is not null and is_correct is not null))
);
create unique index game_rounds_one_open on public.game_rounds (user_id) where status = 'open';
create index game_rounds_user_recent on public.game_rounds (user_id, issued_at desc);

alter table public.game_players enable row level security;
alter table public.game_rounds enable row level security;
-- No policies: nothing is visible to anon/authenticated even if a grant were added later.
revoke all on table public.game_players, public.game_rounds from public, anon, authenticated, service_role;
grant select on table public.game_players, public.game_rounds to service_role;

-- Starts a round: supersedes the player's open round (it can no longer score) and records the correct option.
create or replace function public.game_issue_round(p_user uuid, p_question text, p_correct smallint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare rid uuid;
begin
  if p_user is null or p_question is null or p_correct is null or p_correct not in (0, 1) then
    raise exception 'game_invalid_round';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('game:' || p_user::text, 0));
  update public.game_rounds set status = 'superseded' where user_id = p_user and status = 'open';
  insert into public.game_rounds (user_id, question_id, correct_option) values (p_user, p_question, p_correct) returning id into rid;
  return rid;
end $$;

-- Answers a round once. status: ok | duplicate (already answered: stored result, nothing added) | stale | expired | not_found
create or replace function public.game_submit_answer(p_user uuid, p_round uuid, p_choice smallint)
returns table (status text, question_id text, is_correct boolean, correct_option smallint, chosen_option smallint,
               points_awarded integer, bonus_awarded integer, points integer, current_run integer, best_run integer,
               daily_streak integer, last_played_on date, rounds_played integer, correct_answers integer)
language plpgsql security definer set search_path = '' as $$
declare r public.game_rounds%rowtype;
        p public.game_players%rowtype;
        today date := (now() at time zone 'Africa/Lagos')::date;
        ok boolean; run integer; pts integer; bonus integer; daily integer;
begin
  if p_user is null or p_round is null or p_choice is null or p_choice not in (0, 1) then
    raise exception 'game_invalid_answer';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('game:' || p_user::text, 0));
  select * into r from public.game_rounds g where g.id = p_round and g.user_id = p_user for update;
  if not found then
    return query select 'not_found'::text, null::text, null::boolean, null::smallint, null::smallint, 0, 0, null::int, null::int, null::int, null::int, null::date, null::int, null::int;
    return;
  end if;
  insert into public.game_players (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into p from public.game_players gp where gp.user_id = p_user for update;
  if r.status = 'answered' then
    return query select 'duplicate'::text, r.question_id, r.is_correct, r.correct_option, r.chosen_option, r.points_awarded, r.bonus_awarded,
      p.points, p.current_run, p.best_run, p.daily_streak, p.last_played_on, p.rounds_played, p.correct_answers;
    return;
  end if;
  if r.status = 'superseded' then
    return query select 'stale'::text, r.question_id, null::boolean, null::smallint, null::smallint, 0, 0,
      p.points, p.current_run, p.best_run, p.daily_streak, p.last_played_on, p.rounds_played, p.correct_answers;
    return;
  end if;
  if r.issued_at < now() - interval '2 hours' then
    update public.game_rounds g set status = 'superseded' where g.id = r.id;
    return query select 'expired'::text, r.question_id, null::boolean, null::smallint, null::smallint, 0, 0,
      p.points, p.current_run, p.best_run, p.daily_streak, p.last_played_on, p.rounds_played, p.correct_answers;
    return;
  end if;

  ok := p_choice = r.correct_option;
  run := case when ok then p.current_run + 1 else 0 end;
  pts := case when ok then 10 else 0 end;
  bonus := case when ok and run % 5 = 0 then 20 else 0 end;
  daily := case when p.last_played_on = today then greatest(p.daily_streak, 1)
                when p.last_played_on = today - 1 then p.daily_streak + 1
                else 1 end;

  update public.game_rounds g set status = 'answered', chosen_option = p_choice, is_correct = ok,
    points_awarded = pts, bonus_awarded = bonus, answered_at = now()
  where g.id = r.id;
  update public.game_players gp set points = gp.points + pts + bonus, current_run = run, best_run = greatest(gp.best_run, run),
    daily_streak = daily, last_played_on = today, rounds_played = gp.rounds_played + 1,
    correct_answers = gp.correct_answers + case when ok then 1 else 0 end,
    points_reached_at = case when pts + bonus > 0 then now() else gp.points_reached_at end, updated_at = now()
  where gp.user_id = p_user
  returning * into p;

  return query select 'ok'::text, r.question_id, ok, r.correct_option, p_choice, pts, bonus,
    p.points, p.current_run, p.best_run, p.daily_streak, p.last_played_on, p.rounds_played, p.correct_answers;
end $$;

-- Public leaderboard rows: rank, username and points only (never emails or ids). Deterministic order:
-- points desc, then whoever reached that total first, then user id. Players without a username are not listed.
create or replace function public.game_leaderboard(p_limit integer)
returns table (rank bigint, username text, points integer)
language sql stable security definer set search_path = '' as $$
  select row_number() over (order by gp.points desc, gp.points_reached_at asc, gp.user_id asc), pr.username, gp.points
  from public.game_players gp join public.profiles pr on pr.id = gp.user_id
  where gp.points > 0
  order by gp.points desc, gp.points_reached_at asc, gp.user_id asc
  limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;

-- One player's rank among ranked players (null when not ranked yet) and the number of ranked players.
create or replace function public.game_player_rank(p_user uuid)
returns table (rank bigint, players bigint)
language sql stable security definer set search_path = '' as $$
  with ranked as (
    select gp.user_id, row_number() over (order by gp.points desc, gp.points_reached_at asc, gp.user_id asc) as rank
    from public.game_players gp join public.profiles pr on pr.id = gp.user_id
    where gp.points > 0
  )
  select (select r.rank from ranked r where r.user_id = p_user), (select count(*) from ranked);
$$;

revoke execute on function public.game_issue_round(uuid, text, smallint), public.game_submit_answer(uuid, uuid, smallint),
  public.game_leaderboard(integer), public.game_player_rank(uuid) from public, anon, authenticated;
grant execute on function public.game_issue_round(uuid, text, smallint), public.game_submit_answer(uuid, uuid, smallint),
  public.game_leaderboard(integer), public.game_player_rank(uuid) to service_role;
