-- Private storage buckets (PRD §50, §51). Nothing is public; the server issues short-lived signed URLs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('scan-images', 'scan-images', false, 10485760, array['image/jpeg','image/png','image/webp']),
  ('reference-assets', 'reference-assets', false, 10485760, array['image/jpeg','image/png','image/webp']),
  ('counterfeit-assets', 'counterfeit-assets', false, 10485760, array['image/jpeg','image/png','image/webp']),
  ('report-images', 'report-images', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

-- Path convention: scan-images/<scan_id>/<image_id>.<ext> — built server-side from UUIDs only.
create policy scan_images_owner_read on storage.objects for select to authenticated
  using (bucket_id = 'scan-images' and public.owns_scan(((storage.foldername(name))[1])::uuid));
create policy staff_read_private on storage.objects for select to authenticated
  using (bucket_id in ('scan-images', 'reference-assets', 'counterfeit-assets', 'report-images') and public.is_staff());
-- No client insert/update/delete policies: uploads go through the validated server route.
