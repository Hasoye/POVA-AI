import Link from "next/link";
import styles from "./Footer.module.css";

const QUICK = ["Play game", "Contact", "Terms", "Privacy policy"];
const SOCIAL = ["Twitter", "Linkedin", "Tiktok", "Facebook"];

/** Figma 20:2421. Only Play game has a destination so far; the other items render as text until their pages exist. */
export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.logo} aria-hidden />
        <div className={styles.col}>
          <p className={styles.title}>Quick links</p>
          {QUICK.map((l) => l === "Play game"
            ? <Link key={l} href="/game" className={styles.item} data-testid="footer-game">{l}</Link>
            : <span key={l} className={styles.item}>{l}</span>)}
        </div>
        <div className={styles.col}>
          <p className={styles.title}>Socials</p>
          {SOCIAL.map((l) => <span key={l} className={styles.item}>{l}</span>)}
        </div>
      </div>
    </footer>
  );
}
