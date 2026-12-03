"use client";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EMPTY_STATS, ROUNDS_PER_GAME, currentDaily, gameDay, scoreAnswer, type GameStats } from "@/lib/game/scoring";
import { ArrowRight, BoltIcon, ChevronRight, CloseIcon, FlameIcon, MusicIcon, TickIcon, TrophyIcon } from "./GameIcons";
import styles from "./game.module.css";

type Phase = "loading" | "choose" | "correct" | "incorrect" | "complete" | "error";
type Modal = "leaderboard" | "streak" | null;
type Choice = 0 | 1;

/** Mirrors the API (src/lib/server/game.ts). The browser never receives the answer before it submits a choice. */
interface Round { round: string; mode: "account" | "guest"; nonce: string | null; questionId: string; options: [{ src: string }, { src: string }]; cycled: boolean }
interface AccountStats { points: number; run: number; bestRun: number; daily: number; rounds: number; correct: number }
interface Answer {
  status: "ok" | "duplicate" | "stale" | "expired" | "not_found";
  mode: "account" | "guest"; round: string; nonce: string | null; questionId: string | null;
  correct: boolean | null; correctOption: Choice | null; chosenOption: Choice | null;
  explanation: string | null; differences: string[]; labels: { original: string; fake: string } | null;
  awarded: { points: number; bonus: number } | null; stats: AccountStats | null;
}
interface LeaderRow { rank: number; name: string; points: number }
interface State { mode: "account" | "guest"; username: string | null; stats: AccountStats | null; rank: number | null; players: number; leaderboard: LeaderRow[] }

const fmt = (n: number) => n.toLocaleString("en-US");
const SIDES = ["left", "right"] as const;
const MUSIC_SRC = "/game/audio/harmattan-breeze-loop.mp3"; // original composition for P.O.V.A, CC0 — see public/game/audio/LICENSE.md
const MUSIC_VOLUME = 0.22;
const MUSIC_PREF_KEY = "pova.game.music"; // "off" once the player mutes; never forced back on
const GUEST_KEY = "pova.game.guest.v1"; // guest progress: this device only, never presented as verified
const SEEN_KEY = "pova.game.seen.v1"; // question ids seen this browser session (no repeats until all are seen)
const STREAK_DELAY_MS = 1200;
const CLOSE_MS = 220; // matches the CSS exit animation

/* ---------------------------------------------------------------------------------------------- storage helpers */
type Guest = GameStats & { counted: string[] };
function readGuest(): Guest {
  try {
    const v = JSON.parse(localStorage.getItem(GUEST_KEY) ?? "null") as Partial<Guest> | null;
    if (v && typeof v.points === "number" && v.points >= 0) return { ...EMPTY_STATS, ...v, counted: Array.isArray(v.counted) ? v.counted.slice(-50) : [] };
  } catch { /* storage unavailable or corrupt: start fresh */ }
  return { ...EMPTY_STATS, counted: [] };
}
function writeGuest(g: Guest) { try { localStorage.setItem(GUEST_KEY, JSON.stringify({ ...g, counted: g.counted.slice(-50) })); } catch { /* private mode */ } }
function readSeen(): string[] { try { const v = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(-200) : []; } catch { return []; } }
function writeSeen(ids: string[]) { try { sessionStorage.setItem(SEEN_KEY, JSON.stringify(ids.slice(-200))); } catch { /* ignore */ } }

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  if (!r.ok) throw new Error(`http_${r.status}`);
  return r.json() as Promise<T>;
}
const preload = (r: Round) => r.options.forEach((o) => { const i = new Image(); i.src = o.src; });

/**
 * Spot the original — an educational observation game with FICTIONAL products and simulated counterfeits.
 * Rounds come from /api/game/round (random question, random sides, no repeats in a session); answers are checked
 * by /api/game/answer. Registered players' points and streaks are saved and validated by the server; guests keep an
 * unverified score on this device. No AI is involved and nothing here touches real verification.
 */
