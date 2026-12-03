import path from "node:path";
import { expect, test } from "./pw";
import type { Page, Request } from "@playwright/test";
import { desktopScan, uniq } from "./helpers";
import { REFERENCE_SRCS, SERVED_COUNT, answer, apiPost, choice, originalSide, other } from "./game-helpers";

// Phase 39: the game is switched off unless the server has GAME_ENABLED=true. These suites check the complete
// Phase 38 game with it switched on: `GAME_ENABLED=true bash scripts/e2e.sh game-` (game migration applied).
test.skip(process.env.GAME_ENABLED !== "true", "game switched off (GAME_ENABLED is not true)");

/**
 * Phase 38 — functional "Spot the original": random fictional questions from the server, server-checked answers,
 * real points/streaks (guest: this device; registered: saved by the server), a real leaderboard, and music.
 */
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const stats = (page: Page) => page.getByTestId("game-stats");

test("game: default guest state — real zero stats, disclaimer, no answer leaks, selection before submit", async ({ page }) => {
  const rounds: unknown[] = [];
  page.on("response", async (r) => { if (r.url().endsWith("/api/game/round")) rounds.push(await r.json().catch(() => null)); });
  await page.goto("/game");
  await expect(page.getByRole("heading", { level: 1, name: "Spot the original" })).toBeVisible();
  await expect(page.getByText("One of these products is authentic. Tap the one you think is original.")).toBeVisible();
  await expect(page.getByTestId("game-simulation-note")).toHaveText("Educational simulation: fictional products, not real counterfeit findings.");
  await originalSide(page);
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-mode", "guest");
  // The static placeholders are gone: real values only.
  await expect(stats(page)).toContainText("0 points");
  await expect(stats(page)).toContainText("Guest · not ranked");
  await expect(stats(page)).toContainText("0 days streak");
  for (const fake of ["12 points", "#34", "5,812", "6 days streak"]) await expect(page.getByTestId("game-page")).not.toContainText(fake);
  const choices = page.getByTestId("game-choice");
  await expect(choices).toHaveCount(2);
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.getByTestId("game-confirm")).toHaveCount(0);
  await expect(page.getByTestId("game-next")).toHaveCount(0); // no way to skip a round
  const [a, b] = [await choices.nth(0).boundingBox(), await choices.nth(1).boundingBox()];
  expect(Math.abs((a?.y ?? 0) - (b?.y ?? 1))).toBeLessThan(2);
  expect((b?.x ?? 0)).toBeGreaterThan((a?.x ?? 0) + (a?.width ?? 0));
  // Nothing in the page or the round response gives the answer away.
  for (const src of await page.locator('[data-testid="game-choice"] img').evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src)))
    expect(src).not.toMatch(/genuine|counterfeit|fake|original|reference|simulat/i);
  expect(await page.locator('[data-testid="game-choice"] img').evaluateAll((els) => els.map((e) => e.getAttribute("alt")))).toEqual(["", ""]);
  expect(rounds.length).toBeGreaterThan(0);
  for (const r of rounds) {
    expect(Object.keys(r as object).sort()).toEqual(["cycled", "mode", "nonce", "options", "questionId", "round"]);
    expect(JSON.stringify(r)).not.toMatch(/correct|explanation|differences|label/i);
  }
  await page.screenshot({ path: "test-results/screens/game-desktop-default.png", fullPage: true });

  await choice(page, "right").click();
  await expect(choice(page, "right")).toHaveAttribute("aria-checked", "true");
  await choice(page, "left").click(); // can change mind
  await expect(choice(page, "left")).toHaveAttribute("aria-checked", "true");
  await expect(choice(page, "right")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "choose");
  await expect(page.getByTestId("game-confirm")).toHaveText(/Am I right/);
  await page.screenshot({ path: "test-results/screens/game-desktop-selected.png", fullPage: true });
  await choice(page, "right").focus();
  await page.keyboard.press("Space");
  await expect(choice(page, "right")).toHaveAttribute("aria-checked", "true");
});

