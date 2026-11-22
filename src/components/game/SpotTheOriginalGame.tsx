"use client";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { DEMO_PLAYER, DEMO_TOP_SPOTTERS, POINTS_PER_CORRECT, ROUNDS, type GameRound, type Side } from "@/lib/game/rounds";
import { ArrowRight, BoltIcon, ChevronRight, CloseIcon, FlameIcon, MusicIcon, TickIcon, TrophyIcon } from "./GameIcons";
import styles from "./game.module.css";

type Phase = "choose" | "correct" | "incorrect" | "complete";
type Modal = "leaderboard" | "streak" | null;

const fmt = (n: number) => n.toLocaleString("en-US");
const MUSIC_SRC = "/game/audio/spot-the-original-loop.mp3"; // original loop made for P.O.V.A (scripts/make-game-music.py), CC0
const MUSIC_VOLUME = 0.25;
const STREAK_DELAY_MS = 1200;
const CLOSE_MS = 220; // matches the CSS exit animation // the final score is seen first, then the streak celebration

/**
 * Spot the Original — an educational observation game (designs: desktop + mobile "Spot the original").
 * Client-only: no auth, no database, no AI, and fully isolated from the real verification engine.
 * Leaderboard rank, player count, streak and "Top spotters" are static demo values (see DEMO_PLAYER).
 */
