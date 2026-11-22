import styles from "./admin.module.css";

export function Flash({ sp }: { sp: { ok?: string; error?: string } }) {
  if (sp.error) return <p className={styles.err} role="alert" data-testid="flash-error">{sp.error === "admin_only" ? "That area is for admins only." : sp.error}</p>;
  if (sp.ok) return <p className={styles.ok} role="status" data-testid="flash-ok">{sp.ok}</p>;
  return null;
}
export type SP = Promise<{ ok?: string; error?: string }>;