test("game: correct/incorrect feedback, points, run bonus, daily streak, five-round games without repeats", async ({ page }) => {
  await page.goto("/game");
  const ids: string[] = [];
  const sidesSeen = new Set<string>();

  // Round 1 correct: +10, the original marked, a short explanation.
  let r = await answer(page, true); ids.push(r.id); sidesSeen.add(r.side);
  await expect(page.getByTestId("game-result-title")).toHaveText(/Yes!\s*You spotted the original\./);
  await expect(page.getByTestId("game-earned")).toHaveText(/\+10 points earned!/);
  await expect(page.getByTestId("game-points")).toHaveText("10");
  await expect(page.getByTestId("game-explanation")).toHaveText(/^Good eye\. .{10,}/);
  await expect(page.getByTestId("game-run")).toHaveText("1");
  await expect(page.getByTestId("game-daily")).toHaveText("1 day streak");
  await expect(page.getByTestId("game-original-card").locator("img")).toHaveAttribute("alt", /simulated reference/);
  expect(REFERENCE_SRCS.has(new URL(await page.getByTestId("game-original-card").locator("img").evaluate((i) => (i as HTMLImageElement).src)).pathname)).toBe(true);
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("streak-dialog")).toHaveCount(0); // never mid-game
  await page.screenshot({ path: "test-results/screens/game-desktop-correct.png", fullPage: true });
  await page.getByTestId("game-next").click();

  // Round 2 incorrect: 0 points, run reset, Fake/Original marked, explanation and key differences.
  r = await answer(page, false); ids.push(r.id); sidesSeen.add(r.side);
  await expect(page.getByTestId("game-result-title")).toHaveText(/Oh no!\s*That is not the original\./);
  await expect(page.getByTestId("game-fake-card")).toBeVisible();
  await expect(page.getByTestId("game-fake-card").locator("img")).toHaveAttribute("alt", /simulated counterfeit/);
  await expect(page.getByText("Fake", { exact: true })).toBeVisible();
  await expect(page.getByText("Original", { exact: true })).toBeVisible();
  await expect(page.getByTestId("game-explanation")).not.toBeEmpty();
  const diffs = page.getByTestId("game-differences");
  await expect(diffs.getByRole("heading", { name: "Key differences" })).toBeVisible();
  expect(await diffs.locator("li").count()).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId("game-earned")).toContainText("No points this time");
  await expect(page.getByTestId("game-points")).toHaveText("10");
  await expect(page.getByTestId("game-try-again")).toHaveCount(0); // a revealed round can't be replayed for points
  await page.screenshot({ path: "test-results/screens/game-desktop-incorrect.png", fullPage: true });
  await page.getByTestId("game-next").click();

  for (let i = 3; i <= 5; i++) {
    r = await answer(page, true); ids.push(r.id); sidesSeen.add(r.side);
    await expect(page.getByTestId("game-points")).toHaveText(String(10 + (i - 2) * 10));
    await page.getByTestId("game-next").click();
  }
  // Completion first, then the (real) daily-streak celebration, once per session.
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "complete");
  await expect(page.getByTestId("game-final-score")).toHaveText("You got 4 out of 5");
  await expect(page.getByTestId("game-points")).toHaveText("40");
  await page.screenshot({ path: "test-results/screens/game-desktop-complete.png", fullPage: true });
  const streak = page.getByTestId("streak-dialog");
  await expect(streak).toBeVisible({ timeout: 4000 });
  await expect(streak).toContainText("1-day streak!");
  await expect(streak).toContainText("You've played today on this device.");
  await expect(streak.locator("li").first()).toContainText("Day 1 complete");
  await page.waitForTimeout(350);
  await page.screenshot({ path: "test-results/screens/game-desktop-streak.png" });
  await page.getByTestId("streak-keep-playing").click();
  await expect(streak).toHaveCount(0);

  // Play again: new questions (no repeats in the session); 5 correct in a row → +20 bonus.
  await page.getByTestId("game-play-again").click();
  r = await answer(page, true); ids.push(r.id); sidesSeen.add(r.side);
  await expect(page.getByTestId("game-points")).toHaveText("50");
  await page.getByTestId("game-next").click();
  r = await answer(page, true); ids.push(r.id); sidesSeen.add(r.side);
  await expect(page.getByTestId("game-run")).toHaveText("5");
  await expect(page.getByTestId("game-earned")).toHaveText(/\+30 points earned!/);
  await expect(page.getByTestId("game-bonus")).toHaveText("Includes a +20 bonus for 5 in a row");
  await expect(page.getByTestId("game-points")).toHaveText("80");
  await page.screenshot({ path: "test-results/screens/game-desktop-bonus.png", fullPage: true });
  expect(new Set(ids).size, ids.join(",")).toBe(ids.length);
  await page.getByTestId("game-next").click();
  await originalSide(page);
  await page.waitForTimeout(1800);
  await expect(page.getByTestId("streak-dialog")).toHaveCount(0); // not repeated this session

  // Guest progress stays on this device: a refresh restores it and awards nothing.
  await page.reload();
  await originalSide(page);
  await expect(stats(page)).toContainText("80 points");
  await expect(stats(page)).toContainText("1 day streak");
  await expect(stats(page)).toContainText("Guest · not ranked");
  await page.screenshot({ path: "test-results/screens/game-desktop-updated-stats.png" });
});