export function SpotTheOriginalGame() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [round, setRound] = useState<Round | null>(null);
  const [selected, setSelected] = useState<Choice | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [guest, setGuest] = useState<Guest>({ ...EMPTY_STATS, counted: [] });
  const [earned, setEarned] = useState({ points: 0, bonus: 0, counted: true });
  const [setIndex, setSetIndex] = useState(1);
  const [setCorrect, setSetCorrect] = useState(0);
  const [modal, setModal] = useState<Modal>(null);
  const [streakShown, setStreakShown] = useState(false);
  const music = useGameMusic();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const roundRef = useRef<string | null>(null); // the round on screen: late responses for another round are ignored
  const lockRef = useRef(false); // one submission at a time, whatever the click speed
  const nextRef = useRef<Promise<Round> | null>(null); // prefetched next round
  const lastIdRef = useRef<string | null>(null);

  const isAccount = (state?.mode ?? round?.mode) === "account";
  const today = gameDay();
  const points = isAccount ? state?.stats?.points ?? 0 : guest.points;
  const daily = isAccount ? state?.stats?.daily ?? 0 : currentDaily(guest, today);
  const run = isAccount ? state?.stats?.run ?? 0 : guest.run;

  const fetchRound = useCallback((): Promise<Round> => {
    return post<Round>("/api/game/round", { seen: readSeen(), last: lastIdRef.current });
  }, []);

  const show = useCallback((r: Round) => {
    roundRef.current = r.round;
    lastIdRef.current = r.questionId;
    const seen = r.cycled ? [] : readSeen();
    writeSeen([...seen.filter((id) => id !== r.questionId), r.questionId]);
    setRound(r);
    setSelected(null);
    setAnswer(null);
    setPhase("choose");
  }, []);

  const loadRound = useCallback(async () => {
    const pending = nextRef.current;
    nextRef.current = null;
    try {
      show(await (pending ?? fetchRound()));
    } catch {
      if (pending) { try { show(await fetchRound()); return; } catch { /* fall through */ } }
      setPhase("error");
    }
  }, [fetchRound, show]);

  const refreshState = useCallback(async () => {
    try {
      const r = await fetch("/api/game/state", { cache: "no-store" });
      if (r.ok) setState((await r.json()) as State);
    } catch { /* the game still works without the leaderboard */ }
  }, []);

  useEffect(() => {
    setGuest(readGuest());
    void refreshState();
    void loadRound();
  }, [refreshState, loadRound]);

  // Move focus to the new heading when the screen changes (keyboard and screen-reader users land on the result).
  const first = useRef(true);
  useEffect(() => {
    if (phase === "loading") return;
    if (first.current) { first.current = false; return; }
    headingRef.current?.focus();
  }, [phase, round?.round]);

  async function confirm() {
    if (selected === null || !round || lockRef.current) return;
    lockRef.current = true;
    setSubmitting(true);
    setNotice(null);
    const forRound = round.round;
    try {
      const a = await post<Answer>("/api/game/answer", { round: forRound, choice: selected });
      if (roundRef.current !== forRound) return; // a stale answer never applies to a newer round
      if (a.status === "stale" || a.status === "expired" || a.status === "not_found") {
        setNotice("That round had expired, so here's a fresh one.");
        await loadRound();
        return;
      }
      setAnswer(a);
      if (a.mode === "account" && a.stats) {
        const stats = a.stats;
        setState((s) => (s ? { ...s, mode: "account", stats } : { mode: "account", username: null, stats, rank: null, players: 0, leaderboard: [] }));
        setEarned({ points: a.awarded?.points ?? 0, bonus: a.awarded?.bonus ?? 0, counted: a.status === "ok" });
      } else {
        // Guest: score locally, once per round (the nonce comes from the server's sealed round).
        const g = readGuest();
        if (a.nonce && !g.counted.includes(a.nonce)) {
          const s = scoreAnswer(g, !!a.correct, gameDay());
          const next: Guest = { ...s.next, counted: [...g.counted, a.nonce] };
          writeGuest(next);
          setGuest(next);
          setEarned({ points: s.points, bonus: s.bonus, counted: true });
        } else {
          setEarned({ points: 0, bonus: 0, counted: false });
        }
      }
      if (a.correct && a.status === "ok") setSetCorrect((c) => c + 1);
      setPhase(a.correct ? "correct" : "incorrect");
      // Prefetch the next round so "Next round" is instant (an answered round can't be affected by it).
      nextRef.current = fetchRound();
      nextRef.current.then(preload).catch(() => undefined);
      if (a.mode === "account") void refreshState(); // rank may have changed
    } catch {
      if (roundRef.current === forRound) setNotice("We couldn't check your answer. Please try again.");
    } finally {
      lockRef.current = false;
      setSubmitting(false);
    }
  }

  // The streak is celebrated once per session, after the completion screen has been shown — never mid-game.
  useEffect(() => {
    if (phase !== "complete" || streakShown || daily < 1) return;
    const t = setTimeout(() => { setStreakShown(true); setModal("streak"); }, STREAK_DELAY_MS);
    return () => clearTimeout(t);
  }, [phase, streakShown, daily]);

  function nextRound() {
    if (lockRef.current || phase === "loading") return;
    if (setIndex >= ROUNDS_PER_GAME) { setPhase("complete"); return; }
    setSetIndex((i) => i + 1);
    setPhase("loading");
    void loadRound();
  }

  function playAgain() {
    setSetIndex(1);
    setSetCorrect(0);
    setPhase("loading");
    void loadRound();
  }

  function openLeaderboard() {
    setModal("leaderboard");
    void refreshState();
  }

  const lastRound = setIndex >= ROUNDS_PER_GAME;
  const src = (i: Choice) => round?.options[i]?.src ?? "";
  const rankText = !state ? null : isAccount
    ? state.rank ? <><strong>#{fmt(state.rank)}</strong> of {fmt(state.players)} {state.players === 1 ? "player" : "players"}</> : <>Not ranked yet</>
    : <>Guest · not ranked</>;
  const pointsNote = isAccount ? undefined : "Guest score, saved on this device only";
  const streakDays = (n: number) => `${n} ${n === 1 ? "day" : "days"} streak`;

  return (
    <main className={`${styles.page} ${phase === "choose" && selected !== null ? styles.hasFloatingCta : ""}`} data-testid="game-page"
      data-phase={phase} data-round={round?.questionId ?? ""} data-set-round={setIndex} data-mode={state?.mode ?? "loading"}>
      <div className={styles.column}>
        {(phase === "choose" || phase === "loading") && (
          <>
            <StatsRow points={points} rank={rankText} daily={streakDays(daily)} note={pointsNote} onLeaderboard={openLeaderboard} />
            <header className={styles.head}>
              <h1 className={styles.title} id="game-title" ref={headingRef} tabIndex={-1}>Spot the original</h1>
              <p className={styles.sub}>One of these products is authentic. Tap the one you think is original.</p>
              <p className={styles.simNote} data-testid="game-simulation-note">Educational simulation: fictional products, not real counterfeit findings.</p>
              <p className="sr-only" aria-live="polite">{phase === "loading" ? "Loading the next round." : `Round ${setIndex} of ${ROUNDS_PER_GAME}.`}</p>
            </header>
            {notice && <p className={styles.notice} role="status" data-testid="game-notice">{notice}</p>}
            <div className={styles.choices} role="radiogroup" aria-labelledby="game-title" aria-busy={phase === "loading"} data-testid="game-choices">
              {SIDES.map((side, i) => (
                <button key={`${round?.round ?? "loading"}-${side}`} type="button" role="radio" aria-checked={selected === i}
                  aria-label={`Product ${i === 0 ? "A" : "B"}`} className={`${styles.card} ${selected === i ? styles.cardSelected : ""}`}
                  disabled={phase !== "choose" || submitting}
                  onClick={() => { if (!lockRef.current) setSelected(i as Choice); music.startOnInteraction(); }} data-testid="game-choice" data-side={side}>
                  <Check on={selected === i} />
                  {phase === "choose" && <img src={src(i as Choice)} alt="" className={styles.productImg} draggable={false} />}
                </button>
              ))}
            </div>
            {selected !== null && phase === "choose" && (
              <button type="button" className={`${styles.primary} ${styles.full} ${styles.confirm}`} onClick={confirm} disabled={submitting}
                aria-busy={submitting} data-testid="game-confirm">
                {submitting ? "Checking…" : "Am I right?"} <ArrowRight />
              </button>
            )}
          </>
        )}

        {phase === "error" && (
          <>
            <header className={styles.head}>
              <h1 className={styles.title} ref={headingRef} tabIndex={-1}>Spot the original</h1>
              <p className={styles.sub} data-testid="game-error">We couldn&apos;t load a round. Check your connection and try again.</p>
            </header>
            <button type="button" className={`${styles.primary} ${styles.full}`} onClick={() => { setPhase("loading"); void loadRound(); }} data-testid="game-retry">
              Try again <ArrowRight />
            </button>
          </>
        )}

        {phase === "correct" && answer && answer.correctOption !== null && (
          <>
            <header className={styles.head}>
              <h1 className={styles.title} ref={headingRef} tabIndex={-1} data-testid="game-result-title">Yes!<br />You spotted the original.</h1>
              <p className={styles.sub} data-testid="game-explanation">Good eye. {answer.explanation}</p>
            </header>
            <div className={styles.resultRow}>
              <div className={`${styles.card} ${styles.cardSelected} ${styles.cardStatic} ${styles.resultCard}`} data-testid="game-original-card" data-option={answer.correctOption}>
                <Check on />
                <img src={src(answer.correctOption)} alt={answer.labels?.original ?? "The original"} className={styles.productImg} />
              </div>
              <div className={styles.metrics}>
                <p className={styles.earned} data-testid="game-earned">
                  <span aria-hidden>🎉</span>{" "}
                  {earned.counted ? `+${earned.points + earned.bonus} points earned!` : "Correct! This round was already counted."}
                </p>
                {earned.bonus > 0 && <p className={styles.bonus} data-testid="game-bonus">Includes a +{earned.bonus} bonus for {run} in a row</p>}
                <ul className={styles.metricList}>
                  <li><BoltIcon color="var(--purple)" /><strong data-testid="game-points">{fmt(points)}</strong> points</li>
                  <li><TrophyIcon color="var(--purple)" /><span data-testid="game-rank">{rankText}</span>
                    <LeaderboardLink onClick={openLeaderboard} /></li>
                  <li><TickIcon size={20} color="var(--purple)" /><strong data-testid="game-run">{run}</strong> in a row</li>
                  <li><FlameIcon color="var(--purple)" /><span data-testid="game-daily">{streakDays(daily)}</span></li>
                </ul>
              </div>
            </div>
            <button type="button" className={`${styles.primary} ${styles.full}`} onClick={nextRound} data-testid="game-next">
              {lastRound ? "See your score" : "Next round"} <ArrowRight />
            </button>
          </>
        )}

        {phase === "incorrect" && answer && answer.correctOption !== null && (
          <>
            <header className={styles.head}>
              <h1 className={styles.title} ref={headingRef} tabIndex={-1} data-testid="game-result-title">Oh no!<br />That is not the original.</h1>
              <p className={styles.sub} data-testid="game-explanation">{answer.explanation}</p>
            </header>
            <div className={styles.choices}>
              <figure className={styles.labelled}>
                <figcaption className={`${styles.tag} ${styles.tagFake}`}>Fake</figcaption>
                <div className={`${styles.card} ${styles.cardStatic}`} data-testid="game-fake-card" data-option={answer.correctOption === 0 ? 1 : 0}>
                  <Check on={false} />
                  <img src={src(answer.correctOption === 0 ? 1 : 0)} alt={answer.labels?.fake ?? "The simulated counterfeit"} className={styles.productImg} />
                </div>
              </figure>
              <figure className={styles.labelled}>
                <figcaption className={`${styles.tag} ${styles.tagOriginal}`}>Original</figcaption>
                <div className={`${styles.card} ${styles.cardSelected} ${styles.cardStatic}`} data-testid="game-original-card" data-option={answer.correctOption}>
                  <Check on />
                  <img src={src(answer.correctOption)} alt={answer.labels?.original ?? "The original"} className={styles.productImg} />
                </div>
              </figure>
            </div>
            <p className={styles.bonus} data-testid="game-earned">No points this time · streak of correct answers reset · <span data-testid="game-points">{fmt(points)}</span> points</p>
            <section className={styles.differences} aria-labelledby="diff-title" data-testid="game-differences">
              <h2 id="diff-title" className={styles.diffTitle}>Key differences</h2>
              <ul className={styles.diffList}>
                {answer.differences.map((d) => <li key={d}><TickIcon color="var(--purple)" />{d}</li>)}
              </ul>
            </section>
            <div className={styles.actions}>
              <button type="button" className={styles.primary} onClick={nextRound} data-testid="game-next">
                {lastRound ? "See your score" : "Next round"} <ArrowRight />
              </button>
              <Link href="/scan" className={styles.secondary} data-testid="game-verify-secondary">Verify a product <ArrowRight /></Link>
            </div>
          </>
        )}

        {phase === "complete" && (
          <>
            <header className={styles.head}>
              <h1 className={styles.title} ref={headingRef} tabIndex={-1} data-testid="game-result-title">Nice eye.</h1>
              <p className={styles.sub} data-testid="game-final-score">You got {setCorrect} out of {ROUNDS_PER_GAME}</p>
            </header>
            <ul className={`${styles.metricList} ${styles.metricCentered}`}>
              <li><BoltIcon color="var(--purple)" /><strong data-testid="game-points">{fmt(points)}</strong> points</li>
              <li><TrophyIcon color="var(--purple)" /><span>{rankText}</span>
                <LeaderboardLink onClick={openLeaderboard} /></li>
            </ul>
            <div className={styles.actions}>
              <button type="button" className={styles.primary} onClick={playAgain} data-testid="game-play-again">Play again <ArrowRight /></button>
              <Link href="/scan" className={styles.secondary} data-testid="game-verify">Verify a product <ArrowRight /></Link>
            </div>
          </>
        )}

        <button type="button" className={styles.sound} aria-pressed={music.playing} aria-label={music.playing ? "Mute game music" : "Play game music"}
          onClick={music.toggle} data-testid="game-sound" data-enabled={music.enabled} data-playing={music.playing} data-blocked={music.blocked}>
          <MusicIcon muted={!music.playing} />
        </button>
        {/* One audio element for the whole game (no native controls): it survives round changes, so the loop never restarts or overlaps. */}
        <audio ref={music.ref} src={MUSIC_SRC} loop preload="auto" data-testid="game-music" />
      </div>

      {modal === "leaderboard" && (
        <Dialog kind="leaderboard" title="Leaderboard" onClose={() => setModal(null)}>
          <div className={styles.account}>
            <span className={styles.avatarLg} aria-hidden />
            <div>
              <p className={styles.accountName} data-testid="leaderboard-name">{isAccount ? state?.username ?? "You" : "Guest"}</p>
              <p className={styles.accountRank} data-testid="leaderboard-rank">
                {isAccount
                  ? state?.rank ? <><strong>#{fmt(state.rank)}</strong> of {fmt(state.players)} {state.players === 1 ? "player" : "players"} · {fmt(points)} pts</> : "Not ranked yet: score points to join."
                  : <>{fmt(points)} pts on this device · sign in when you verify a product to save points and join the leaderboard.</>}
              </p>
            </div>
          </div>
          <h3 className={styles.spottersTitle}>Top spotters</h3>
          {state && state.leaderboard.length > 0 ? (
            <ol className={styles.spotters} data-testid="leaderboard-rows">
              {state.leaderboard.map((p) => (
                <li key={`${p.rank}-${p.name}`} className={`${styles.spotter} ${styles[`spotter${p.rank}`] ?? ""}`}>
                  <span className={styles.rank}>{p.rank <= 3 ? <TrophyIcon size={18} color="var(--purple)" /> : `#${p.rank}`}<span className="sr-only">{p.rank <= 3 ? `Rank ${p.rank}` : ""}</span></span>
                  <span className={styles.avatarSm} aria-hidden />
                  <span className={styles.spotterName}>{p.name}</span>
                  <span className={styles.spotterPts}>{fmt(p.points)} Pts</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className={styles.demoNote} data-testid="leaderboard-empty">{state ? "No ranked players yet. Signed-in players who score points appear here." : "Loading the leaderboard…"}</p>
          )}
        </Dialog>
      )}

      {modal === "streak" && (
        <Dialog kind="streak" title={<><span aria-hidden>🔥</span> {daily}-day streak!</>} onClose={() => setModal(null)}>
          <p className={styles.streakCopy} data-testid="streak-copy">
            You&apos;ve played {daily === 1 ? "today" : `${daily} days in a row`}{isAccount ? "" : " on this device"}.<br />Come back tomorrow to keep the streak alive.
          </p>
          <ol className={styles.days} aria-label={`Streak progress: ${Math.min(daily, 7)} of 7 days`}>
            {Array.from({ length: 7 }, (_, i) => (
              i < Math.min(daily, 7)
                ? <li key={i} className={styles.dayDone}><TickIcon size={18} color="#fff" /><span className="sr-only">Day {i + 1} complete</span></li>
                : <li key={i} className={styles.day}><span>Day</span><span>{i + 1}</span></li>
            ))}
          </ol>
          <DialogAction className={`${styles.primary} ${styles.full}`} testId="streak-keep-playing">Keep playing <ArrowRight /></DialogAction>
        </Dialog>
      )}
    </main>
  );
}

/**
 * Background music ("Harmattan Breeze", original, CC0). On entering the game it tries to play straight away. If the
 * browser blocks autoplay, it starts once on the first eligible interaction (pointer, key or touch) — no modal, no
 * repeated attempts. The bottom-right button pauses and resumes; muting is remembered and a muted player is never
 * auto-resumed. One <audio> element; it pauses when the page is hidden or left. If the file fails, the game goes on.
 */
function useGameMusic() {
  const ref = useRef<HTMLAudioElement>(null);
  const [enabled, setEnabled] = useState(true); // the player's preference
  const [playing, setPlaying] = useState(false); // actual playback state (what the icon shows)
  const [blocked, setBlocked] = useState(false); // autoplay was refused and we're waiting for an interaction
  const enabledRef = useRef(true);
  const resumeOnShowRef = useRef(false);

  const play = useCallback((): Promise<boolean> => {
    const a = ref.current;
    if (!a) return Promise.resolve(false);
    if (!a.paused) return Promise.resolve(true);
    a.volume = MUSIC_VOLUME;
    try {
      return a.play().then(() => { setBlocked(false); return true; }, (err: unknown) => {
        setPlaying(false);
        if (process.env.NODE_ENV !== "production") console.warn("[game music] play() refused:", err instanceof Error ? err.name : err);
        return false;
      });
    } catch { return Promise.resolve(false); }
  }, []);

  const toggle = useCallback(() => {
    const a = ref.current;
    if (!a) return;
    if (!a.paused) { // mute
      enabledRef.current = false; setEnabled(false); setBlocked(false); a.pause();
      try { localStorage.setItem(MUSIC_PREF_KEY, "off"); } catch { /* ignore */ }
      return;
    }
    enabledRef.current = true; setEnabled(true); // play / unmute: resumes from the current position
    try { localStorage.setItem(MUSIC_PREF_KEY, "on"); } catch { /* ignore */ }
    void play();
  }, [play]);

  const startOnInteraction = useCallback(() => { if (enabledRef.current) void play(); }, [play]);

  useEffect(() => {
    const a = ref.current;
    if (!a) return;
    let off = false;
    try { off = localStorage.getItem(MUSIC_PREF_KEY) === "off"; } catch { /* ignore */ }
    enabledRef.current = !off;
    setEnabled(!off);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onError = () => { setPlaying(false); if (process.env.NODE_ENV !== "production") console.warn("[game music] could not load", a.currentSrc || MUSIC_SRC); };
    a.addEventListener("playing", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("error", onError);

    // Autoplay on entry; if refused, wait for ONE eligible interaction (then stop listening either way).
    const events = ["pointerdown", "keydown", "touchend"] as const;
    const onFirst = () => { events.forEach((e) => document.removeEventListener(e, onFirst, true)); setBlocked(false); if (enabledRef.current) void play(); };
    if (!off) {
      void play().then((ok) => {
        if (ok || !enabledRef.current || !ref.current) return;
        setBlocked(true);
        events.forEach((e) => document.addEventListener(e, onFirst, { capture: true, once: true }));
      });
    }
    const onVisibility = () => {
      if (document.hidden) { resumeOnShowRef.current = !a.paused; a.pause(); }
      else if (resumeOnShowRef.current && enabledRef.current) { resumeOnShowRef.current = false; void play(); }
    };
    const onPageHide = () => a.pause();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      events.forEach((e) => document.removeEventListener(e, onFirst, true));
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      a.removeEventListener("playing", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("error", onError);
      // Pause only (leaving the page stops the music). Don't strip src: React Strict Mode re-runs this effect on the
      // same element in development. On a real unmount the element leaves the DOM and the browser releases it.
      a.pause();
    };
  }, [play]);
  return { ref, enabled, playing, blocked, toggle, startOnInteraction };
}

function Check({ on }: { on: boolean }) {
  return <span className={`${styles.check} ${on ? styles.checkOn : ""}`} aria-hidden>{on && <TickIcon size={14} color="#fff" />}</span>;
}

function LeaderboardLink({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className={styles.leaderLink} onClick={onClick} data-testid="game-leaderboard">
      Leaderboard <ChevronRight />
    </button>
  );
}

function StatsRow({ points, rank, daily, note, onLeaderboard }: { points: number; rank: ReactNode; daily: string; note?: string; onLeaderboard: () => void }) {
  return (
    <div className={styles.stats} data-testid="game-stats">
      <span className={styles.stat} title={note}><BoltIcon size={18} color="var(--purple)" /><strong data-testid="game-points">{fmt(points)}</strong> points
        {note && <span className="sr-only"> ({note})</span>}</span>
      <span className={styles.statDivider} aria-hidden />
      <span className={styles.stat}><TrophyIcon size={18} color="var(--purple)" /><span data-testid="game-rank">{rank ?? "…"}</span>
        <LeaderboardLink onClick={onLeaderboard} /></span>
      <span className={styles.statDivider} aria-hidden />
      <span className={styles.stat}><FlameIcon size={18} color="var(--purple)" /><span data-testid="game-daily">{daily}</span></span>
    </div>
  );
}

const DialogClose = createContext<() => void>(() => undefined);
/** A button inside a dialog that closes it with the same exit animation. */
function DialogAction({ className, testId, children }: { className: string; testId: string; children: ReactNode }) {
  const close = useContext(DialogClose);
  return <button type="button" className={className} onClick={close} data-testid={testId}>{children}</button>;
}

/**
 * Accessible dialog: bottom sheet on phones; right-hand panel (leaderboard) or centred card (streak) on desktop.
 * Fades/slides in and reverses on close. The header stays put while the body scrolls; the page behind is locked.
 */
function Dialog({ kind, title, onClose, children }: { kind: "leaderboard" | "streak"; title: ReactNode; onClose: () => void; children: ReactNode }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(onClose, reduced ? 0 : CLOSE_MS);
  }, [onClose]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const html = document.documentElement;
    const prev = { body: document.body.style.overflow, html: html.style.overflow };
    document.body.style.overflow = "hidden";
    html.style.overflow = "hidden";
    ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      if (e.key !== "Tab" || !ref.current) return;
      const f = Array.from(ref.current.querySelectorAll<HTMLElement>("button, a[href], [tabindex]:not([tabindex='-1'])"));
      if (!f.length) return;
      const firstEl = f[0] as HTMLElement, lastEl = f[f.length - 1] as HTMLElement;
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev.body;
      html.style.overflow = prev.html;
      opener?.focus?.();
    };
  }, [close]);
  return (
    <div className={`${styles.overlay} ${styles[`overlay_${kind}`]}`} data-state={closing ? "closing" : "open"}
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }} data-testid={`${kind}-overlay`}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} className={`${styles.dialog} ${styles[`dialog_${kind}`]}`}
        data-state={closing ? "closing" : "open"} data-testid={`${kind}-dialog`}>
        {kind === "streak" && <span className={styles.blobs} aria-hidden />}
        <div className={styles.dialogHead}>
          <span className={styles.handle} aria-hidden />
          <button type="button" className={styles.close} aria-label="Close" onClick={close} data-autofocus data-testid={`${kind}-close`}><CloseIcon /></button>
          <h2 id={`${id}-t`} className={kind === "streak" ? styles.streakTitle : styles.dialogTitle}>{title}</h2>
        </div>
        <div className={styles.dialogBody} data-testid={`${kind}-body`}><DialogClose.Provider value={close}>{children}</DialogClose.Provider></div>
      </div>
    </div>
  );
}
