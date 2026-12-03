import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

/**
 * Test-only answer key. The browser never receives answers; tests derive them from the repo's question bank
 * (src/lib/game/question-bank.json + the two published legacy fixtures), matching the image shown on each side.
 */
const bank = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../src/lib/game/question-bank.json"), "utf8")) as { id: string; reference: { src: string }; simulated: { src: string } }[];
export const REFERENCE_SRCS = new Set([...bank.map((q) => q.reference.src), "/game/p-bab94a0f.jpg", "/game/p-9d89ab71.jpg"]);
export const SIMULATED_SRCS = new Set([...bank.map((q) => q.simulated.src), "/game/p-e55b67e0.jpg", "/game/p-e90dc4c6.jpg"]);
export const SERVED_COUNT = bank.length + 2;

export type Side = "left" | "right";
export const other = (s: Side): Side => (s === "left" ? "right" : "left");
export const choice = (page: Page, side: Side) => page.locator(`[data-testid="game-choice"][data-side="${side}"]`);

/** Waits for a playable round and returns the side showing the (simulated) genuine pack. */
export async function originalSide(page: Page): Promise<Side> {
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", "choose");
  const srcs = await page.locator('[data-testid="game-choice"] img').evaluateAll((els) => els.map((e) => new URL((e as HTMLImageElement).src).pathname));
  expect(srcs).toHaveLength(2);
  const i = srcs.findIndex((s) => REFERENCE_SRCS.has(s));
  expect(i, `one option must be a known reference (${srcs.join(", ")})`).toBeGreaterThanOrEqual(0);
  expect(SIMULATED_SRCS.has(srcs[1 - i] as string)).toBe(true);
  return i === 0 ? "left" : "right";
}

/** Answers the current round correctly or not; returns the question id. */
export async function answer(page: Page, correct: boolean): Promise<{ id: string; side: Side }> {
  const orig = await originalSide(page);
  const id = (await page.getByTestId("game-page").getAttribute("data-round")) ?? "";
  const side = correct ? orig : other(orig);
  await choice(page, side).click();
  await page.getByTestId("game-confirm").click();
  await expect(page.getByTestId("game-page")).toHaveAttribute("data-phase", correct ? "correct" : "incorrect");
  return { id, side: orig };
}

/** Same-origin JSON POST from the page's context (as the app itself sends it). */
export async function apiPost(page: Page, url: string, body: unknown, headers: Record<string, string> = {}) {
  const origin = new URL(page.url() || "http://localhost:3100").origin;
  return page.request.post(url, { data: body, headers: { origin, "content-type": "application/json", ...headers } });
}