test("game: rapid clicks submit once, count once, and a slow answer never lands on a newer round", async ({ page }) => {
  const answers: Request[] = [];
  page.on("request", (q) => { if (q.url().endsWith("/api/game/answer")) answers.push(q); });
  await page.route("**/api/game/answer", async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.continue(); });
  await page.goto("/game");
  const orig = await originalSide(page);
  await choice(page, orig).click();
  const confirm = page.getByTestId("game-confirm");
  // Five clicks in the same task, before React can re-render: only the first may submit.
  await confirm.evaluate((b) => { for (let i = 0; i < 5; i++) (b as HTMLButtonElement).click(); });
  await expect(confirm).toBeDisabled();
  await expect(confirm).toHaveText(/Checking/);
  await expect(choice(page, other(orig))).toBeDisabled(); // the choice can't change mid-flight
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "correct");
  expect(answers.length).toBe(1);
  await expect(page.getByTestId("game-points")).toHaveText("10");
  await page.getByTestId("game-next").click();
  await page.getByTestId("game-next").click({ force: true, timeout: 500 }).catch(() => undefined); // can't skip the next round
  await originalSide(page);
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-set-round", "2");
  await expect(stats(page)).toContainText("10 points");
});

test("game API: random sides, no repeats until the pool is used, answers checked server-side, nothing trusted from the client", async ({ page }) => {
  await page.goto("/game");
  await originalSide(page);
  const seen: string[] = [];
  const positions = new Set<number>();
  let last: string | null = null;
  let firstToken = "";
  for (let i = 0; i < SERVED_COUNT; i++) {
    const res = await apiPost(page, "/api/game/round", { seen, last });
    expect(res.status()).toBe(200);
    const r = (await res.json()) as { round: string; questionId: string; cycled: boolean; options: { src: string }[] };
    if (!firstToken) firstToken = r.round;
    expect(r.cycled).toBe(false);
    expect(seen).not.toContain(r.questionId);
    seen.push(r.questionId); last = r.questionId;
    positions.add(r.options.findIndex((o) => REFERENCE_SRCS.has(o.src)));
  }
  expect(seen.length).toBeGreaterThanOrEqual(30); // enough for continuous play
  expect([...positions].sort()).toEqual([0, 1]); // the genuine pack moves between sides
  const again = (await (await apiPost(page, "/api/game/round", { seen, last })).json()) as { questionId: string; cycled: boolean };
  expect(again.cycled).toBe(true);
  expect(again.questionId).not.toBe(last); // never an immediate repeat

  // The answer is only revealed after a choice; client-sent extras (points, correct flags) are ignored.
  const a = await (await apiPost(page, "/api/game/answer", { round: firstToken, choice: 0, correct: true, points: 9999, bonus: 20 })).json() as Record<string, unknown>;
  expect(a.status).toBe("ok");
  expect(a.mode).toBe("guest");
  expect(a.awarded).toBeNull(); // guests: no server-verified points
  expect([0, 1]).toContain(a.correctOption);
  expect(a.correct).toBe(a.correctOption === 0);
  // Protections.
  expect((await page.request.post("/api/game/answer", { data: { round: firstToken, choice: 0 }, headers: { "content-type": "application/json" } })).status()).toBe(403); // no origin
  expect((await apiPost(page, "/api/game/answer", { round: firstToken, choice: 2 })).status()).toBe(400);
  expect((await apiPost(page, "/api/game/answer", { round: "00000000-0000-4000-8000-000000000001", choice: 0 })).status()).toBe(401); // account rounds need the account
  const tampered = firstToken.slice(0, -4) + (firstToken.endsWith("AAAA") ? "BBBB" : "AAAA");
  const t = await (await apiPost(page, "/api/game/answer", { round: tampered, choice: 0 })).json() as Record<string, unknown>;
  expect(t.status).toBe("expired");
  expect(t.correctOption).toBeNull();
  const state = await (await page.request.get("/api/game/state")).json() as Record<string, unknown>;
  expect(state.mode).toBe("guest");
  expect(JSON.stringify(state)).not.toMatch(/@|email/i);
});

