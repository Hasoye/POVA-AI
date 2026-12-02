import path from "node:path";
import type { Page } from "@playwright/test";
import { expect } from "../pw";

/**
 * Phase 35 guided upload grid — one scenario, run on desktop (upload page) and on mobile (gallery, opened from the
 * camera screen). Dev AI stand-in only (fictional): product.jpg = Demo Dairy front · genuine-back.jpg = its back ·
 * plum (120,40,90) = a glossy pouch front with LOCAL glare (name + brand legible, barcode area under glare) ·
 * pale grey (205,205,210) = washed out by glare, nothing legible.
 */
export const FRONT = path.join(import.meta.dirname, "..", "fixtures", "product.jpg");
export const BACK = path.join(import.meta.dirname, "..", "fixtures", "real", "genuine-back.jpg");

/** A label-like photo in one colour with a white reflection over part of it (share of the height). */
export async function glossyPng(page: Page, fill: string, name: string, glare = 0.25, layout = 0) {
  const bytes = await page.evaluate(async ([f, g, lay]) => {
    const c = document.createElement("canvas"); c.width = 800; c.height = 1000;
    const x = c.getContext("2d"); if (!x) throw new Error("no canvas");
    x.fillStyle = f as string; x.fillRect(0, 0, 800, 1000);
    // Label-like text in a darker and a lighter shade of the same colour (sharp detail; the mean colour stays the fill).
    const [r, g2, b2] = ((f as string).match(/\d+/g) ?? []).map(Number) as [number, number, number];
    x.font = "28px sans-serif";
    const shade = Math.min(45, 240 - Math.max(r, g2, b2)); // the lighter shade never looks like a reflection
    const step = lay ? 70 : 48; // a different layout is a different photo (not a near-duplicate)
    for (let y = 60, i = 0; y < 1000; y += step, i++) {
      const d = i % 2 ? shade : -shade;
      x.fillStyle = `rgb(${r + d},${g2 + d},${b2 + d})`;
      x.fillText(lay ? "WASHED  OUT  LABEL" : "DEMO DAIRY YOGHURT DRINK NET WT", lay ? 120 : 40, y);
    }
    x.fillStyle = "#ffffff"; x.fillRect(lay ? 0 : 420, lay ? 500 : 0, 380, 1000 * (g as number)); // a local reflection
    const b = await new Promise<Blob>((r) => c.toBlob((bb) => bb && r(bb), "image/png"));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  }, [fill, glare, layout] as const);
  return { name, mimeType: "image/png", buffer: Buffer.from(bytes) };
}

const boxStyle = (page: Page, id: string) => page.getByTestId(id).evaluate((el) => {
  const s = getComputedStyle(el); const b = el.querySelector("button") as HTMLElement; const bs = getComputedStyle(b);
  const icon = el.querySelector("img")?.getBoundingClientRect();
  return { border: `${s.borderStyle} ${s.borderWidth} ${s.borderColor}`, radius: s.borderRadius, bg: s.backgroundColor, btnBg: bs.backgroundColor,
    font: getComputedStyle(el.querySelector('[class*="viewLabel"]') as HTMLElement).font, icon: `${icon?.width}x${icon?.height}`, width: Math.round(el.getBoundingClientRect().width) };
});

async function choose(page: Page, slot: string, file: Parameters<ReturnType<Page["getByTestId"]>["setInputFiles"]>[0]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId(`slot-${slot}`).getByRole("button").click();
  await (await chooser).setFiles(file as never);
}

type Box = { x: number; y: number; width: number; height: number };
/**
 * Phase 37 layout: Front, Back, Left, Right, Top, Bottom in reading order — ONE row of six on wide screens (≥ 900 px),
 * three per row on intermediate widths, two per row on phones. All tops of a row equal, columns aligned.
 */
