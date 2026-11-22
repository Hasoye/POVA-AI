import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "./env";

/**
 * Private object storage (PRD §50). Paths are built server-side from UUIDs only.
 * Production: Supabase Storage private buckets (service role, server only).
 * Development/test: local directory outside the web root.
 * Images are never served from storage directly — only through an owner-checked route.
 */
export type Bucket = "scan-images" | "reference-assets" | "counterfeit-assets" | "report-images" | "request-images";

export interface StorageProvider {
  put(bucket: Bucket, objectPath: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(bucket: Bucket, objectPath: string): Promise<Uint8Array | null>;
  remove(bucket: Bucket, objectPaths: string[]): Promise<void>;
}

const SAFE = /^[0-9a-f-]{36}(\/[0-9a-f-]{36})*\.(jpg|png|webp)$/i;
function assertSafe(p: string) {
  if (!SAFE.test(p)) throw new Error("unsafe storage path");
}

function supabaseStorage(): StorageProvider {
  const env = serverEnv();
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL ?? "", env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  return {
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
      if (paths.length) await client.storage.from(bucket).remove(paths);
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
    }
  };
}

let cached: StorageProvider | undefined;
export function storage(): StorageProvider {
  cached ??= serverEnv().STORAGE_PROVIDER === "supabase" ? supabaseStorage() : localStorageProvider();
  return cached;
}
