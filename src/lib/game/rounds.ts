/**
 * Spot the Original — controlled, labelled rounds (MVP).
 *
 * Isolated from the real verification engine: no AI, no database, no verdicts. Every image is a known fixture
 * (copied from tests/ai-eval/fixtures into public/game under neutral file names so the answer isn't in the URL).
 * "Original" / "Fake" wording is acceptable here only because these are labelled teaching fixtures; it is never
 * used by the real scan/verification flow.
 */

export type Side = "left" | "right";

export type GameRound = {
  id: number;
  topic: string;
  /** Image of the trusted reference version. */
  original: { src: string; label: string };
  /** Image of the comparison (not-original) version. */
  fake: { src: string; label: string };
  /** Where the original sits. Deterministic, mixed, and identical on desktop and mobile. */
  originalSide: Side;
  /** "Key differences" shown after a wrong answer (about three concise clues). */
  differences: string[];
};

const IMG = {
  genuineFront: "/game/p-bab94a0f.jpg", // genuine2026-front
  genuineBack: "/game/p-9d89ab71.jpg", // genuine2026-back
  counterfeitFront: "/game/p-e55b67e0.jpg", // counterfeit-front
  counterfeitBack: "/game/p-e90dc4c6.jpg", // counterfeit-back
  differentFront: "/game/p-3d26ca8a.jpg", // different-front
  wrongVariantFront: "/game/p-4b49f0b2.jpg", // wrongvariant-front
  barcodeMismatchBack: "/game/p-29fa684a.jpg" // barcodemismatch-back
} as const;

/** Locked P.O.V.A rule, also taught in the game. Never change it. */
export const BARCODE_RULE = "A barcode identifies the claimed product. A barcode alone does not prove authenticity.";

export const POINTS_PER_CORRECT = 10;

export const ROUNDS: readonly GameRound[] = [
  {
    id: 1, topic: "Brand spelling", originalSide: "left",
    original: { src: IMG.genuineFront, label: "Demo Dairy Yoghurt Drink, front" },
    fake: { src: IMG.counterfeitFront, label: "Yoghurt drink front with a misspelt brand" },
    differences: [
      "The brand is misspelt: “Demo Dairi” instead of “Demo Dairy”",
      "The logo lettering doesn’t match the official packaging",
      "Spelling mistakes on a brand name are a known counterfeit warning sign"
    ]
  },
  {
    id: 2, topic: "Back label", originalSide: "right",
    original: { src: IMG.genuineBack, label: "Demo Dairy Yoghurt Drink, back label" },
    fake: { src: IMG.counterfeitBack, label: "Back label with different manufacturer details" },
    differences: [
      "Manufacturer details do not match verified records (Demo Foods Intl, not Demo Dairy Ltd, Ikeja)",
      "Ingredients differ: milk powder and E129 colouring instead of pasteurised milk and live cultures",
      "The brand line at the bottom is misspelt (“Demo Dairi”)"
    ]
  },
  {
    id: 3, topic: "Packaging design", originalSide: "right",
    original: { src: IMG.genuineFront, label: "Demo Dairy Yoghurt Drink, front" },
    fake: { src: IMG.differentFront, label: "Yoghurt drink front with a different design" },
    differences: [
      "The layout is different: a corner box replaces the round blue logo",
      "Red colour treatment instead of the official blue",
      "The wording changes: “Yogurt Drink · Now Even Tastier!” instead of “Yoghurt Drink · Original · Sweetened”"
    ]
  },
  {
    id: 4, topic: "Product variant", originalSide: "left",
    original: { src: IMG.genuineFront, label: "Demo Dairy Yoghurt Drink 500 ml, front" },
    fake: { src: IMG.wrongVariantFront, label: "Yoghurt drink front, 250 ml" },
    differences: [
      "The trusted version is 500 ml; this one says 250 ml",
      "Net content must match the exact product variant you’re checking",
      "A different size can be genuine — but it isn’t the product being compared here"
    ]
  },
  {
    id: 5, topic: "Barcode consistency", originalSide: "right",
    original: { src: IMG.genuineBack, label: "Demo Dairy Yoghurt Drink, back label with barcode" },
    fake: { src: IMG.barcodeMismatchBack, label: "Back label with a different barcode number" },
    differences: [
      "The barcode reads 6151100000024, but this product is registered as 6151100000017",
      "A mismatched barcode means the pack claims to be a different product",
      BARCODE_RULE
    ]
  }
];

/**
 * Demo player stats for the MVP. There is no leaderboard backend yet: rank, player count, streak and the
 * "Top spotters" list are static sample values, not live users. Points start from the demo value and change
 * only in this browser tab.
 */
export const DEMO_PLAYER = { startingPoints: 12, rank: 34, players: 5812, streakDays: 6 } as const;

export const DEMO_TOP_SPOTTERS: readonly { name: string; points: number }[] = [
  { name: "Amara O.", points: 1480 },
  { name: "Tunde B.", points: 1320 },
  { name: "Chidinma E.", points: 1190 },
  { name: "Ifeanyi K.", points: 1040 },
  { name: "Zainab M.", points: 960 },
  { name: "Kemi A.", points: 910 },
  { name: "Musa D.", points: 870 },
  { name: "Ngozi P.", points: 820 },
  { name: "Segun F.", points: 780 },
  { name: "Halima Y.", points: 745 },
  { name: "Obinna C.", points: 710 },
  { name: "Fola T.", points: 690 }
];
