import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { anomalyTitle, EVIDENCE_SOURCES, evidenceSummary, PATTERN_STATUS, patternTitle } from "@/lib/admin/presentation";


// The Intelligence server actions are tested in reference-intake.test.ts, which shares the mocked DB/storage.
describe("intelligence presentation", () => {
  it("names a detected difference in plain words (no group:field codes)", () => {
    expect(anomalyTitle("packaging:logo_position")).toBe("Logo position repeatedly different");
    expect(anomalyTitle("text:spelling")).toBe("Spelling repeatedly different");
    expect(anomalyTitle("identity:net_content")).toBe("Size repeatedly different");
    expect(anomalyTitle("text:some_new_field")).toBe("Some new field repeatedly different");
    expect(patternTitle("Emerging pattern: packaging:logo_position")).toBe("Logo position repeatedly different"); // older promoted titles
    expect(patternTitle("Incorrect logo spacing")).toBe("Incorrect logo spacing");
  });

  it("summarises evidence on one line; reposts are shown but never as independent sources", () => {
    const none = { clusterScans: 0, clusterUsers: 0, customerReports: 0, publicSources: 0, reposts: 0, manualSources: [], photos: 0 };
    expect(evidenceSummary(none)).toBe("Staff note");
    expect(evidenceSummary({ ...none, clusterScans: 9, clusterUsers: 6, manualSources: ["physical_sample"] })).toBe("9 scans (6 users) + Physical sample");
    expect(evidenceSummary({ ...none, publicSources: 3, reposts: 2 })).toBe("1 online source + 2 reposts (not independent)");
    expect(evidenceSummary({ ...none, publicSources: 1, reposts: 1 })).toBe("1 repost (not independent)");
    expect(evidenceSummary({ ...none, customerReports: 1, photos: 2, manualSources: ["social_media", "social_media"] })).toBe("1 customer report + Social media + 2 photos");
  });

  it("asks for a link / repost only for sources that can be online — never for a physical sample", () => {
    expect(EVIDENCE_SOURCES.find((s) => s.key === "physical_sample")?.online).toBe(false);
    expect(EVIDENCE_SOURCES.find((s) => s.key === "social_media")?.online).toBe(true);
  });

  it("status meanings are unchanged: only corroborated / confirmed are used", () => {
    expect(PATTERN_STATUS.reported?.meaning).toMatch(/not used/);
    expect(PATTERN_STATUS.under_review?.meaning).toMatch(/not used/);
  });

  it("verification never reads counterfeit evidence photos or manual evidence notes", () => {
    const scans = readFileSync("src/lib/server/scans.ts", "utf8");
    expect(scans).not.toMatch(/counterfeit_pattern_assets|counterfeit-assets|counterfeit_pattern_features/);
  });
});
