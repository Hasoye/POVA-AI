import styles from "./admin.module.css";

const TONE: Record<string, string> = {
  verified: styles.badgeGood ?? "", confirmed: styles.badgeBad ?? "", corroborated: styles.badgeWarn ?? "", current: styles.badgeGood ?? "",
  previous_in_circulation: styles.badgePurple ?? "", retired: "", pending: styles.badgeWarn ?? "", reviewed: styles.badgePurple ?? "",
  rejected: styles.badgeBad ?? "", reported: "", under_review: styles.badgeWarn ?? "", open: styles.badgeWarn ?? "", closed: "",
  unverified: styles.badgeWarn ?? "", actioned: styles.badgeGood ?? "", dismissed: "", pending_review: styles.badgeWarn ?? "", promoted: styles.badgePurple ?? "",
  strong_match: styles.badgeGood ?? "", verified_by_manufacturer: styles.badgeGood ?? "", review_recommended: styles.badgeWarn ?? "",
  major_mismatch: styles.badgeBad ?? "", unable_to_verify: ""
};
export function Badge({ v }: { v: string | null | undefined }) {
  if (!v) return null;
  return <span className={`${styles.badge} ${TONE[v] ?? ""}`}>{v.replace(/_/g, " ")}</span>;
}
export const fmt = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" }) : "—");
export const imgUrl = (bucket: string, path: string) => `/api/admin/images?bucket=${bucket}&path=${encodeURIComponent(path)}`;
