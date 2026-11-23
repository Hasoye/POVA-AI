import Link from "next/link";
import type { ReactNode } from "react";
import type { Tone } from "@/lib/admin/presentation";
import styles from "./admin.module.css";

/** Shared admin building blocks. Keep them plain: the page decides the content. */
export function PageHeader({ title, intro, action }: { title: string; intro?: ReactNode; action?: ReactNode }) {
  return (
    <header className={styles.pageHeader}>
      <div>
        <h1 className={styles.h1}>{title}</h1>
        {intro && <p className={styles.intro}>{intro}</p>}
      </div>
      {action && <div className={styles.headerAction}>{action}</div>}
    </header>
  );
}

const TONE_CLASS: Record<Tone, string | undefined> = {
  good: styles.badgeGood, warn: styles.badgeWarn, bad: styles.badgeBad, info: styles.badgePurple, neutral: undefined
};
/** Text label always present — colour is a secondary cue, never the only one. */
export function StatusBadge({ label, tone, testId }: { label: string; tone: Tone; testId?: string }) {
  return <span className={`${styles.badge} ${TONE_CLASS[tone] ?? ""}`} data-tone={tone} data-testid={testId}>{label}</span>;
}

/** Summary card. The help line is kept to one line (clamped); its full text is available as a tooltip. */
export function MetricCard({ value, label, help, href, testId }: { value: number; label: string; help: string; href?: string; testId?: string }) {
  const body = (
    <>
      <span className={styles.metricValue}>{value}</span>
      <span className={styles.metricLabel}>{label}</span>
      <span className={styles.metricHelp} title={help}>{help}</span>
    </>
  );
  return href
    ? <Link href={href} className={styles.metric} data-testid={testId}>{body}</Link>
    : <div className={styles.metric} data-testid={testId}>{body}</div>;
}

/** One concise line ("No open product requests."). Extra text only when it helps staff take the next action. */
export function EmptyState({ title, children, action, testId }: { title: string; children?: ReactNode; action?: ReactNode; testId?: string }) {
  return (
    <div className={styles.empty} data-testid={testId ?? "empty-state"}>
      <p className={styles.emptyTitle}>{title}</p>
      {children && <p className={styles.muted}>{children}</p>}
      {action && <div className={styles.emptyAction}>{action}</div>}
    </div>
  );
}

export function Section({ title, intro, children, action, testId }: { title: string; intro?: ReactNode; children: ReactNode; action?: ReactNode; testId?: string }) {
  return (
    <section className={styles.panel} data-testid={testId} aria-label={title}>
      <div className={styles.sectionHead}>
        <div>
          <h2 className={styles.h2}>{title}</h2>
          {intro && <p className={styles.muted}>{intro}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Raw/technical information stays available but secondary. */
export function TechnicalDetails({ summary = "View technical details", children }: { summary?: string; children: ReactNode }) {
  return (
    <details className={styles.tech}>
      <summary>{summary}</summary>
      <div className={styles.techBody}>{children}</div>
    </details>
  );
}

export const linkClass = styles.textLink;
export const primaryButtonClass = styles.btn;
export const ghostButtonClass = styles.btnGhost;
