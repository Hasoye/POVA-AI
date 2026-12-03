-- "Spot the original" game tables/functions (migration 20261202000013). Runs after 10_security_tests.sql
-- (reuses its t.* helpers and auth.users fixtures) on the same throwaway database.
\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'u1@example.test'), ('00000000-0000-4000-8000-000000000002', 'u2@example.test'),
  ('00000000-0000-4000-8000-00000000000c', 'mfr@example.test')
on conflict (id) do nothing;
insert into public.profiles (id, username) values
  ('00000000-0000-4000-8000-000000000001', 'spotter_one'),
  ('00000000-0000-4000-8000-000000000002', 'spotter_two')
on conflict (id) do nothing;

-- ---------------------------------------------------------------- browsers can't see or touch anything
set role anon;
select t.throws($$select * from public.game_players$$, 'anon cannot read game_players');
select t.throws($$select * from public.game_rounds$$, 'anon cannot read game_rounds (answers)');
select t.throws($$select public.game_leaderboard(10)$$, 'anon cannot call game functions directly');
reset role;
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select t.throws($$select * from public.game_rounds$$, 'a signed-in user cannot read rounds (no answer exposure)');
select t.throws($$insert into public.game_players (user_id, points) values ('00000000-0000-4000-8000-000000000001', 999999)$$, 'a user cannot write their own score');
select t.throws($$update public.game_players set points = 999999$$, 'a user cannot update scores');
select t.throws($$select public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-1', 0::smallint)$$, 'a user cannot issue rounds');
select t.throws($$select * from public.game_submit_answer('00000000-0000-4000-8000-000000000001', gen_random_uuid(), 0::smallint)$$, 'a user cannot submit through the function');
reset role;
reset request.jwt.claim.sub;

-- ---------------------------------------------------------------- the server (service role)
set role service_role;
select t.throws($$insert into public.game_players (user_id, points) values ('00000000-0000-4000-8000-000000000001', 50)$$, 'even the service role cannot write points directly');
select t.throws($$update public.game_rounds set correct_option = 1$$, 'even the service role cannot edit rounds directly');
select t.throws($$delete from public.game_rounds$$, 'even the service role cannot delete rounds');
select t.throws($$select public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-1', 2::smallint)$$, 'correct option must be 0 or 1');

-- five correct answers in a row: 10 each, +20 bonus on the 5th
create temp table r1 as select public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-1', 1::smallint) as id;
select t.ok((select status from public.game_submit_answer('00000000-0000-4000-8000-000000000001', (select id from r1), 1::smallint)) = 'ok', 'first answer accepted');
select t.ok((select points from public.game_players where user_id = '00000000-0000-4000-8000-000000000001') = 10, 'correct answer: +10');
-- replay / double submit: no extra points, stored result returned
select t.ok((select status || ':' || points_awarded || ':' || points from public.game_submit_answer('00000000-0000-4000-8000-000000000001', (select id from r1), 1::smallint)) = 'duplicate:10:10', 'double submission adds nothing');
select t.ok((select status from public.game_submit_answer('00000000-0000-4000-8000-000000000001', (select id from r1), 0::smallint)) = 'duplicate', 'a different later choice cannot change an answered round');
-- another user's round can't be answered
select t.ok((select status from public.game_submit_answer('00000000-0000-4000-8000-000000000002', (select id from r1), 1::smallint)) = 'not_found', 'cannot answer someone else''s round');

do $$ declare i int; rid uuid; s record; begin
  for i in 2..5 loop
    rid := public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-' || i, 0::smallint);
    select * into s from public.game_submit_answer('00000000-0000-4000-8000-000000000001', rid, 0::smallint);
    if i = 5 and (s.bonus_awarded <> 20 or s.current_run <> 5 or s.points <> 70) then raise exception 'FAIL: 5th in a row should give +20 bonus (got %)', s; end if;
    if i < 5 and s.bonus_awarded <> 0 then raise exception 'FAIL: no bonus before the 5th'; end if;
  end loop;
end $$;
select t.ok(true, '5 in a row: 4×10 + 10 + 20 bonus = 70 points');
select t.ok((select daily_streak from public.game_players where user_id = '00000000-0000-4000-8000-000000000001') = 1, 'several rounds on one day: daily streak 1');

-- incorrect: 0 points and the run resets (daily streak unaffected)
create temp table r2 as select public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-6', 1::smallint) as id;
select t.ok((select points_awarded || ':' || current_run || ':' || points || ':' || daily_streak from public.game_submit_answer('00000000-0000-4000-8000-000000000001', (select id from r2), 0::smallint)) = '0:0:70:1',
            'incorrect: 0 points, run reset, daily streak kept');

-- a new round supersedes the open one: refreshing or a stale tab can't score
create temp table r3 as select public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-7', 0::smallint) as id;
create temp table r4 as select public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-8', 0::smallint) as id;
select t.ok((select status from public.game_submit_answer('00000000-0000-4000-8000-000000000001', (select id from r3), 0::smallint)) = 'stale', 'superseded round cannot score');
select t.ok((select count(*) from public.game_rounds where user_id = '00000000-0000-4000-8000-000000000001' and status = 'open') = 1, 'one open round per player');
select t.ok((select points from public.game_players where user_id = '00000000-0000-4000-8000-000000000001') = 70, 'stale answer added nothing');
reset role;

-- daily streak across days (simulate yesterday / an older day as the table owner)
update public.game_players set last_played_on = (now() at time zone 'Africa/Lagos')::date - 1, daily_streak = 3 where user_id = '00000000-0000-4000-8000-000000000001';
set role service_role;
select t.ok((select daily_streak from public.game_submit_answer('00000000-0000-4000-8000-000000000001', (select id from r4), 1::smallint)) = 4, 'played yesterday: daily streak +1');
reset role;
update public.game_players set last_played_on = (now() at time zone 'Africa/Lagos')::date - 3, daily_streak = 9 where user_id = '00000000-0000-4000-8000-000000000001';
set role service_role;
create temp table r5 as select public.game_issue_round('00000000-0000-4000-8000-000000000001', 'q-9', 0::smallint) as id;
select t.ok((select daily_streak from public.game_submit_answer('00000000-0000-4000-8000-000000000001', (select id from r5), 0::smallint)) = 1, 'missed days: daily streak restarts at 1');

-- leaderboard: usernames and points only, deterministic tie-break, unranked players excluded
create temp table r6 as select public.game_issue_round('00000000-0000-4000-8000-000000000002', 'q-1', 0::smallint) as id;
create temp table a6 as select * from public.game_submit_answer('00000000-0000-4000-8000-000000000002', (select id from r6), 0::smallint);
select t.ok((select string_agg(rank || ':' || username || ':' || points, ',' order by rank) from public.game_leaderboard(10)) = '1:' || (select username from public.profiles where id = '00000000-0000-4000-8000-000000000001') || ':80,2:'
                || (select username from public.profiles where id = '00000000-0000-4000-8000-000000000002') || ':10', 'leaderboard order and contents (username and points only)');
select t.ok((select rank || '/' || players from public.game_player_rank('00000000-0000-4000-8000-000000000002')) = '2/2', 'player rank');
select t.ok((select rank is null and players = 2 from public.game_player_rank('00000000-0000-4000-8000-00000000000c')), 'a player with no points is not ranked');
reset role;
\echo 'ALL GAME DATABASE TESTS PASSED'
