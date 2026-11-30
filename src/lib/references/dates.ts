/**
 * Manufacturing / expiry dates at the precision the packaging gives — usually month and year ("MFG: 08/2026"),
 * sometimes a full date, often nothing. A day is NEVER invented: a month-precision date keeps "month" as its
 * precision everywhere it is stored, displayed, extracted and compared.
 *
 * Storage (no schema change): the existing DATE column holds the first day of the period (so ordering and the
 * "expiry on or after manufacture" check keep working), and the precision is recorded beside it as a reference
 * feature ("manufactured_precision" / "expiry_precision" = "month"; absent = full date, as before).
 * Batch dates belong to one reference (one batch) — never to the product's identity, and two legitimate batches
 * having different dates is never a discrepancy.
 */
export type DatePrecision = "day" | "month";
export interface PackDate { iso: string; precision: DatePrecision }

const pad = (n: number) => String(n).padStart(2, "0");
const validYear = (y: number) => y >= 1990 && y <= 2100;
function validDay(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * Accepts what staff type or what a pack prints: "08/2026", "8-2026", "2026-08", "AUG 2026", "Aug/26" (month);
 * "15/08/2026", "2026-08-15" (day). Two-digit years are read as 20YY. Empty → null (unknown). Anything else → "invalid".
 */
export function parsePackDate(input: string | null | undefined): PackDate | null | "invalid" {
  const t = (input ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!t) return null;
  const y4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return day(Number(m[1]), Number(m[2]), Number(m[3]));
  if ((m = t.match(/^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4}|\d{2})$/))) return day(y4(m[3] ?? ""), Number(m[2]), Number(m[1]));
  if ((m = t.match(/^(\d{4})[/.\- ](\d{1,2})$/))) return month(Number(m[1]), Number(m[2]));
  if ((m = t.match(/^(\d{1,2})[/.\- ](\d{4}|\d{2})$/))) return month(y4(m[2] ?? ""), Number(m[1]));
  if ((m = t.match(/^([a-z]{3})[a-z]*[/.\- ]?(\d{4}|\d{2})$/))) {
    const i = MONTHS.indexOf(m[1] ?? "");
    return i < 0 ? "invalid" : month(y4(m[2] ?? ""), i + 1);
  }
  return "invalid";
}
function day(y: number, mo: number, d: number): PackDate | "invalid" {
  return validYear(y) && mo >= 1 && mo <= 12 && validDay(y, mo, d) ? { iso: `${y}-${pad(mo)}-${pad(d)}`, precision: "day" } : "invalid";
}
function month(y: number, mo: number): PackDate | "invalid" {
  return validYear(y) && mo >= 1 && mo <= 12 ? { iso: `${y}-${pad(mo)}-01`, precision: "month" } : "invalid";
}

/** For display and form values: "08/2026" (month) or "15/08/2026" (day). */
export function formatPackDate(iso: string | Date | null | undefined, precision: DatePrecision | null | undefined = "day"): string {
  if (!iso) return "";
  const s = typeof iso === "string" ? iso.slice(0, 10) : new Date(iso).toISOString().slice(0, 10);
  const [y, mo, d] = s.split("-");
  return precision === "month" ? `${mo}/${y}` : `${d}/${mo}/${y}`;
}

/**
 * Expiry may not be before manufacture, compared at the coarser of the two precisions (08/2026 vs 15/08/2026 is
 * fine: same month). Returns true when the order is impossible.
 */
export function expiryBeforeManufacture(made: PackDate | null, expires: PackDate | null): boolean {
  if (!made || !expires) return false;
  const coarse = made.precision === "month" || expires.precision === "month";
  const k = (p: PackDate) => (coarse ? p.iso.slice(0, 7) : p.iso);
  return k(expires) < k(made);
}

/** From an extraction: month + year (+ day only if printed). Never fills in a missing day or month. */
export function packDateFromParts(p: { year: number | null; month: number | null; day: number | null } | null | undefined): PackDate | null {
  if (!p?.year || !p.month) return null;
  const r = p.day ? day(p.year, p.month, p.day) : month(p.year, p.month);
  return r === "invalid" ? null : r;
}
