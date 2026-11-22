import { expect, test } from "./pw";
import type { Page } from "@playwright/test";

// Deterministic answers (src/lib/game/rounds.ts): original is left, right, right, left, right.
const ORIGINAL = ["left", "right", "right", "left", "right"] as const;
const other = (s: "left" | "right") => (s === "left" ? "right" : "left");
const choice = (page: Page, side: string) => page.locator(`[data-testid="game-choice"][data-side="${side}"]`);

async function answer(page: Page, round: number, correct: boolean) {
  const side = ORIGINAL[round - 1] as "left" | "right";
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-round", String(round));
  await choice(page, correct ? side : other(side)).click();
  await page.getByTestId("game-confirm").click();
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", correct ? "correct" : "incorrect");
}

test("game: default state, selection and confirmation (no submit until Am I right)", async ({ page }) => {
  await page.goto("/game");
  await expect(page.getByRole("heading", { level: 1, name: "Spot the original" })).toBeVisible();
  await expect(page.getByText("One of these products is authentic. Tap the one you think is original.")).toBeVisible();
  await expect(page.getByTestId("game-stats")).toContainText("12 points");
  await expect(page.getByTestId("game-stats")).toContainText("#34 of 5,812 players");
  await expect(page.getByTestId("game-stats")).toContainText("6 days streak");
  const choices = page.getByTestId("game-choice");
  await expect(choices).toHaveCount(2);
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0); // nothing selected initially
  await expect(page.getByTestId("game-confirm")).toHaveCount(0);
  // Desktop: side by side.
  const [a, b] = [await choices.nth(0).boundingBox(), await choices.nth(1).boundingBox()];
  expect(Math.abs((a?.y ?? 0) - (b?.y ?? 1))).toBeLessThan(2);
  expect((b?.x ?? 0)).toBeGreaterThan((a?.x ?? 0) + (a?.width ?? 0));
  // The answer isn't leaked through image names or alt text.
  for (const src of await page.locator('[data-testid="game-choice"] img').evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src)))
    expect(src).not.toMatch(/genuine|counterfeit|fake|original/i);
  await page.screenshot({ path: "test-results/screens/game-desktop-default.png", fullPage: true });

  await choice(page, "right").click();
  await expect(choice(page, "right")).toHaveAttribute("aria-checked", "true");
  await expect(choice(page, "left")).toHaveAttribute("aria-checked", "false");
  await choice(page, "left").click(); // can change mind
  await expect(choice(page, "left")).toHaveAttribute("aria-checked", "true");
  await expect(choice(page, "right")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "choose"); // still not submitted
  await expect(page.getByTestId("game-confirm")).toHaveText(/Am I right/);
  await page.screenshot({ path: "test-results/screens/game-desktop-selected.png", fullPage: true });
  // Keyboard: products are real buttons.
  await choice(page, "right").focus();
  await page.keyboard.press("Space");
  await expect(choice(page, "right")).toHaveAttribute("aria-checked", "true");
});

