"use client";
import { useState } from "react";
import { suggestFromProductName } from "@/lib/admin/presentation";
import styles from "./admin.module.css";

/**
 * Product name as printed on the pack. Brand and size are filled in from it (scan identification matches each exactly),
 * and stay editable for the rare name where the guess is wrong.
 */
export function ProductNameFields({ defaultName = "", defaultBrand, defaultSize }: { defaultName?: string; defaultBrand?: string; defaultSize?: string }) {
  const initial = suggestFromProductName(defaultName);
  const [name, setName] = useState(defaultName);
  // Editing: start from the stored brand and size, and don't overwrite them while the name is corrected.
  const [brand, setBrand] = useState(defaultBrand ?? initial.brand);
  const [size, setSize] = useState(defaultSize ?? initial.size);
  const [touched, setTouched] = useState({ brand: defaultBrand !== undefined, size: defaultSize !== undefined });

  function onName(v: string) {
    setName(v);
    const s = suggestFromProductName(v);
    if (!touched.brand) setBrand(s.brand);
    if (!touched.size) setSize(s.size);
  }

  return (
    <>
      <label className={`${styles.field} ${styles.fieldWide}`}>Product name
        <input name="productName" className={styles.input} required minLength={2} maxLength={160} value={name} onChange={(e) => onName(e.target.value)}
          placeholder="Nivea Nourishing Body Lotion 400 ml" autoComplete="off" data-testid="new-product" />
      </label>
      <label className={styles.field}>Brand<span className={styles.hint}>From the name — check it</span>
        <input name="brand" className={styles.input} required maxLength={120} value={brand} onChange={(e) => { setBrand(e.target.value); setTouched((t) => ({ ...t, brand: true })); }} data-testid="new-brand" />
      </label>
      <label className={styles.field}>Size<span className={styles.hint}>As printed, e.g. 400 ml</span>
        <input name="size" className={styles.input} required maxLength={40} value={size} onChange={(e) => { setSize(e.target.value); setTouched((t) => ({ ...t, size: true })); }} data-testid="new-size" />
      </label>
    </>
  );
}
