-- UX refinement pass (2026-11-22): manageable views during capture and real verification stages.
--  * scan_images.requested_view: which view the user was asked for (labels a photo whose evidence is unreadable).
--  * barcode_results.image_id: a barcode read from a photo is removed with that photo (barcodes are only ever read from photos).
--  * scans.analysis_stages: live, neutral pipeline stage states for the verification screen (no verdict content).

alter table public.scan_images
  add column requested_view text check (requested_view in
    ('show_front','show_back_label','show_barcode','show_manufacturer_details','show_bottom','move_closer_expiry','rotate_slowly'));

alter table public.barcode_results
  add column image_id uuid references public.scan_images (id) on delete cascade;

alter table public.scans add column analysis_stages jsonb;