test("game: Am I right shows the result first; streak only after the whole game, once per session", async ({ page }) => {
  await page.goto("/game");
  await answer(page, 1, true);
  // Result first — nothing interrupts the feedback.
  await expect(page.getByTestId("game-result-title")).toHaveText(/Yes!\s*You spotted the original\./);
  await expect(page.getByTestId("game-earned")).toHaveText(/\+10 points earned!/);
  await expect(page.getByTestId("game-points")).toHaveText("22");
  await page.waitForTimeout(1600); // longer than the completion delay: still no streak mid-game
  await expect(page.getByTestId("streak-dialog")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/game-desktop-correct.png", fullPage: true });

  await page.getByTestId("game-next").click();
  await answer(page, 2, false);
  await expect(page.getByTestId("game-result-title")).toHaveText(/Oh no!\s*That is not the original\./);
  await expect(page.getByTestId("game-fake-card")).toBeVisible();
  await expect(page.getByText("Fake", { exact: true })).toBeVisible();
  await expect(page.getByText("Original", { exact: true })).toBeVisible();
  const diffs = page.getByTestId("game-differences");
  await expect(diffs.getByRole("heading", { name: "Key differences" })).toBeVisible();
  await expect(diffs.locator("li")).toHaveCount(3);
  await expect(diffs).toContainText("Manufacturer details");
  await expect(page.getByTestId("streak-dialog")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/game-desktop-incorrect.png", fullPage: true });

  // Try again: same round, unanswered, score unchanged, no reload.
  await page.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));
  await page.getByTestId("game-try-again").click();
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "choose");
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-round", "2");
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.getByTestId("game-stats")).toContainText("22 points");
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
  await answer(page, 2, true);
  await expect(page.getByTestId("game-earned")).toContainText("No points on a retry");
  await expect(page.getByTestId("game-points")).toHaveText("22");

  await page.getByTestId("game-next").click(); // Next round advances exactly one round
  await answer(page, 3, true);
  await expect(page.getByTestId("game-points")).toHaveText("32");
  await page.getByTestId("game-next").click();
  await answer(page, 4, false);
  await expect(page.getByTestId("game-differences")).toContainText("250 ml");
  await page.getByTestId("game-next").click();
  await answer(page, 5, false);
  await expect(page.getByTestId("game-differences")).toContainText("A barcode identifies the claimed product. A barcode alone does not prove authenticity.");
  await expect(page.getByTestId("streak-dialog")).toHaveCount(0); // last result isn't interrupted either
  await page.getByTestId("game-next").click();

  // Completion screen first, then the streak celebration.
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "complete");
  await expect(page.getByTestId("game-result-title")).toHaveText("Nice eye.");
  await expect(page.getByTestId("game-final-score")).toHaveText("You got 2 out of 5"); // rounds 1 and 3 (round 2 was a retry)
  await expect(page.getByTestId("streak-dialog")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/game-desktop-complete.png", fullPage: true });
  const streak = page.getByTestId("streak-dialog");
  await expect(streak).toBeVisible({ timeout: 4000 });
  await expect(streak).toHaveAttribute("aria-modal", "true");
  await expect(streak).toContainText("6-day streak!");
  await expect(streak).toContainText("You've correctly spotted originals for 6 days straight.");
  await page.waitForTimeout(350);
  await page.screenshot({ path: "test-results/screens/game-desktop-streak.png" });
  await page.getByTestId("streak-keep-playing").click();
  await expect(streak).toHaveCount(0);
  await expect(page.getByTestId("game-verify")).toHaveAttribute("href", "/scan");

  // Play again resets the game; finishing again doesn't repeat the streak in this session.
  await page.getByTestId("game-play-again").click();
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "choose");
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-round", "1");
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  for (let r = 1; r <= 5; r++) {
    await answer(page, r, true);
    await page.getByTestId("game-next").click();
  }
  await expect(page.getByTestId("game-final-score")).toHaveText("You got 5 out of 5");
  await page.waitForTimeout(1800);
  await expect(page.getByTestId("streak-dialog")).toHaveCount(0);
});

for (const [w, h] of [[1440, 900], [1366, 768], [1280, 720]] as const) {
  test(`game desktop ${w}×${h}: the whole first round fits one viewport, including Am I right`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/game");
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
    expect(fits.cardH ?? 0).toBeGreaterThanOrEqual(240); // still comfortably inspectable
    await page.screenshot({ path: `test-results/screens/game-desktop-${w}x${h}-selected.png` });
  });
}

test("game music: preference on, first interaction calls play(), mute/unmute resume, one audio element, real local file", async ({ page }) => {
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
  const time = () => audio.evaluate((a) => (a as HTMLAudioElement).currentTime);
  const plays = () => page.evaluate(() => (window as unknown as { __plays: number }).__plays);

  // Music control: the lavender P.O.V.A button (not native controls); preference starts ON; nothing plays before a gesture.
  await expect(page.locator("audio")).toHaveCount(1);
  expect(await audio.evaluate((a) => (a as HTMLAudioElement).controls)).toBe(false);
  expect(await sound.evaluate((b) => getComputedStyle(b).backgroundColor)).toBe("rgb(244, 237, 255)");
  await expect(sound).toHaveAccessibleName("Mute game music");
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  expect(await paused()).toBe(true);
  expect(await plays()).toBe(0);

  // The source is the real local file, served correctly, decodable and not silent.
  const file = await audio.evaluate(async (a) => {
    const el = a as HTMLAudioElement;
    const res = await fetch(el.currentSrc || el.src);
    const buf = await res.arrayBuffer();
    const ctx = new OfflineAudioContext(1, 44100, 44100);
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    const d = decoded.getChannelData(0);
    let sum = 0; for (let i = 0; i < d.length; i++) sum += (d[i] ?? 0) ** 2;
    return { url: new URL(res.url).pathname, status: res.status, type: res.headers.get("content-type"), bytes: buf.byteLength, seconds: decoded.duration, rms: Math.sqrt(sum / d.length) };
  });
  expect(file.url).toBe("/game/audio/spot-the-original-loop.mp3");
  expect(file.status).toBe(200);
  expect(file.type).toMatch(/audio\/mpeg/);
  expect(file.bytes).toBeGreaterThan(50_000);
  expect(file.seconds).toBeGreaterThan(15);
  expect(file.rms).toBeGreaterThan(0.1); // clearly audible, not a silent/near-silent file

  // First meaningful interaction → play() → actually playing.
  await choice(page, "left").click();
  expect(await plays()).toBe(1);
  await expect.poll(paused).toBe(false);
  await expect.poll(time).toBeGreaterThan(0.3);
  expect(await audio.evaluate((a) => (a as HTMLAudioElement).volume)).toBeCloseTo(0.25, 2);
  expect(await audio.evaluate((a) => (a as HTMLAudioElement).loop)).toBe(true);

  // Mute → paused, label flips; further game taps don't resume it.
  await sound.click();
  await expect.poll(paused).toBe(true);
  await expect(sound).toHaveAccessibleName("Play game music");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  const at = await time();
  await choice(page, "right").click();
  await page.waitForTimeout(300);
  expect(await paused()).toBe(true);

  // Unmute (keyboard) → resumes from the same position, not from zero.
  await sound.press("Enter");
  await expect.poll(paused).toBe(false);
  expect(await time()).toBeGreaterThanOrEqual(at);
  await expect(sound).toHaveAccessibleName("Mute game music");

  // Several rounds: still exactly one element, never re-created, one track playing on.
  const handle = await audio.elementHandle();
  for (let r = 1; r <= 3; r++) {
    await page.getByTestId("game-confirm").click();
    await page.getByTestId("game-next").click();
    await choice(page, "left").click();
  }
  await expect(page.locator("audio")).toHaveCount(1);
  expect(await handle?.evaluate((a) => a.isConnected)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { __created: number }).__created)).toBe(0);
  expect(await paused()).toBe(false);
  expect(await time()).toBeGreaterThan(at);
  // No extra play() calls while already playing (each tap is a no-op once music runs).
  const before = await plays();
  await choice(page, "right").click();
  expect(await plays()).toBe(before);
});

