import "server-only";
import { randomInt } from "node:crypto";
import { SERVABLE, servableQuestion } from "@/lib/game/questions";
import { cleanSeen, currentDaily, gameDay, pickQuestionId } from "@/lib/game/scoring";
import { asService, type Tx } from "./db";
import { openGuestRound, sealGuestRound } from "./game-token";

/**
 * "Spot the original" server logic. Isolated from scanning, verification, the catalogue and Intelligence: it reads
 * only the game question bank and the game_* tables, and never calls any AI provider.
 */
export type Choice = 0 | 1;
export interface RoundView {
  /** Account rounds: the round's uuid. Guest rounds: an encrypted token. Neither reveals the answer. */
  round: string;
  mode: "account" | "guest";
  /** Guest rounds only: lets the browser refuse to count the same round twice. */
  nonce: string | null;
  questionId: string;
  /** Two product images in this round's random order. No labels: they would give the answer away. */
  options: [{ src: string }, { src: string }];
  /** True when every question had been seen and the cycle started over. */
  cycled: boolean;
}
export interface AccountStats { points: number; run: number; bestRun: number; daily: number; rounds: number; correct: number }
export interface AnswerView {
  status: "ok" | "duplicate" | "stale" | "expired" | "not_found";
  mode: "account" | "guest";
  round: string;
  nonce: string | null;
  questionId: string | null;
  correct: boolean | null;
  correctOption: Choice | null;
  chosenOption: Choice | null;
  explanation: string | null;
  differences: string[];
  labels: { original: string; fake: string } | null;
  /** Account rounds: what the server awarded. Guest rounds: null (the browser scores locally, unverified). */
  awarded: { points: number; bonus: number } | null;
  stats: AccountStats | null;
}

const KNOWN = new Set(SERVABLE.map((q) => q.id));
const IDS = SERVABLE.map((q) => q.id);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAccountRound(round: unknown): round is string {
  return typeof round === "string" && UUID.test(round);
}

export async function startRound(opts: { userId: string | null; seen: unknown; last: unknown; secret: string | null }): Promise<RoundView> {
  const seen = cleanSeen(opts.seen, KNOWN);
  const last = typeof opts.last === "string" && KNOWN.has(opts.last) ? opts.last : null;
  const { id, cycled } = pickQuestionId(IDS, seen, last, () => randomInt(1_000_000) / 1_000_000);
  const q = servableQuestion(id);
  if (!q) throw new Error("question vanished");
  const correct: Choice = randomInt(2) === 0 ? 0 : 1; // where the genuine pack sits this time
  const options: RoundView["options"] = correct === 0 ? [{ src: q.reference.src }, { src: q.simulated.src }] : [{ src: q.simulated.src }, { src: q.reference.src }];
  if (opts.userId) {
    const userId = opts.userId;
    const rid = await asService(async (tx) => {
      const [r] = await tx<{ id: string }[]>`select public.game_issue_round(${userId}::uuid, ${id}, ${correct}::smallint) as id`;
      return r?.id;
    });
    if (!rid) throw new Error("round not issued");
    return { round: rid, mode: "account", nonce: null, questionId: id, options, cycled };
  }
  const { token, nonce } = sealGuestRound({ q: id, c: correct }, opts.secret);
  return { round: token, mode: "guest", nonce, questionId: id, options, cycled };
}

type SubmitRow = {
  status: AnswerView["status"]; question_id: string | null; is_correct: boolean | null; correct_option: number | null; chosen_option: number | null;
  points_awarded: number; bonus_awarded: number; points: number | null; current_run: number | null; best_run: number | null;
  daily_streak: number | null; last_played_on: string | Date | null; rounds_played: number | null; correct_answers: number | null;
};

function reveal(questionId: string | null, correctOption: number | null, chosen: number | null) {
  const q = questionId ? servableQuestion(questionId) : null;
  if (!q || correctOption === null) return { explanation: null, differences: [] as string[], labels: null, correct: null, correctOption: null, chosenOption: null };
  return {
    explanation: q.explanation, differences: q.differences, labels: { original: q.reference.label, fake: q.simulated.label },
    correct: chosen === correctOption, correctOption: correctOption as Choice, chosenOption: chosen as Choice
  };
}
const dayString = (d: string | Date | null) => (d === null ? null : typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));

