/**
 * Spot the original — scoring and streak rules (pure; shared by the guest path and mirrored exactly by the
 * database function public.game_submit_answer for registered players).
 *
 *  - Correct answer: +10 points. Incorrect: 0.
 *  - "In a row" (consecutive correct answers): +1 per correct answer, reset to 0 by an incorrect answer.
 *    Every 5th consecutive correct answer (5, 10, 15, …) earns a +20 bonus.
 *  - Daily streak (separate): consecutive calendar days (Africa/Lagos) with at least one answered round.
 *    Playing again the same day doesn't change it; skipping a day restarts it at 1.
 */
export const POINTS_PER_CORRECT = 10;
export const RUN_BONUS_POINTS = 20;
export const RUN_BONUS_EVERY = 5;
export const ROUNDS_PER_GAME = 5;
export const GAME_TIME_ZONE = "Africa/Lagos";

export interface GameStats {
  points: number;
  /** Consecutive correct answers right now. */
  run: number;
  bestRun: number;
  /** Consecutive days played (as of lastDay). */
  daily: number;
  /** YYYY-MM-DD (GAME_TIME_ZONE) of the last answered round, or null. */
  lastDay: string | null;
  rounds: number;
  correct: number;
}
export const EMPTY_STATS: GameStats = { points: 0, run: 0, bestRun: 0, daily: 0, lastDay: null, rounds: 0, correct: 0 };

/** Calendar day in the game's time zone, YYYY-MM-DD. */
export function gameDay(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: GAME_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
export function previousDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function scoreAnswer(prev: GameStats, correct: boolean, today: string): { next: GameStats; points: number; bonus: number } {
  const run = correct ? prev.run + 1 : 0;
  const bonus = correct && run % RUN_BONUS_EVERY === 0 ? RUN_BONUS_POINTS : 0;
  const points = correct ? POINTS_PER_CORRECT : 0;
  const daily = prev.lastDay === today ? Math.max(prev.daily, 1) : prev.lastDay === previousDay(today) ? prev.daily + 1 : 1;
  return {
    points,
    bonus,
    next: {
      points: prev.points + points + bonus,
      run,
      bestRun: Math.max(prev.bestRun, run),
      daily,
      lastDay: today,
      rounds: prev.rounds + 1,
      correct: prev.correct + (correct ? 1 : 0)
    }
  };
}

/** The daily streak as it stands today: it lapses (0) once a whole day has been missed. */
export function currentDaily(stats: Pick<GameStats, "daily" | "lastDay">, today: string): number {
  if (!stats.lastDay) return 0;
  return stats.lastDay === today || stats.lastDay === previousDay(today) ? stats.daily : 0;
}

/**
 * Picks the next question: never the one just played, never one already seen this session while unseen ones remain.
 * Once every question has been seen, the cycle starts over (still avoiding an immediate repeat).
 */
export function pickQuestionId(ids: readonly string[], seen: ReadonlySet<string>, last: string | null, random: () => number = Math.random): { id: string; cycled: boolean } {
  if (ids.length === 0) throw new Error("no questions");
  let pool = ids.filter((id) => !seen.has(id) && id !== last);
  let cycled = false;
  if (pool.length === 0) {
    cycled = true;
    pool = ids.filter((id) => id !== last);
    if (pool.length === 0) pool = [...ids];
  }
  return { id: pool[Math.floor(random() * pool.length) % pool.length] as string, cycled };
}

/** Sanitises a client-sent list of seen question ids (bounded; known ids only). */
export function cleanSeen(raw: unknown, known: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const v of raw.slice(0, 200)) if (typeof v === "string" && known.has(v)) out.add(v);
  return out;
}
