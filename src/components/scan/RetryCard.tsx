"use client";
import { ScanIcon } from "../Icons";
import styles from "./RetryCard.module.css";

/**
 * Retry state ("Please check the following before trying again"). A fixable scan issue, never a dead end:
 * a short, dynamic checklist (from retryChecklist / the real failure) and one clear retry action.
 * - inline: desktop upload card · sheet: bottom sheet over the mobile camera · page: scan error page
 */
export function RetryCard(props: {
  variant: "inline" | "sheet" | "page";
  title?: string;
  /** One calm sentence about what happened, above the checklist. */
  lead?: string;
  items: string[];
  action: { label: string; icon: "upload" | "scan"; onClick: () => void; testId?: string; disabled?: boolean };
  secondary?: { label: string; onClick: () => void; testId?: string };
  onDismiss?: () => void;
  testId?: string;
}) {
  const { variant, items, action, secondary } = props;
  const title = props.title ?? "Please check the following before trying again";
  const body = (
    <div className={`${styles.card} ${styles[variant]}`} data-testid={props.testId ?? "retry-card"}>
      {variant === "sheet" && <span className={styles.handle} aria-hidden />}
      <h2 className={styles.title} id={`${props.testId ?? "retry-card"}-title`}>{title}</h2>
      {props.lead && <p className={styles.lead} data-testid="retry-lead">{props.lead}</p>}
      <ul className={styles.list} data-testid="retry-items">
        {items.map((t) => <li key={t}>{t}</li>)}
      </ul>
      <button type="button" className={styles.action} onClick={action.onClick} disabled={action.disabled} data-testid={action.testId ?? "retry-action"} autoFocus={variant === "sheet"}>
        {action.icon === "upload"
          ? <img src="/figma/upload-purple.svg" width={20} height={20} alt="" />
          : <ScanIcon color="currentColor" />}
        {action.label}
      </button>
      {secondary && <button type="button" className={styles.secondary} onClick={secondary.onClick} data-testid={secondary.testId}>{secondary.label}</button>}
    </div>
  );
  if (variant !== "sheet") return body;
  return (
    <div className={styles.scrim} role="dialog" aria-modal="true" aria-labelledby={`${props.testId ?? "retry-card"}-title`}
      onKeyDown={(e) => e.key === "Escape" && props.onDismiss?.()}>
      {props.onDismiss && <button type="button" className={styles.scrimClose} aria-label="Close" onClick={props.onDismiss} />}
      {body}
    </div>
  );
}
