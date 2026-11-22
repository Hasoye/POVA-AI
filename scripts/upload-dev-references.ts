// DEV ONLY. Uploads the fictional trusted reference images to the private `reference-assets` bucket of the
// Supabase project in NEXT_PUBLIC_SUPABASE_URL and records them in public.reference_assets.
// Uses HTTPS only (service role key from the environment; never printed). Run after migrations + dev seed.
// Usage: NODE_USE_ENV_PROXY=1 node scripts/upload-dev-references.ts
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
if (process.env.APP_ENV === "production") throw new Error("Refusing to seed fictional references into production");
const sb = createClient(url, key, { auth: { persistSession: false } });

const REFERENCES = [
  { referenceId: "d6000000-0000-4000-8000-000000000001", files: ["reference-front.jpg", "reference-back.jpg"] } // 2026 design, manufacturer source
];
for (const ref of REFERENCES) {
  const { data: existing } = await sb.from("reference_assets").select("id").eq("reference_id", ref.referenceId);
  if (existing && existing.length > 0) { console.log(`${ref.referenceId}: already has ${existing.length} assets`); continue; }
  for (const [i, file] of ref.files.entries()) {
    const bytes = readFileSync(`tests/e2e/fixtures/real/${file}`);
    const path = `${ref.referenceId}/${randomUUID()}.jpg`;
    const up = await sb.storage.from("reference-assets").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
    if (up.error) throw new Error(`upload failed: ${up.error.message}`);
    const ins = await sb.from("reference_assets").insert({ reference_id: ref.referenceId, storage_path: path, view: i === 0 ? "front" : "back", mime_type: "image/jpeg", bytes: bytes.length });
    if (ins.error) throw new Error(`insert failed: ${ins.error.message}`);
    console.log(`uploaded ${file}`);
  }
}
