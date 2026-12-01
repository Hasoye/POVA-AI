"use client";
import { useEffect } from "react";

/**
 * Admin pages (Phase 33): a photo dropped anywhere outside a photo slot must not make the browser open the file and
 * leave the page (unsaved form, uploads in progress). Photo slots handle their own drops; elsewhere a drop does nothing.
 */
export function DropGuard() {
  useEffect(() => {
    const files = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const inZone = (e: DragEvent) => e.target instanceof Element && !!e.target.closest("[data-dropzone]");
    const over = (e: DragEvent) => {
      if (!files(e) || inZone(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    };
    const drop = (e: DragEvent) => { if (files(e) && !inZone(e)) e.preventDefault(); };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); };
  }, []);
  return null;
}
