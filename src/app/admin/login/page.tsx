import type { Metadata } from "next";
import { LoginForm } from "./LoginForm";
import styles from "../admin.module.css";

export const metadata: Metadata = { title: "Staff sign in — P.O.V.A", robots: { index: false, follow: false } };

/** Staff sign-in. There is no signup: roles are granted by an admin only (PRD §48). */
export default function AdminLogin() {
  return <div className={styles.loginWrap}><LoginForm /></div>;
}