test("game music: pressing the music button first also starts the music; no dev indicator or stray floating icon", async ({ page }) => {
  await page.goto("/game");
  const audio = page.getByTestId("game-music");
  await page.getByTestId("game-sound").click();
  await expect.poll(() => audio.evaluate((a) => (a as HTMLAudioElement).paused)).toBe(false);
  await expect(page.getByTestId("game-sound")).toHaveAccessibleName("Mute game music");
  // The only floating round control is the music button.
  await expect(page.locator("nextjs-portal, [data-nextjs-dev-tools-button], [data-next-badge]")).toHaveCount(0);
  const roundButtons = await page.locator("main button").evaluateAll((els) =>
    els.filter((e) => getComputedStyle(e).borderRadius === "50%").map((e) => e.getAttribute("data-testid")));
  expect(roundButtons).toEqual(["game-sound"]);
});

test("game: leaderboard panel opens and closes (button, Escape, outside click)", async ({ page }) => {
  await page.goto("/game");
  await page.getByTestId("game-leaderboard").click();
  const lb = page.getByTestId("leaderboard-dialog");
  await expect(lb).toBeVisible();
  await expect(lb.getByRole("heading", { name: "Leaderboard" })).toBeVisible();
  await expect(lb).toContainText("#34 of 5,812 players");
  await expect(lb.getByRole("heading", { name: "Top spotters" })).toBeVisible();
  await expect(lb.getByTestId("leaderboard-rows").locator("li")).toHaveCount(12);
  await expect(lb).toHaveAttribute("data-state", "open");
  await expect(lb).toContainText("Sample leaderboard");
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/screens/game-desktop-leaderboard.png" });
  // Title stays; the list scrolls inside the panel; the page behind is locked.
  const body = page.getByTestId("leaderboard-body");
  expect(await body.evaluate((b) => b.scrollHeight > b.clientHeight)).toBe(true);
  await body.hover();
  await page.mouse.wheel(0, 400);
  await expect.poll(() => body.evaluate((b) => b.scrollTop)).toBeGreaterThan(0);
  await expect(lb.getByRole("heading", { name: "Leaderboard" })).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe("hidden");
  await page.getByTestId("leaderboard-close").click();
  await expect(lb).toHaveAttribute("data-state", "closing"); // reverse animation runs before it unmounts
  await expect(lb).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe("hidden");
  await expect(page.getByTestId("game-leaderboard")).toBeFocused(); // focus returns to the opener
  await page.getByTestId("game-leaderboard").click();
  await page.keyboard.press("Escape");
  await expect(lb).toHaveCount(0);
  await page.getByTestId("game-leaderboard").click();
  await page.mouse.click(40, 600); // outside the panel
  await expect(lb).toHaveCount(0);
});

test("game: Play game links to /game; the nav stays opaque over scrolled content", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("nav-game")).toHaveAttribute("href", "/game");
  await expect(page.getByTestId("footer-game")).toHaveAttribute("href", "/game");
  await page.getByTestId("nav-game").click();
  await page.waitForURL(/\/game$/);
  await expect(page.getByTestId("nav-game")).toHaveAttribute("aria-current", "page");
  // Nav stays put and opaque while content scrolls under it.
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
