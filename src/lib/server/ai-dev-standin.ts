import "server-only";
import sharp from "sharp";
import { parseAiOutput } from "@/lib/verification/ai-output";
import type { AiProvider } from "./ai";

/**
 * DEVELOPMENT / TEST STAND-IN for the AI provider (AI_PROVIDER=dev). Deterministic, offline, fictional.
 * Never reachable in production: env validation refuses AI_PROVIDER=dev when APP_ENV=production, and this
 * factory throws for production as well. Kept out of ai.ts so real providers and test fixtures don't mix.
 *
 * Colour hooks let E2E tests drive specific evidence paths with generated solid-colour photos
 * (tests/e2e/helpers.ts solidPng): red = unlisted jar · magenta front = pouch · cyan front = fictional medicine ·
 * yellow back = unreadable barcode + conflicting size · green back = barcode of another product ·
 * blue back = unreadable barcode. Anything else = the Demo Dairy carton (front, then back with barcode).
 */
const DEV_BARCODE = "6151100000017"; // matches supabase/seed/dev_seed.sql
export function createDevStandinProvider(appEnv: "development" | "test" | "production"): AiProvider {
  // Defence in depth: env validation already refuses AI_PROVIDER=dev when APP_ENV=production.
  if (appEnv === "production") throw new Error("The development AI stand-in is never available in production");
  return {
    modelVersion: () => "dev-standin-1",
    async analyzeFrame(b64, hint) {
      const front = hint === null || hint === "show_front";
      // Dev-only test hook: a predominantly red photo stands in for a product that is not in the catalogue.
      const { channels } = await sharp(Buffer.from(b64, "base64")).stats();
      const [rc, gc, bc] = channels.map((c) => c.mean);
      if ((rc ?? 0) > (gc ?? 0) + 60 && (rc ?? 0) > (bc ?? 0) + 60) {
        return {
          issues: [], packagingType: "jar", barcode: null,
          found: front ? ["product_identity", "packaging"] : ["barcode", "manufacturer", "batch_expiry"],
          observed: { brand: "Unlisted Brand", productName: "Mystery Cream", netContent: "50 ml" }
        };
      }
      // Dev-only test hook: a predominantly magenta FRONT photo is the yoghurt drink in a flat sachet/pouch.
      if (front && (rc ?? 0) > (gc ?? 0) + 60 && (bc ?? 0) > (gc ?? 0) + 60 && Math.abs((rc ?? 0) - (bc ?? 0)) < 60) {
        return {
          issues: [], found: ["product_identity", "packaging"], packagingType: "sachet_pouch", barcode: null,
          observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml" }
        };
      }
      // Dev-only test hook: a predominantly cyan FRONT photo stands in for a fictional medicine (batch/expiry mandatory).
      if (front && (gc ?? 0) > (rc ?? 0) + 60 && (bc ?? 0) > (rc ?? 0) + 60 && Math.abs((gc ?? 0) - (bc ?? 0)) < 40) {
        return {
          issues: [], found: ["product_identity", "packaging"], packagingType: "box_carton", barcode: null,
          observed: { brand: "Demo Relief", productName: "Pain Tablets", netContent: "20 tablets" }
        };
      }
      // Dev-only test hook: a predominantly yellow BACK photo has an unreadable barcode and a net content that
      // contradicts the front (identity conflict between photos).
      if (!front && (rc ?? 0) > (bc ?? 0) + 60 && (gc ?? 0) > (bc ?? 0) + 60 && Math.abs((rc ?? 0) - (gc ?? 0)) < 40) {
        return {
          issues: [], found: ["manufacturer"], packagingType: "box_carton", barcode: null,
          observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "1 L" }
        };
      }
      // Dev-only test hook: a predominantly green photo of the back carries a barcode registered to a different (fictional) product.
      if (!front && (gc ?? 0) > (rc ?? 0) + 60 && (gc ?? 0) > (bc ?? 0) + 60) {
        return {
          issues: [], found: ["barcode", "manufacturer", "batch_expiry"], packagingType: "box_carton", barcode: "6151100000024",
          observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml" }
        };
      }
      // Dev-only test hook: a predominantly blue photo of the back stands in for a label whose barcode is unreadable
      // (manufacturer legible; no brand/name printed there, so it adds no identity details).
      if (!front && (bc ?? 0) > (rc ?? 0) + 60 && (bc ?? 0) > (gc ?? 0) + 60) {
        return { issues: [], found: ["manufacturer"], packagingType: "box_carton", barcode: null, observed: null };
      }
      return {
        issues: [],
        found: front ? ["product_identity", "packaging"] : ["barcode", "manufacturer", "batch_expiry"],
        packagingType: "box_carton",
        barcode: front ? null : DEV_BARCODE,
        observed: { brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml" }
      };
    },
    async compare(ctx) {
      const current = ctx.packagingVersions.find((v) => v.state === "current") ?? ctx.packagingVersions[0];
      const imageIds = ctx.images.map((i) => i.id);
      if (!current) return { ok: false, error: "no_versions" };
      const mismatch = ctx.devScenario === "mismatch";
      return parseAiOutput({
        schemaVersion: "1",
        evidenceQuality: "good",
        groupsCompared: ["identity", "packaging", "text", "production"],
        versionComparisons: [
          {
            packagingVersionId: current.id,
            referenceIds: current.referenceIds,
            match: mismatch ? "partial" : "strong",
            mismatches: mismatch
              ? [
                  { group: "text", field: "manufacturer_address", observed: "Unknown address", expected: "Ikeja, Lagos", aiSeverity: "major", imageIds },
                  { group: "text", field: "ingredients", observed: "Different list", expected: "Milk, sugar, cultures", aiSeverity: "major", imageIds }
                ]
              : []
          }
        ],
        counterfeitMatches: [],
        textAgreement: mismatch ? "weak" : "strong",
        alternativeExplanations: [],
        proposedAssessment: mismatch ? "major_mismatch" : "strong_match",
        confidence: "high",
        recommendedNextCapture: null
      });
    }
  };
}