test("game: registered player — server-saved points and streaks, restored after reload, real leaderboard, protected scoring", async ({ page }) => {
  test.setTimeout(120_000);
  const username = `spot_${uniq()}`;
  const email = `spot.${uniq()}@example.com`;
  await desktopScan(page, PHOTO, { email, username });
  await page.goto("/game");
  await originalSide(page);
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-mode", "account");
  await expect(stats(page)).toContainText("0 points");
  await expect(stats(page)).toContainText("Not ranked yet");
  await answer(page, true);
  await expect(page.getByTestId("game-points")).toHaveText("10");
  await expect(page.getByTestId("game-rank")).toHaveText(/^#\d+ of \d+ players?$/);
  await expect(page.getByTestId("game-daily")).toHaveText("1 day streak");
  await page.getByTestId("game-next").click();
  await answer(page, false);
  await expect(page.getByTestId("game-points")).toHaveText("10");
  await page.getByTestId("game-next").click();
  await originalSide(page);

  // Reload: restored from the server.
  await page.reload();
  await originalSide(page);
  await expect(stats(page)).toContainText("10 points");
  await expect(stats(page)).toContainText("1 day streak");
  await expect(page.getByTestId("game-rank")).toHaveText(/^#\d+ of \d+ players?$/);

  // Leaderboard: username and points, never the email.
  await stats(page).getByTestId("game-leaderboard").click();
  const lb = page.getByTestId("leaderboard-dialog");
  await expect(lb.getByTestId("leaderboard-name")).toHaveText(username);
  await expect(lb.getByTestId("leaderboard-rows")).toContainText(username);
  await expect(lb).not.toContainText(email);
  await expect(lb).not.toContainText("@");
  await expect(lb).not.toContainText("Sample leaderboard");
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/screens/game-desktop-leaderboard-registered.png" });
  await page.keyboard.press("Escape");
  await expect(lb).toHaveCount(0);

  // The round on screen becomes stale once another round is issued (e.g. a second tab): it can't score.
  const orig = await originalSide(page);
  const r2 = (await (await apiPost(page, "/api/game/round", {})).json()) as { round: string; mode: string; options: { src: string }[] };
  expect(r2.mode).toBe("account");
  await choice(page, orig).click();
  await page.getByTestId("game-confirm").click();
  await expect(page.getByTestId("game-notice")).toHaveText("That round had expired, so here's a fresh one.");
  await originalSide(page);
  await expect(stats(page)).toContainText("10 points");

  // Server-checked, idempotent scoring: client-sent points are ignored; a repeat adds nothing.
  const fresh = (await (await apiPost(page, "/api/game/round", {})).json()) as { round: string; options: { src: string }[] };
  const right = fresh.options.findIndex((o) => REFERENCE_SRCS.has(o.src));
  const first = (await (await apiPost(page, "/api/game/answer", { round: fresh.round, choice: right, points: 5000, bonus: 5000, correct: false })).json()) as { status: string; awarded: { points: number }; stats: { points: number } };
  expect([first.status, first.awarded.points, first.stats.points]).toEqual(["ok", 10, 20]);
  const repeat = (await (await apiPost(page, "/api/game/answer", { round: fresh.round, choice: right })).json()) as { status: string; stats: { points: number } };
  expect([repeat.status, repeat.stats.points]).toEqual(["duplicate", 20]);
  const flip = (await (await apiPost(page, "/api/game/answer", { round: fresh.round, choice: 1 - right })).json()) as { status: string; correct: boolean; stats: { points: number } };
  expect([flip.status, flip.correct, flip.stats.points]).toEqual(["duplicate", true, 20]);
  const state = (await (await page.request.get("/api/game/state")).json()) as { mode: string; username: string; stats: { points: number }; leaderboard: { name: string }[] };
  expect([state.mode, state.username, state.stats.points]).toEqual(["account", username, 20]);
  expect(JSON.stringify(state)).not.toContain(email);
  // Another player can't answer this account's rounds.
  const browser = page.context().browser();
  if (!browser) throw new Error("no browser");
  const stranger = await browser.newContext();
  const sp = await stranger.newPage();
  await sp.goto("/game");
  expect((await apiPost(sp, "/api/game/answer", { round: fresh.round, choice: right })).status()).toBe(401);
  await stranger.close();
});

test("game: leaderboard panel — real rows, deterministic order, empty state, opens and closes", async ({ page }) => {
  // UI behaviour with a controlled leaderboard (12 rows to scroll), then the genuine empty state.
  const rows = Array.from({ length: 12 }, (_, i) => ({ rank: i + 1, name: `player_${String(i + 1).padStart(2, "0")}`, points: 500 - i * 20 }));
  let empty = false;
  await page.route("**/api/game/state", (route) => route.fulfill({ json: { mode: "guest", username: null, stats: null, rank: null, players: empty ? 0 : 12, leaderboard: empty ? [] : rows } }));
  await page.goto("/game");
  await originalSide(page);
  await stats(page).getByTestId("game-leaderboard").click();
  const lb = page.getByTestId("leaderboard-dialog");
  await expect(lb).toBeVisible();
  await expect(lb.getByRole("heading", { name: "Leaderboard" })).toBeVisible();
  await expect(lb.getByTestId("leaderboard-name")).toHaveText("Guest");
  await expect(lb.getByTestId("leaderboard-rank")).toContainText("sign in when you verify a product");
  await expect(lb.getByRole("heading", { name: "Top spotters" })).toBeVisible();
  await expect(lb.getByTestId("leaderboard-rows").locator("li")).toHaveCount(12);
  await expect(lb.getByTestId("leaderboard-rows").locator("li").first()).toContainText("player_01");
  await expect(lb).not.toContainText("Sample leaderboard");
  await page.waitForTimeout(300);
  const body = page.getByTestId("leaderboard-body");
  expect(await body.evaluate((b) => b.scrollHeight > b.clientHeight)).toBe(true);
  await body.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => body.evaluate((b) => b.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe("hidden");
  await page.getByTestId("leaderboard-close").click();
  await expect(lb).toHaveAttribute("data-state", "closing");
  await expect(lb).toHaveCount(0);
  await expect(page.getByTestId("game-leaderboard")).toBeFocused();
  await page.getByTestId("game-leaderboard").click();
  await page.keyboard.press("Escape");
  await expect(lb).toHaveCount(0);
  await page.getByTestId("game-leaderboard").click();
  await page.mouse.click(40, 600);
  await expect(lb).toHaveCount(0);

  empty = true;
  await page.getByTestId("game-leaderboard").click();
  await expect(lb.getByTestId("leaderboard-empty")).toHaveText("No ranked players yet. Signed-in players who score points appear here.");
  await expect(lb.getByTestId("leaderboard-rows")).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/screens/game-desktop-leaderboard-empty.png" });
});

test("game: zero AI — gameplay only talks to the game endpoints", async ({ page }) => {
  const api: string[] = [];
  page.on("request", (q) => { const u = new URL(q.url()); if (u.pathname.startsWith("/api/")) api.push(u.pathname); });
  await page.goto("/game");
  for (let i = 0; i < 3; i++) { await answer(page, i % 2 === 0); await page.getByTestId("game-next").click(); }
  await originalSide(page);
  await page.getByTestId("game-leaderboard").first().click();
  await page.keyboard.press("Escape");
  const allowed = new Set(["/api/game/round", "/api/game/answer", "/api/game/state", "/api/auth/session"]);
  expect(api.filter((p) => !allowed.has(p)), api.join(",")).toEqual([]);
  expect(api).toContain("/api/game/answer");
});

/* ------------------------------------------------------------------------------------------------------ music */

test("game music: autoplays on entry when allowed; real licensed local file; one element; leaving the page stops it", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __plays: number; __created: number };
    w.__plays = 0; w.__created = 0;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) { w.__plays++; return play.call(this); };
    const NativeAudio = window.Audio;
    window.Audio = function (...args: ConstructorParameters<typeof Audio>) { w.__created++; return new NativeAudio(...args); } as unknown as typeof Audio;
  });
  await page.goto("/game");
  const audio = page.getByTestId("game-music");
  const sound = page.getByTestId("game-sound");
  const paused = () => audio.evaluate((a) => (a as HTMLAudioElement).paused);
  await expect(page.locator("audio")).toHaveCount(1);
  expect(await audio.evaluate((a) => (a as HTMLAudioElement).controls)).toBe(false);
  await expect.poll(paused).toBe(false); // the test browser allows autoplay: it starts without any interaction
  expect(await page.evaluate(() => (window as unknown as { __plays: number }).__plays)).toBe(1);
  await expect(sound).toHaveAccessibleName("Mute game music");
  await expect(sound).toHaveAttribute("data-playing", "true");
  expect(await sound.evaluate((b) => getComputedStyle(b).backgroundColor)).toBe("rgb(244, 237, 255)");
  expect(await audio.evaluate((a) => (a as HTMLAudioElement).volume)).toBeCloseTo(0.22, 2);
  expect(await audio.evaluate((a) => (a as HTMLAudioElement).loop)).toBe(true);
  await page.screenshot({ path: "test-results/screens/game-desktop-music-on.png" });

  const file = await audio.evaluate(async (a) => {
    const el = a as HTMLAudioElement;
    const res = await fetch(el.currentSrc || el.src);
    const buf = await res.arrayBuffer();
    const ctx = new OfflineAudioContext(2, 44100, 44100);
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    const d = decoded.getChannelData(0);
    let sum = 0, peak = 0; for (let i = 0; i < d.length; i++) { sum += (d[i] ?? 0) ** 2; peak = Math.max(peak, Math.abs(d[i] ?? 0)); }
    return { url: new URL(res.url).pathname, status: res.status, type: res.headers.get("content-type"), bytes: buf.byteLength, seconds: decoded.duration, rms: Math.sqrt(sum / d.length), peak };
  });
  expect(file.url).toBe("/game/audio/harmattan-breeze-loop.mp3");
  expect([file.status, file.type]).toEqual([200, "audio/mpeg"]);
  expect(file.bytes).toBeGreaterThan(100_000);
  expect(file.bytes).toBeLessThan(600_000); // compressed web audio
  expect(file.seconds).toBeGreaterThan(30);
  expect(file.rms).toBeGreaterThan(0.05); // audible…
  expect(file.peak).toBeLessThan(0.99); // …and not clipped
  const lic = await page.request.get("/game/audio/LICENSE.md");
  expect(await lic.text()).toContain("CC0 1.0");

  // Rounds change: same element, never re-created, still one track.
  const handle = await audio.elementHandle();
  for (let i = 0; i < 2; i++) { await answer(page, true); await page.getByTestId("game-next").click(); }
  await originalSide(page);
  await expect(page.locator("audio")).toHaveCount(1);
  expect(await handle?.evaluate((a) => a.isConnected)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { __created: number }).__created)).toBe(0);
  expect(await paused()).toBe(false);

  // Leaving the page (client navigation) stops it: the element is paused and gone.
  await page.evaluate(() => { (window as unknown as { __a: HTMLAudioElement | null }).__a = document.querySelector("audio"); });
  await page.locator("header a[href='/']").first().click();
  await page.waitForURL((u) => u.pathname === "/");
  expect(await page.evaluate(() => (window as unknown as { __a: HTMLAudioElement }).__a.paused)).toBe(true);
  await expect(page.locator("audio")).toHaveCount(0);
});