export async function submitAnswer(opts: { userId: string | null; round: unknown; choice: Choice; secret: string | null }): Promise<AnswerView | "unauthorised" | "invalid"> {
  if (isAccountRound(opts.round)) {
    if (!opts.userId) return "unauthorised";
    const userId = opts.userId, round = opts.round;
    const row = await asService(async (tx) => {
      const [r] = await tx<SubmitRow[]>`select * from public.game_submit_answer(${userId}::uuid, ${round}::uuid, ${opts.choice}::smallint)`;
      return r;
    });
    if (!row) throw new Error("no answer row");
    const revealed = row.status === "ok" || row.status === "duplicate" ? reveal(row.question_id, row.correct_option, row.chosen_option) : reveal(null, null, null);
    const stats = row.points === null ? null : {
      points: row.points, run: row.current_run ?? 0, bestRun: row.best_run ?? 0,
      daily: currentDaily({ daily: row.daily_streak ?? 0, lastDay: dayString(row.last_played_on) }, gameDay()),
      rounds: row.rounds_played ?? 0, correct: row.correct_answers ?? 0
    };
    return {
      status: row.status, mode: "account", round, nonce: null, questionId: row.question_id, ...revealed,
      awarded: row.status === "ok" || row.status === "duplicate" ? { points: row.points_awarded, bonus: row.bonus_awarded } : null, stats
    };
  }
  const g = openGuestRound(opts.round, opts.secret);
  if (!g) {
    if (typeof opts.round !== "string") return "invalid";
    return { status: "expired", mode: "guest", round: String(opts.round), nonce: null, questionId: null, ...reveal(null, null, null), awarded: null, stats: null };
  }
  if (!KNOWN.has(g.q)) return "invalid";
  return { status: "ok", mode: "guest", round: String(opts.round), nonce: g.n, questionId: g.q, ...reveal(g.q, g.c, opts.choice), awarded: null, stats: null };
}

export interface LeaderRow { rank: number; name: string; points: number }
export interface GameState {
  mode: "account" | "guest";
  username: string | null;
  stats: AccountStats | null;
  rank: number | null;
  players: number;
  leaderboard: LeaderRow[];
}

async function leaderboard(tx: Tx, limit: number): Promise<{ rows: LeaderRow[] }> {
  const rows = await tx<{ rank: string; username: string; points: number }[]>`select rank, username, points from public.game_leaderboard(${limit})`;
  return { rows: rows.map((r) => ({ rank: Number(r.rank), name: r.username, points: r.points })) };
}

export async function gameState(userId: string | null, username: string | null): Promise<GameState> {
  return asService(async (tx) => {
    const [lb, rk, me] = await Promise.all([
      leaderboard(tx, 10),
      tx<{ rank: string | null; players: string }[]>`select rank, players from public.game_player_rank(${userId ?? "00000000-0000-0000-0000-000000000000"}::uuid)`,
      userId
        ? tx<{ points: number; current_run: number; best_run: number; daily_streak: number; last_played_on: string | Date | null; rounds_played: number; correct_answers: number }[]>`
            select points, current_run, best_run, daily_streak, last_played_on, rounds_played, correct_answers from public.game_players where user_id = ${userId}::uuid`
        : Promise.resolve([])
    ]);
    const r = rk[0];
    const p = me[0];
    const stats: AccountStats | null = userId
      ? p
        ? { points: p.points, run: p.current_run, bestRun: p.best_run, daily: currentDaily({ daily: p.daily_streak, lastDay: dayString(p.last_played_on) }, gameDay()), rounds: p.rounds_played, correct: p.correct_answers }
        : { points: 0, run: 0, bestRun: 0, daily: 0, rounds: 0, correct: 0 }
      : null;
    return {
      mode: userId ? "account" : "guest", username: userId ? username : null, stats,
      rank: userId && r?.rank != null ? Number(r.rank) : null, players: Number(r?.players ?? 0), leaderboard: lb.rows
    };
  });
}

/** Demo mode (no database): everyone plays as a guest and the leaderboard is genuinely empty. */
export const DEMO_STATE: GameState = { mode: "guest", username: null, stats: null, rank: null, players: 0, leaderboard: [] };
