import "server-only";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "./env";

/**
 * Private object storage (PRD §50). Paths are built server-side from UUIDs only.
 * Production: Supabase Storage private buckets (service role, server only).
 * Development/test: local directory outside the web root.
 * Images are never served from storage directly — only through an owner-checked route.
 */
export type Bucket = "scan-images" | "reference-assets" | "reference-provenance" | "counterfeit-assets" | "report-images" | "request-images";

export interface StorageProvider {
  /**
   * Where the browser may upload one object directly (Supabase signed upload URL: path-scoped, no overwrite, 2 h).
   * null for the local provider, which uses the staff-only /api/admin/uploads/local route instead.
   */
  directUpload(bucket: Bucket, objectPath: string, contentType: string): Promise<{ url: string; headers: Record<string, string> } | null>;
  put(bucket: Bucket, objectPath: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(bucket: Bucket, objectPath: string): Promise<Uint8Array | null>;
  remove(bucket: Bucket, objectPaths: string[]): Promise<void>;
  /** Server-side copy that never overwrites: "exists" if the destination is already there, "missing" if the source isn't. */
  copy(bucket: Bucket, from: string, to: string): Promise<"copied" | "exists" | "missing">;
  /** Every object under staging/ in a bucket, with its creation time (for the cleanup job). */
  listStaging(bucket: Bucket): Promise<{ path: string; createdAt: number }[]>;
}

// Optional "staging/" prefix: raw staff uploads waiting to be validated and re-encoded.
const SAFE = /^(staging\/)?[0-9a-f-]{36}(\/[0-9a-f-]{36})*\.(jpg|png|webp)$/i;
function assertSafe(p: string) {
  if (!SAFE.test(p)) throw new Error("unsafe storage path");
}

function supabaseStorage(): StorageProvider {
  const env = serverEnv();
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL ?? "", env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  return {
    async directUpload(bucket, p, contentType) {
      assertSafe(p);
      const { data, error } = await client.storage.from(bucket).createSignedUploadUrl(p, { upsert: false });
      if (error || !data) throw new Error(`signed upload failed: ${error?.message ?? "no data"}`);
      // The anon key is public by design; it only identifies the project. The path-scoped token is what authorises.
      const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
      return { url: data.signedUrl, headers: { "content-type": contentType, "x-upsert": "false", apikey: anon, authorization: `Bearer ${anon}` } };
    },
    async put(bucket, p, bytes, contentType) {
      assertSafe(p);
      const { error } = await client.storage.from(bucket).upload(p, bytes, { contentType, upsert: false });
      if (error) throw new Error(`storage upload failed: ${error.message}`);
    },
    async get(bucket, p) {
      assertSafe(p);
      const { data, error } = await client.storage.from(bucket).download(p);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
    async remove(bucket, paths) {
      paths.forEach(assertSafe);
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await client.storage.from(bucket).remove(paths.slice(i, i + 100));
        if (error) throw new Error(`storage remove failed: ${error.message}`);
      }
    },
    async copy(bucket, from, to) {
      assertSafe(from);
      assertSafe(to);
      const { error } = await client.storage.from(bucket).copy(from, to);
      if (!error) return "copied";
      if (/exist|duplicate/i.test(error.message)) return "exists";
      if (/not.?found/i.test(error.message)) return "missing";
      throw new Error(`storage copy failed: ${error.message}`);
    },
    async listStaging(bucket) {
      const out: { path: string; createdAt: number }[] = [];
      const page = async (prefix: string) => {
        const items: { name: string; id: string | null; created_at?: string | null }[] = [];
        for (let offset = 0; ; offset += 1000) {
          const { data, error } = await client.storage.from(bucket).list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
          if (error) throw new Error(`storage list failed: ${error.message}`);
          items.push(...(data ?? []));
          if (!data || data.length < 1000) return items;
        }
      };
      for (const owner of await page("staging")) {
        if (owner.id !== null || !/^[0-9a-f-]{36}$/i.test(owner.name)) continue; // owner folders only
        for (const f of await page(`staging/${owner.name}`)) {
          const path = `staging/${owner.name}/${f.name}`;
          if (f.id === null || !SAFE.test(path)) continue;
          out.push({ path, createdAt: f.created_at ? Date.parse(f.created_at) : Date.now() }); // unknown age → treated as fresh
        }
      }
      return out;
    }
  };
}

function localStorageProvider(): StorageProvider {
  const root = path.resolve(serverEnv().LOCAL_STORAGE_DIR);
  const full = (bucket: Bucket, p: string) => {
    assertSafe(p);
    const f = path.resolve(root, bucket, p);
    if (!f.startsWith(root + path.sep)) throw new Error("unsafe storage path");
    return f;
  };
  return {
    async directUpload() {
      return null;
    },
    async put(bucket, p, bytes) {
      const f = full(bucket, p);
      await mkdir(path.dirname(f), { recursive: true });
      await writeFile(f, bytes, { flag: "wx" });
    },
    async get(bucket, p) {
      try {
        return new Uint8Array(await readFile(full(bucket, p)));
      } catch {
        return null;
      }
    },
    async remove(bucket, paths) {
      for (const p of paths) await rm(full(bucket, p), { force: true });
    },
    async copy(bucket, from, to) {
      let bytes: Buffer;
      try { bytes = await readFile(full(bucket, from)); } catch { return "missing"; }
      const f = full(bucket, to);
      await mkdir(path.dirname(f), { recursive: true });
      try { await writeFile(f, bytes, { flag: "wx" }); } catch { return "exists"; }
      return "copied";
    },
    async listStaging(bucket) {
      const base = path.resolve(root, bucket);
      const out: { path: string; createdAt: number }[] = [];
      for (const owner of await readdir(path.join(base, "staging"), { withFileTypes: true }).catch(() => [])) {
        if (!owner.isDirectory()) continue;
        for (const f of await readdir(path.join(base, "staging", owner.name), { withFileTypes: true }).catch(() => [])) {
          const rel = `staging/${owner.name}/${f.name}`;
          if (!f.isFile() || !SAFE.test(rel)) continue;
          out.push({ path: rel, createdAt: (await stat(path.join(base, rel))).mtimeMs });
        }
      }
      return out;
    }
  };
}

let cached: StorageProvider | undefined;
export function storage(): StorageProvider {
  cached ??= serverEnv().STORAGE_PROVIDER === "supabase" ? supabaseStorage() : localStorageProvider();
  return cached;
}
