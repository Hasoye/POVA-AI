"use client";
import { useRef } from "react";
import { deleteProduct } from "./actions";
import { SubmitButton } from "./UploadForm";
import styles from "./admin.module.css";

/** Delete needs a confirmation: the button only opens this dialog; Cancel closes it and nothing is sent. */
export function DeleteProductButton({ variantId, name }: { variantId: string; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className={styles.btnLink} onClick={() => dialog.current?.showModal()} aria-label={`Delete ${name}`} data-testid="product-delete">Delete</button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby={`del-${variantId}`} data-testid="delete-dialog">
        <h2 id={`del-${variantId}`} className={styles.h2}>Delete product?</h2>
        <p className={styles.muted}>This will remove this product and its product setup from P.O.V.A.</p>
        <form action={deleteProduct} className={styles.dialogActions}>
          <input type="hidden" name="variantId" value={variantId} />
          <button type="button" className={styles.btnGhost} onClick={() => dialog.current?.close()} data-testid="delete-cancel" autoFocus>Cancel</button>
          <SubmitButton className={styles.btnDanger} testId="delete-confirm">Delete product</SubmitButton>
        </form>
      </dialog>
    </>
  );
}
