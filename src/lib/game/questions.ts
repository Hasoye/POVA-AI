import "server-only";
import bank from "./question-bank.json";

/**
 * Spot the original — question bank (SERVER ONLY: it holds the answers).
 *
 * Every question is an EDUCATIONAL SIMULATION of a fictional product. Game content is kept completely apart from the
 * verification engine, the trusted reference catalogue and the Intelligence records: nothing here is read by a scan,
 * and nothing from the catalogue is imported here.
 *
 * The record shape is ready for later curated content (e.g. reviewed counterfeit cases), but only questions that are
 * educational simulations AND approved AND published are ever served (see isServable).
 */
export type QuestionClassification = "educational_simulation" | "confirmed_counterfeit";
export type ReviewStatus = "draft" | "needs_review" | "approved" | "rejected";
export type PublicationStatus = "unpublished" | "published" | "retired";
export type Difficulty = "easy" | "medium" | "hard";

export interface GameQuestion {
  /** Stable id; also stored with registered players' rounds. */
  id: string;
  productName: string;
  category: string;
  /** Warning-sign topic taught by the question. */
  topic: string;
  /** The simulated genuine pack (the correct answer). */
  reference: { src: string; label: string };
  /** The simulated counterfeit (the wrong answer). */
  simulated: { src: string; label: string };
  /** One short sentence shown after answering. */
  explanation: string;
  /** "Key differences" (about three) shown after a wrong answer. */
  differences: string[];
  difficulty: Difficulty;
  /** Where the content came from (script or fixture set). */
  contentSource: string;
  classification: QuestionClassification;
  reviewStatus: ReviewStatus;
  publicationStatus: PublicationStatus;
}

const FIXTURES = "fixture:tests/ai-eval/fixtures (fictional Demo Dairy)";
const BARCODE_RULE = "A barcode identifies the claimed product. A barcode alone does not prove authenticity.";

/** The original five rounds (fictional Demo Dairy fixtures). Only the two with a self-evident answer are published. */
const LEGACY: GameQuestion[] = [
  {
    id: "dairy-brand-spelling", productName: "Demo Dairy Yoghurt Drink 500 ml (fictional)", category: "Beverages", topic: "brand_spelling",
    reference: { src: "/game/p-bab94a0f.jpg", label: "Demo Dairy Yoghurt Drink, front (simulated reference)" },
    simulated: { src: "/game/p-e55b67e0.jpg", label: "Yoghurt drink front with a misspelt brand (simulated counterfeit)" },
    explanation: "The brand is misspelt: “Demo Dairi” instead of “Demo Dairy”.",
    differences: ["The brand is misspelt: “Demo Dairi” instead of “Demo Dairy”", "The logo lettering doesn’t match the genuine pack", "Spelling mistakes on a brand name are a known counterfeit warning sign"],
    difficulty: "easy", contentSource: FIXTURES, classification: "educational_simulation", reviewStatus: "approved", publicationStatus: "published"
  },
  {
    id: "dairy-back-label", productName: "Demo Dairy Yoghurt Drink 500 ml (fictional)", category: "Beverages", topic: "maker_details",
    reference: { src: "/game/p-9d89ab71.jpg", label: "Demo Dairy Yoghurt Drink, back label (simulated reference)" },
    simulated: { src: "/game/p-e90dc4c6.jpg", label: "Back label with different manufacturer details (simulated counterfeit)" },
    explanation: "The back label names an unknown manufacturer on “Unknown Road” and misspells the brand as “Demo Dairi”.",
    differences: ["Manufacturer is “Demo Foods Intl, Unknown Road” instead of Demo Dairy Ltd", "Ingredients differ: milk powder and E129 colouring", "The brand line at the bottom is misspelt (“Demo Dairi”)"],
    difficulty: "medium", contentSource: FIXTURES, classification: "educational_simulation", reviewStatus: "approved", publicationStatus: "published"
  },
  // Not served: the answer depends on knowing the official design, the registered barcode or the exact variant,
  // which the two images alone don't show (a different size or design can be genuine).
  {
    id: "dairy-design", productName: "Demo Dairy Yoghurt Drink 500 ml (fictional)", category: "Beverages", topic: "design",
    reference: { src: "/game/p-bab94a0f.jpg", label: "Demo Dairy Yoghurt Drink, front" },
    simulated: { src: "/game/p-3d26ca8a.jpg", label: "Yoghurt drink front with a different design" },
    explanation: "The layout, colours and wording differ from the genuine design.",
    differences: ["Different layout", "Red instead of blue", "Different wording"],
    difficulty: "hard", contentSource: FIXTURES, classification: "educational_simulation", reviewStatus: "rejected", publicationStatus: "unpublished"
  },
  {
    id: "dairy-variant", productName: "Demo Dairy Yoghurt Drink 500 ml (fictional)", category: "Beverages", topic: "variant",
    reference: { src: "/game/p-bab94a0f.jpg", label: "Demo Dairy Yoghurt Drink 500 ml, front" },
    simulated: { src: "/game/p-4b49f0b2.jpg", label: "Yoghurt drink front, 250 ml" },
    explanation: "A different size can be genuine, so this pair is ambiguous.",
    differences: ["250 ml instead of 500 ml"],
    difficulty: "hard", contentSource: FIXTURES, classification: "educational_simulation", reviewStatus: "rejected", publicationStatus: "unpublished"
  },
  {
    id: "dairy-barcode", productName: "Demo Dairy Yoghurt Drink 500 ml (fictional)", category: "Beverages", topic: "barcode",
    reference: { src: "/game/p-9d89ab71.jpg", label: "Demo Dairy Yoghurt Drink, back label" },
    simulated: { src: "/game/p-29fa684a.jpg", label: "Back label with a different barcode number" },
    explanation: "The barcode number differs from the registered one.",
    differences: ["Different barcode number", BARCODE_RULE],
    difficulty: "hard", contentSource: FIXTURES, classification: "educational_simulation", reviewStatus: "needs_review", publicationStatus: "unpublished"
  }
];

export const ALL_QUESTIONS: readonly GameQuestion[] = [...LEGACY, ...(bank as GameQuestion[])];

/** Only approved, published educational simulations reach players. */
export const isServable = (q: GameQuestion) =>
  q.classification === "educational_simulation" && q.reviewStatus === "approved" && q.publicationStatus === "published";

export const SERVABLE: readonly GameQuestion[] = ALL_QUESTIONS.filter(isServable);
const BY_ID = new Map(SERVABLE.map((q) => [q.id, q]));
export const servableQuestion = (id: string) => BY_ID.get(id) ?? null;