export async function expectGridRows(page: Page, boxes: Box[]) {
  const w = page.viewportSize()?.width ?? 1440;
  const cols = w >= 900 ? 6 : w >= 600 ? 3 : 2;
  for (let i = 0; i < boxes.length; i++) {
    const row = Math.floor(i / cols), col = i % cols;
    const first = boxes[row * cols] as Box, top = boxes[col] as Box;
    expect(Math.abs((boxes[i] as Box).y - first.y), `item ${i} on row ${row}`).toBeLessThan(2);
    expect(Math.abs((boxes[i] as Box).x - top.x), `item ${i} in column ${col}`).toBeLessThan(2);
    if (col > 0) expect((boxes[i] as Box).x).toBeGreaterThan((boxes[i - 1] as Box).x);
    if (row > 0) expect((boxes[i] as Box).y).toBeGreaterThan((boxes[(row - 1) * cols] as Box).y);
  }
  // Verify now (when offered) is BELOW the whole grid, never beside it.
  const grid = await page.getByTestId("view-grid").boundingBox();
  const cta = page.getByTestId("verify-now");
  if (await cta.count()) {
    const c = await cta.boundingBox();
    expect(c && grid && c.y >= grid.y + grid.height - 1).toBe(true);
  }
}

/** Guidance is plain left-aligned text above the grid; no panel or extra upload button under it (Phase 36). */
export async function expectGuidanceAbove(page: Page, title: string | RegExp, reason: string) {
  const g = page.getByTestId("upload-guidance");
  await expect(g.getByTestId("next-title")).toHaveText(title);
  await expect(g.getByTestId("next-reason")).toHaveText(reason);
  const [gb, grid] = [await g.boundingBox(), await page.getByTestId("view-grid").boundingBox()];
  expect(gb && grid && gb.y + gb.height <= grid.y + 1).toBe(true);
  const st = await g.getByTestId("next-title").evaluate((e) => ({ size: parseFloat(getComputedStyle(e).fontSize), align: getComputedStyle(e).textAlign, bg: getComputedStyle(e.parentElement as HTMLElement).backgroundColor }));
  const narrow = (page.viewportSize()?.width ?? 1440) <= 767;
  expect(st.size).toBe(narrow ? 14 : 16); // the old panel heading was 16 / 18 px
  expect(["left", "start"]).toContain(st.align);
  expect(st.bg).toBe("rgba(0, 0, 0, 0)"); // no card or coloured background
  await expect(page.getByTestId("next-action")).toHaveCount(0);
  await expect(page.getByTestId("upload-button")).toHaveCount(0);
  await expect(page.locator('[class*="nextRow"]')).toHaveCount(0);
}

