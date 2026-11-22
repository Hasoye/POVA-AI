import { describe, expect, it } from "vitest";
import config from "../../next.config";

describe("next.config", () => {
  it("hides the Next.js dev-mode indicator (the black circular N button) so local screens match production", () => {
    expect(config.devIndicators).toBe(false);
  });
});