export function SpotTheOriginalGame() {
  const [roundIndex, setRoundIndex] = useState(0);
  const [selected, setSelected] = useState<Side | null>(null);
  const [phase, setPhase] = useState<Phase>("choose");
  const [points, setPoints] = useState<number>(DEMO_PLAYER.startingPoints);
  const [correctCount, setCorrectCount] = useState(0);
  const [retried, setRetried] = useState(false); // points are only awarded on a round's first attempt
  const [earned, setEarned] = useState(0);
  const [modal, setModal] = useState<Modal>(null);
  const [streakShown, setStreakShown] = useState(false);
  const music = useGameMusic();
  const [username, setUsername] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const round = ROUNDS[roundIndex] as GameRound;

  useEffect(() => {
    fetch("/api/auth/session").then((r) => r.json()).then((s: { username?: string | null }) => setUsername(s.username ?? null)).catch(() => undefined);
  }, []);

  // Move focus to the new heading when the screen changes (keyboard and screen-reader users land on the result).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    headingRef.current?.focus();
  }, [phase, roundIndex]);

  function confirm() {
    if (!selected) return;
    if (selected === round.originalSide) {
      const award = retried ? 0 : POINTS_PER_CORRECT;
      setEarned(award);
      setPoints((p) => p + award);
      if (!retried) setCorrectCount((c) => c + 1);
      setPhase("correct");
    } else {
      setEarned(0);
      setPhase("incorrect");
    }
  }

  // The (demo) streak is celebrated once per session, after the completion screen has been shown — never mid-game.
  useEffect(() => {
    if (phase !== "complete" || streakShown) return;
    const t = setTimeout(() => { setStreakShown(true); setModal("streak"); }, STREAK_DELAY_MS);
    return () => clearTimeout(t);
  }, [phase, streakShown]);

  function nextRound() {
    if (roundIndex >= ROUNDS.length - 1) { setPhase("complete"); return; }
    setRoundIndex((i) => i + 1);
    setSelected(null);
    setRetried(false);
    setPhase("choose");
  }

  function tryAgain() {
    // Same round, unanswered again. Score and earlier rounds are untouched; no reload.
    setSelected(null);
    setRetried(true);
    setPhase("choose");
  }

  function playAgain() {
    setRoundIndex(0);
    setSelected(null);
    setRetried(false);
    setCorrectCount(0);
    setPhase("choose");
  }

  const src = (side: Side) => (side === round.originalSide ? round.original : round.fake);
  const lastRound = roundIndex === ROUNDS.length - 1;

  return (
    <main className={`${styles.page} ${phase === "choose" && selected ? styles.hasFloatingCta : ""}`} data-testid="game-page" data-phase={phase} data-round={round.id}>
      <div className={styles.column}>
        {phase === "choose" && (
          <>
            <StatsRow points={points} onLeaderboard={() => setModal("leaderboard")} />
            <header className={styles.head}>
              <h1 className={styles.title} id="game-title" ref={headingRef} tabIndex={-1}>Spot the original</h1>
              <p className={styles.sub}>One of these products is authentic. Tap the one you think is original.</p>
              <p className="sr-only" aria-live="polite">Round {round.id} of {ROUNDS.length}.</p>
            </header>
            <div className={styles.choices} role="radiogroup" aria-labelledby="game-title" data-testid="game-choices">
              {(["left", "right"] as const).map((side, i) => (
                <button key={`${round.id}-${side}`} type="button" role="radio" aria-checked={selected === side}
                  aria-label={`Product ${i === 0 ? "A" : "B"}`} className={`${styles.card} ${selected === side ? styles.cardSelected : ""}`}
                  onClick={() => { setSelected(side); music.startOnInteraction(); }} data-testid="game-choice" data-side={side}>
                  <Check on={selected === side} />
                  <img src={src(side).src} alt="" className={styles.productImg} draggable={false} />
                </button>
              ))}
            </div>
            {selected && (
              <button type="button" className={`${styles.primary} ${styles.full} ${styles.confirm}`} onClick={confirm} data-testid="game-confirm">
                Am I right? <ArrowRight />
              </button>
            )}
          </>
        )}

        {phase === "correct" && (
          <>
            <header className={styles.head}>
              <h1 className={styles.title} ref={headingRef} tabIndex={-1} data-testid="game-result-title">Yes!<br />You spotted the original.</h1>
              <p className={styles.sub}>Good eye. You correctly identified the authentic product. Keep going to climb the leaderboard.</p>
            </header>
            <div className={styles.resultRow}>
              <div className={`${styles.card} ${styles.cardSelected} ${styles.cardStatic} ${styles.resultCard}`} data-testid="game-original-card">
                <Check on />
                <img src={round.original.src} alt={round.original.label} className={styles.productImg} />
              </div>
              <div className={styles.metrics}>
                <p className={styles.earned} data-testid="game-earned">
                  <span aria-hidden>🎉</span> {earned > 0 ? `+${earned} points earned!` : "Correct! No points on a retry."}
                </p>
                <ul className={styles.metricList}>
                  <li><BoltIcon color="var(--purple)" /><strong data-testid="game-points">{fmt(points)}</strong> points</li>
                  <li><TrophyIcon color="var(--purple)" /><strong>#{DEMO_PLAYER.rank}</strong> of {fmt(DEMO_PLAYER.players)} players
                    <LeaderboardLink onClick={() => setModal("leaderboard")} /></li>
                  <li><FlameIcon color="var(--purple)" /><strong>{DEMO_PLAYER.streakDays}</strong> days streak</li>
                </ul>
              </div>
            </div>
            <button type="button" className={`${styles.primary} ${styles.full}`} onClick={nextRound} data-testid="game-next">
              {lastRound ? "See your score" : "Next round"} <ArrowRight />
            </button>
          </>
        )}

        {phase === "incorrect" && (
          <>
            <header className={styles.head}>
              <h1 className={styles.title} ref={headingRef} tabIndex={-1} data-testid="game-result-title">Oh no!<br />That is not the original.</h1>
              <p className={styles.sub}>Review the differences below to see what revealed the fake.</p>
            </header>
            <div className={styles.choices}>
              <figure className={styles.labelled}>
                <figcaption className={`${styles.tag} ${styles.tagFake}`}>Fake</figcaption>
                <div className={`${styles.card} ${styles.cardStatic}`} data-testid="game-fake-card">
                  <Check on={false} />
                  <img src={round.fake.src} alt={round.fake.label} className={styles.productImg} />
                </div>
              </figure>
              <figure className={styles.labelled}>
                <figcaption className={`${styles.tag} ${styles.tagOriginal}`}>Original</figcaption>
                <div className={`${styles.card} ${styles.cardSelected} ${styles.cardStatic}`} data-testid="game-original-card">
                  <Check on />
                  <img src={round.original.src} alt={round.original.label} className={styles.productImg} />
                </div>
              </figure>
            </div>
            <section className={styles.differences} aria-labelledby="diff-title" data-testid="game-differences">
              <h2 id="diff-title" className={styles.diffTitle}>Key differences</h2>
              <ul className={styles.diffList}>
                {round.differences.map((d) => <li key={d}><TickIcon color="var(--purple)" />{d}</li>)}
              </ul>
            </section>
            <div className={styles.actions}>
              <button type="button" className={styles.primary} onClick={nextRound} data-testid="game-next">
                {lastRound ? "See your score" : "Next round"} <ArrowRight />
              </button>
              <button type="button" className={styles.secondary} onClick={tryAgain} data-testid="game-try-again">
                Try again <ArrowRight />
              </button>
            </div>
          </>
        )}

        {phase === "complete" && (
          <>
            <header className={styles.head}>
              <h1 className={styles.title} ref={headingRef} tabIndex={-1} data-testid="game-result-title">Nice eye.</h1>
              <p className={styles.sub} data-testid="game-final-score">You got {correctCount} out of {ROUNDS.length}</p>
            </header>
            <ul className={`${styles.metricList} ${styles.metricCentered}`}>
              <li><BoltIcon color="var(--purple)" /><strong>{fmt(points)}</strong> points</li>
              <li><TrophyIcon color="var(--purple)" /><strong>#{DEMO_PLAYER.rank}</strong> of {fmt(DEMO_PLAYER.players)} players
                <LeaderboardLink onClick={() => setModal("leaderboard")} /></li>
            </ul>
            <div className={styles.actions}>
              <button type="button" className={styles.primary} onClick={playAgain} data-testid="game-play-again">Play again <ArrowRight /></button>
              <Link href="/scan" className={styles.secondary} data-testid="game-verify">Verify a product <ArrowRight /></Link>
            </div>
          </>
        )}

        <button type="button" className={styles.sound} aria-pressed={music.enabled} aria-label={music.enabled ? "Mute game music" : "Play game music"}
          onClick={music.toggle} data-testid="game-sound" data-enabled={music.enabled} data-playing={music.playing}>
          <MusicIcon muted={!music.enabled} />
        </button>
        {/* One audio element for the whole game (no native controls): it survives round changes, so the loop never restarts or overlaps. */}
        <audio ref={music.ref} src={MUSIC_SRC} loop preload="auto" data-testid="game-music" />
      </div>

      {modal === "leaderboard" && (
        <Dialog kind="leaderboard" title="Leaderboard" onClose={() => setModal(null)}>
          <div className={styles.account}>
            <span className={styles.avatarLg} aria-hidden />
            <div>
              <p className={styles.accountName} data-testid="leaderboard-name">{username ?? "You"}</p>
              <p className={styles.accountRank}><strong>#{DEMO_PLAYER.rank}</strong> of {fmt(DEMO_PLAYER.players)} players</p>
            </div>
          </div>
          <h3 className={styles.spottersTitle}>Top spotters</h3>
          <p className={styles.demoNote}>Sample leaderboard — not live players yet.</p>
          <ol className={styles.spotters} data-testid="leaderboard-rows">
            {DEMO_TOP_SPOTTERS.map((p, i) => (
              <li key={p.name} className={`${styles.spotter} ${styles[`spotter${i + 1}`] ?? ""}`}>
                <span className={styles.rank}>{i < 3 ? <TrophyIcon size={18} color="var(--purple)" /> : `#${i + 1}`}<span className="sr-only">{i < 3 ? `Rank ${i + 1}` : ""}</span></span>
                <span className={styles.avatarSm} aria-hidden />
                <span className={styles.spotterName}>{p.name}</span>
                <span className={styles.spotterPts}>{fmt(p.points)} Pts</span>
              </li>
            ))}
          </ol>
        </Dialog>
      )}

      {modal === "streak" && (
        <Dialog kind="streak" title={<><span aria-hidden>🔥</span> {DEMO_PLAYER.streakDays}-day streak!</>} onClose={() => setModal(null)}>
          <p className={styles.streakCopy}>
            You&apos;ve correctly spotted originals for {DEMO_PLAYER.streakDays} days straight.<br />Keep the streak alive and climb the leaderboard.
          </p>
          <ol className={styles.days} aria-label={`Streak progress: ${DEMO_PLAYER.streakDays} of 7 days`}>
            {Array.from({ length: 7 }, (_, i) => (
              i === 0
                ? <li key={i} className={styles.dayDone}><TickIcon size={18} color="#fff" /><span className="sr-only">Day 1 complete</span></li>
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
 * Background music. Preference starts ON, but browsers only allow playback after a user gesture, so play() is
 * called on the first meaningful interaction (a product tap or the music button), inside that gesture.
 * The button then mutes (pause) and unmutes (resume from the same position). A player who mutes is never
 * auto-resumed. One persistent <audio> element, paused on unmount. Failures are surfaced (console.warn) in development.
 */
function useGameMusic() {
  const ref = useRef<HTMLAudioElement>(null);
  const [enabled, setEnabled] = useState(true); // the player's preference (what the button shows)
  const [playing, setPlaying] = useState(false); // actual playback state
  const enabledRef = useRef(true);
  const play = useCallback(() => {
    const a = ref.current;
    if (!a || !a.paused) return;
    a.volume = MUSIC_VOLUME;
    a.play().catch((err: unknown) => {
      setPlaying(false);
      // Surfaced in development (warn, so the Next dev overlay isn't flagged for an expected autoplay refusal).
      if (process.env.NODE_ENV !== "production") console.warn("[game music] play() failed:", err, a.error ?? "");
    });
  }, []);
  const toggle = useCallback(() => {
    const a = ref.current;
    if (!a) return;
    if (enabledRef.current && a.paused) { play(); return; } // first press (or after a blocked start): start the music
    if (enabledRef.current) { enabledRef.current = false; setEnabled(false); a.pause(); return; } // mute
    enabledRef.current = true; setEnabled(true); play(); // unmute: resumes from the current position
  }, [play]);
  const startOnInteraction = useCallback(() => { if (enabledRef.current) play(); }, [play]);
  useEffect(() => {
    const a = ref.current;
    if (!a) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onError = () => {
      setPlaying(false);
      if (process.env.NODE_ENV !== "production") console.warn("[game music] could not load", a.currentSrc || MUSIC_SRC, a.error);
    };
    a.addEventListener("playing", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("error", onError);
    return () => {
      a.removeEventListener("playing", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("error", onError);
      // Pause only. Don't strip src/load(): React Strict Mode (next dev) runs this cleanup on a test unmount and
      // re-runs the effect on the SAME element; removing src there left the player with nothing to play.
      // On a real unmount the element leaves the DOM and the browser releases it.
      a.pause();
    };
  }, []);
  return { ref, enabled, playing, toggle, startOnInteraction };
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

function StatsRow({ points, onLeaderboard }: { points: number; onLeaderboard: () => void }) {
  return (
    <div className={styles.stats} data-testid="game-stats">
      <span className={styles.stat}><BoltIcon size={18} color="var(--purple)" /><strong data-testid="game-points">{fmt(points)}</strong> points</span>
      <span className={styles.statDivider} aria-hidden />
      <span className={styles.stat}><TrophyIcon size={18} color="var(--purple)" /><strong>#{DEMO_PLAYER.rank}</strong> of {fmt(DEMO_PLAYER.players)} players
        <LeaderboardLink onClick={onLeaderboard} /></span>
      <span className={styles.statDivider} aria-hidden />
      <span className={styles.stat}><FlameIcon size={18} color="var(--purple)" /><strong>{DEMO_PLAYER.streakDays}</strong> days streak</span>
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