export async function guidedGridScenario(page: Page, tag: string) {
  let uploads = 0, extracts = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/scans\/[^/]+\/images$/.test(r.url())) uploads++;
    if (r.method() === "POST" && /\/api\/admin\/extract$/.test(r.url())) extracts++;
  });
  const grid = page.getByTestId("view-grid");
  // 17–19, 27: only Front and Back first; Front is "Needed next".
  await expect(grid.locator("> li")).toHaveCount(2);
  await expect(page.getByTestId("slot-front")).toContainText("Needed next");
  await expect(page.getByTestId("slot-back")).toContainText("Required");
  for (const k of ["left", "right", "top", "bottom"]) await expect(page.getByTestId(`slot-${k}`)).toHaveCount(0);
  await expect(page.getByTestId("ai-checks")).toBeHidden(); // 40
  const required = await boxStyle(page, "slot-back");
  await page.screenshot({ path: `test-results/screens/phase35-${tag}-initial.png`, fullPage: true });

  await choose(page, "front", FRONT);
  await expect(page.locator('[data-testid="view-card"][data-slot="front"]')).toBeVisible();
  // Phase 36: the next step is text ABOVE the grid (left-aligned, heading 2px smaller than the old panel heading); the
  // old panel under the grid and its second upload button are gone.
  await expectGuidanceAbove(page, /^Next: Back of the/, "We need the barcode and manufacturer details.");
  await page.screenshot({ path: `test-results/screens/phase36-${tag}-guidance-after-front.png`, fullPage: true });
  for (const k of ["left", "right", "top", "bottom"]) await expect(page.getByTestId(`slot-${k}`)).toHaveCount(0); // 19
  await choose(page, "back", BACK);
  await expect(page.locator('[data-testid="view-card"][data-slot="back"]')).toBeVisible();
  // 20–26: the four optional boxes, in the grid, same box, "(optional)" labels, no "Needed next".
  const labels = { left: "Left (optional)", right: "Right (optional)", top: "Top (optional)", bottom: "Bottom (optional)" };
  for (const [k, l] of Object.entries(labels)) {
    await expect(page.getByTestId(`slot-${k}`)).toHaveText(l);
    expect(await boxStyle(page, `slot-${k}`), k).toEqual(required);
  }
  expect(uploads).toBe(2); // 39: showing the boxes sends nothing
  // Evidence suffices (Verify now) — the sides are offered as optional, never required.
  await expect(page.getByTestId("verify-now")).toBeVisible();
  await expectGuidanceAbove(page, "Next: Left of the package (optional)", "We need more details, if available.");
  const pos = async (id: string) => (await page.locator(id).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const f = await pos('[data-testid="view-card"][data-slot="front"]'), b = await pos('[data-testid="view-card"][data-slot="back"]');
  const l = await pos('[data-testid="slot-left"]'), r = await pos('[data-testid="slot-right"]');
  const t = await pos('[data-testid="slot-top"]'), bo = await pos('[data-testid="slot-bottom"]');
  await expectGridRows(page, [f, b, l, r, t, bo]);
  await expect(page.getByTestId("optional-views")).toHaveCount(0); // 28
  await page.screenshot({ path: `test-results/screens/phase35-${tag}-expanded.png`, fullPage: true });

  // 3, 4, 10: a glossy front with local glare, added as the LEFT view: kept, legible values shown, the hidden detail named.
  await choose(page, "left", await glossyPng(page, "rgb(120,40,90)", "glossy.png", 0.3));
  const partial = page.locator('[data-testid="view-card"][data-slot="left"]');
  await expect(partial).toHaveAttribute("data-state", "partial");
  await expect(partial.getByTestId("view-partial")).toHaveText("Partly readable");
  await expect(partial.locator('[data-detail="brand"][data-state="read"]')).toContainText("Demo Dairy");
  await expect(partial.locator('[data-detail="product_name"][data-state="read"]')).toContainText("Yoghurt Drink");
  await expect(partial.locator('[data-detail="net_content"]')).toHaveCount(0); // 6: not read → not invented
  await expect(partial.locator('[data-detail="barcode"]')).toContainText("unclear");
  await expect(partial.getByTestId("view-guidance")).toHaveText("Reduce glare over the barcode");
  await expect(partial.getByTestId("replace-view")).toHaveText("Replace"); // never forced to retry
  await expect(page.getByTestId("next-title")).toHaveText("Next: Right of the package (optional)"); // follows what's filled

  // 7, 8: washed out → unusable: one specific instruction, Retry on one line, delete visible.
  await choose(page, "right", await glossyPng(page, "rgb(205,205,210)", "washed.png", 0.3, 1));
  const bad = page.locator('[data-testid="view-card"][data-slot="right"]');
  await expect(bad).toHaveAttribute("data-state", "unusable");
  await expect(bad.getByTestId("view-guidance")).toHaveText("Reduce glare over the product name");
  await expect(bad.getByTestId("view-details")).toHaveCount(0);
  const retry = bad.getByTestId("next-action");
  await expect(retry).toHaveText("Retry image");
  const rb = await retry.evaluate((e) => ({ h: e.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(e).lineHeight) || 16, sw: e.scrollWidth, cw: e.clientWidth }));
  expect(rb.h).toBeLessThan(44); // one line (37)
  expect(rb.sw).toBeLessThanOrEqual(rb.cw + 1);
  await expect(bad.getByTestId("remove-view")).toBeVisible(); // 38
  const rm = await bad.getByTestId("remove-view").boundingBox();
  expect(rm?.height ?? 0).toBeGreaterThanOrEqual(30); // touch target kept
  await page.screenshot({ path: `test-results/screens/phase35-${tag}-partial-and-unusable.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  // 14, 15, 35: removing the Front keeps every other photo and its readings; the Front box comes back as needed next.
  await page.locator('[data-testid="view-card"][data-slot="front"]').getByTestId("remove-view").click();
  await expect(page.getByTestId("slot-front")).toContainText("Needed next");
  await expect(partial).toHaveAttribute("data-state", "partial");
  await expect(partial.locator('[data-detail="brand"]')).toContainText("Demo Dairy");
  await expect(page.locator('[data-testid="view-card"][data-slot="back"]')).toBeVisible();
  await expect(page.getByTestId("slot-top")).toBeVisible(); // optional sides stay
  expect(extracts).toBe(0);
}
