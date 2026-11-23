import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubmitButton, UploadForm } from "@/app/admin/UploadForm";
import { ReferenceFields } from "@/app/admin/ReferenceFields";
import { PROVENANCE_UPLOAD_FIELD, REFERENCE_VIEWS, uploadField } from "@/lib/references/intake";

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : []; });

describe("admin forms with a server-action (function) action", () => {
  afterEach(() => vi.restoreAllMocks());

  it("never also set encType or method — React sets them, and warns if they're given", () => {
    const offenders: string[] = [];
    for (const f of files("src/app/admin")) {
      // Every opening <form …> tag (they may span lines); a function action is written action={…}.
      for (const m of readFileSync(f, "utf8").matchAll(/<form\b[^>]*>/g)) {
        if (/\baction=\{/.test(m[0]) && /\b(encType|method)=/.test(m[0])) offenders.push(`${f}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no admin form sends an image file: every file input is an unnamed PhotoSlot picker (uploads go one by one)", () => {
    const named: string[] = [];
    for (const f of files("src/app/admin")) {
      for (const m of readFileSync(f, "utf8").matchAll(/<input\b[^>]*>/g)) {
        if (/type="file"/.test(m[0]) && /\bname=/.test(m[0])) named.push(`${f}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(named).toEqual([]);
    // The counterfeit-evidence form uses the same slots (4, fields evidence_1…4), not a multi-file input.
    const intel = readFileSync("src/app/admin/(staff)/intelligence/page.tsx", "utf8");
    expect(intel).toMatch(/<PhotoSlot[^>]*use="counterfeit"/);
    expect(intel).not.toMatch(/evidencePhotos|multiple/);
  });

  it("the shared upload form renders without React's encType/method warning, and still carries file inputs", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const action = async () => undefined;
    const html = renderToString(createElement(UploadForm, { action, children: [
      createElement("input", { key: "f", type: "file", name: "photo_front" }),
      createElement(SubmitButton, { key: "b", children: "Save" })
    ] }));
    expect(html).toContain('type="file"');
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/encType|method/);
  });

  it("the date-range filter is a plain GET form to a URL, so its method stays", () => {
    expect(readFileSync("src/app/admin/(staff)/page.tsx", "utf8")).toMatch(/<form method="get" action="\/admin"/);
  });

  it("reference photo slots never put image files into the form submission — only per-slot grant fields", () => {
    const html = renderToString(createElement(UploadForm, { action: async () => undefined, children: createElement(ReferenceFields) }));
    const fileInputs = html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
    expect(fileInputs).toHaveLength(REFERENCE_VIEWS.length + 1); // 12 views + proof of purchase
    for (const tag of fileInputs) expect(tag).not.toMatch(/\bname=/); // a file input without a name is never submitted
    for (const v of REFERENCE_VIEWS) expect(html).toContain(`type="hidden" name="${uploadField(v.view)}"`);
    expect(html).toContain(`type="hidden" name="${PROVENANCE_UPLOAD_FIELD}"`);
    expect(html).not.toMatch(/encType|enctype|method=/);
  });
});
