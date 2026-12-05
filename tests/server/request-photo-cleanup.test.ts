import { describe, expect, it } from "vitest";
import { cleanupOrphanRequestPhotos, type StoredPhoto } from "@/lib/request-photo-cleanup";

/** Phase 40A release candidate — orphaned Product Not Found photo cleanup (pure logic; the CLI is tested end to end). */
const NOW = Date.parse("2026-12-05T12:00:00Z");
const H = 3_600_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const photo = (req: number, n: number, ageH: number | null): StoredPhoto => ({ path: `${id(req)}/${id(1000 + n)}.jpg`, createdAt: ageH === null ? null : NOW - ageH * H });

function deps(objects: StoredPhoto[], committedIds: number[] = [], referenced: string[] = [], afterFirstCheck?: () => void) {
  const removed: string[] = [];
  let checks = 0;
  return {
    removed,
    d: {
      list: async () => objects,
      committed: async (ids: string[], paths: string[]) => {
        if (checks++ === 1) afterFirstCheck?.();
        return { requestIds: new Set(ids.filter((x) => committedIds.map(id).includes(x))), paths: new Set(paths.filter((p) => referenced.includes(p))) };
      },
      remove: async (p: string[]) => { removed.push(...p); }
    }
  };
}

describe("orphaned request photo cleanup", () => {
  it("dry run (default) deletes nothing and reports what it would remove", async () => {
    const { d, removed } = deps([photo(1, 1, 30)]);
    const r = await cleanupOrphanRequestPhotos(d, { now: NOW });
    expect(removed).toEqual([]);
    expect(r).toMatchObject({ apply: false, orphaned: 1, deleted: 0, graceHours: 24 });
    expect(r.sample).toEqual([photo(1, 1, 30).path]);
  });
  it("never deletes photos of a committed request (even without photo rows), referenced photos, young or undated ones", async () => {
    const objs = [photo(1, 1, 30), photo(2, 2, 30), photo(3, 3, 2), photo(4, 4, null), photo(5, 5, 30)];
    const { d, removed } = deps(objs, [1], [photo(2, 2, 30).path]);
    const r = await cleanupOrphanRequestPhotos(d, { now: NOW, apply: true });
    expect(removed).toEqual([photo(5, 5, 30).path]);
    expect(r).toMatchObject({ scanned: 5, tooRecent: 2, keptCommitted: 2, orphaned: 1, deleted: 1 });
  });
  it("re-checks immediately before deleting: a request that committed meanwhile keeps its photos", async () => {
    const committed: number[] = [];
    const { d, removed } = deps([photo(7, 1, 30), photo(8, 2, 30)], committed, [], () => committed.push(7));
    const r = await cleanupOrphanRequestPhotos(d, { now: NOW, apply: true });
    expect(removed).toEqual([photo(8, 2, 30).path]);
    expect(r.savedMeanwhile).toBe(1);
  });
  it("unrecognised object names are reported and never touched", async () => {
    const { d, removed } = deps([{ path: "notes.txt", createdAt: NOW - 100 * H }, { path: `${id(1)}/../x.jpg`, createdAt: NOW - 100 * H }]);
    const r = await cleanupOrphanRequestPhotos(d, { now: NOW, apply: true });
    expect(removed).toEqual([]);
    expect(r.unrecognised).toBe(2);
  });
  it("is bounded: at most maxDeletes per run, the rest deferred", async () => {
    const { d, removed } = deps(Array.from({ length: 10 }, (_, i) => photo(100 + i, i, 48)));
    const r = await cleanupOrphanRequestPhotos(d, { now: NOW, apply: true, maxDeletes: 3 });
    expect(removed).toHaveLength(3);
    expect(r.deferred).toBe(7);
  });
  it("refuses a grace period under one hour", async () => {
    const { d } = deps([]);
    await expect(cleanupOrphanRequestPhotos(d, { graceMs: 10 * 60_000 })).rejects.toThrow(/at least 1 hour/);
  });
});
