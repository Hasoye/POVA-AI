-- Locked MVP rule (2026-11-22): no manual barcode entry. Barcodes are only ever read from product photos.
-- New rows must be 'detected' and tied to the photo they came from. NOT VALID keeps any historical rows untouched.
alter table public.barcode_results
  add constraint barcode_results_detected_only check (entry = 'detected' and image_id is not null) not valid;