test("game music: blocked autoplay starts on the first interaction (once, no modal); icon shows the real state", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __plays: number; __gesture: boolean };
    w.__plays = 0; w.__gesture = false;
    for (const e of ["pointerdown", "keydown"]) window.addEventListener(e, () => { w.__gesture = true; }, true);
    const play = HTMLMediaElement.prototype.play;
    // Simulates a browser autoplay policy: play() is refused until the user has interacted with the page.
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      w.__plays++;
      return w.__gesture ? play.call(this) : Promise.reject(new DOMException("blocked", "NotAllowedError"));
    };
  });
  await page.goto("/game");
  const audio = page.getByTestId("game-music");
  const sound = page.getByTestId("game-sound");
  await originalSide(page);
  await expect(sound).toHaveAttribute("data-blocked", "true");
  await expect(sound).toHaveAttribute("data-playing", "false");
  await expect(sound).toHaveAccessibleName("Play game music"); // the icon reflects what is really happening
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => (window as unknown as { __plays: number }).__plays)).toBe(1); // no repeated attempts
  await expect(page.getByRole("dialog")).toHaveCount(0); // no activation modal
  await page.screenshot({ path: "test-results/screens/game-desktop-music-blocked.png" });

  await choice(page, "left").click(); // first eligible interaction
  await expect.poll(() => audio.evaluate((a) => (a as HTMLAudioElement).paused)).toBe(false);
  await expect(sound).toHaveAttribute("data-playing", "true");
  await expect(sound).toHaveAttribute("data-blocked", "false");
  await expect(sound).toHaveAccessibleName("Mute game music");
});

test("game music: mute persists across reloads and is never forced back on; the game works without audio", async ({ page }) => {
  await page.goto("/game");
  const audio = page.getByTestId("game-music");
  const sound = page.getByTestId("game-sound");
  const paused = () => audio.evaluate((a) => (a as HTMLAudioElement).paused);
  await expect.poll(paused).toBe(false);
  await sound.click(); // mute
  await expect.poll(paused).toBe(true);
  await expect(sound).toHaveAccessibleName("Play game music");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await expect(sound).toHaveAttribute("data-enabled", "false");
  await page.screenshot({ path: "test-results/screens/game-desktop-music-muted.png" });
  const at = await audio.evaluate((a) => (a as HTMLAudioElement).currentTime);
  await choice(page, "left").click(); // game taps don't resume a muted player
  await page.waitForTimeout(300);
  expect(await paused()).toBe(true);
  await sound.press("Enter"); // unmute: resumes from the same position
  await expect.poll(paused).toBe(false);
  expect(await audio.evaluate((a) => (a as HTMLAudioElement).currentTime)).toBeGreaterThanOrEqual(at);
  await sound.click(); // mute again, then reload
  await page.reload();
  await originalSide(page);
  await page.waitForTimeout(600);
  expect(await paused()).toBe(true); // no autoplay for a muted player
  await expect(sound).toHaveAttribute("data-enabled", "false");
  await choice(page, "right").click();
  await page.waitForTimeout(300);
  expect(await paused()).toBe(true);

  // Audio unavailable: the game is unaffected.
  await page.route("**/game/audio/*.mp3", (route) => route.fulfill({ status: 404, body: "" }));
  await page.evaluate(() => localStorage.removeItem("pova.game.music"));
  await page.reload();
  await answer(page, true);
  await expect(page.getByTestId("game-points")).toHaveText("10");
  await expect(sound).toHaveAttribute("data-playing", "false");
});

/* ------------------------------------------------------------------------------------------------ layout/nav */

test("game (switched on): reachable at /game; the nav item stays a coming-soon label; the nav stays opaque over scrolled content", async ({ page }) => {
  await page.goto("/game");
  await expect(page).toHaveURL(/\/game$/);
  await expect(page.getByRole("heading", { level: 1, name: "Spot the original" })).toBeVisible();
  await expect(page.getByTestId("nav-game")).toHaveAttribute("aria-disabled", "true"); // launch-time nav change is separate
  await expect(page.getByTestId("nav-game").locator("[href]")).toHaveCount(0);
  await expect(page.getByTestId("footer-game")).toHaveAttribute("href", "/game");
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const nav = await page.evaluate(() => {
    const h = document.querySelector("header") as HTMLElement;
    const alphas = [...getComputedStyle(h).backgroundImage.matchAll(/rgba?\(([^)]+)\)/g)].map((m) => Number((m[1] ?? "").split(",")[3] ?? 1));
    return { top: h.getBoundingClientRect().top, minAlpha: Math.min(...alphas) };
  });
  expect(nav.top).toBe(0);
  expect(nav.minAlpha).toBeGreaterThanOrEqual(0.95);
});

for (const [w, h] of [[1440, 900], [1366, 768], [1280, 720]] as const) {
  test(`game desktop ${w}×${h}: the whole first round fits one viewport, including Am I right`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/game");
    await originalSide(page);
    await choice(page, "left").click();
    await page.evaluate(() => window.scrollTo(0, 0));
    const fits = await page.evaluate(() => {
      const r = (sel: string) => document.querySelector(sel)?.getBoundingClientRect();
      const nav = document.querySelector("header")?.getBoundingClientRect();
      const stats = r('[data-testid="game-stats"]'), cards = Array.from(document.querySelectorAll('[data-testid="game-choice"]')).map((e) => e.getBoundingClientRect());
      const cta = r('[data-testid="game-confirm"]');
      return { navTop: nav?.top, statsTop: stats?.top, cardsBottom: Math.max(...cards.map((c) => c.bottom)), ctaBottom: cta?.bottom, vh: window.innerHeight, cardH: cards[0]?.height };
    });
    expect(fits.navTop).toBe(0);
    expect(fits.statsTop ?? 0).toBeGreaterThan(0);
    expect(fits.ctaBottom ?? 9999, JSON.stringify(fits)).toBeLessThanOrEqual(fits.vh);
    expect(fits.cardH ?? 0).toBeGreaterThanOrEqual(240);
    await page.screenshot({ path: `test-results/screens/game-desktop-${w}x${h}-selected.png` });
  });
}
