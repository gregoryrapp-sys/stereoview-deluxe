-- ---------------------------------------------------------------------------
-- Videos that live elsewhere: a pasted link (any https host, YouTube, Vimeo,
-- Google Drive, a Dropbox file) or a video in an imported Dropbox folder.
--
-- Such a video is an ordinary photos row whose storage_path (and thumb_path)
-- is its poster image in the photographer's folder, so the folder guard,
-- signed URLs, RLS, copy/move and delete all work unchanged. What plays:
--   - video_url set: that link (see supabase/functions/_shared/videoLinks.ts);
--   - dropbox_name ending in .mp4/.mov/.m4v while storage_path is an image:
--     that file in the album's Dropbox folder, streamed from Dropbox.
-- Nothing is copied: these files run to hundreds of megabytes.
-- ---------------------------------------------------------------------------
alter table public.photos
  add column if not exists video_url text;

alter table public.photos
  drop constraint if exists photos_video_url_https;
alter table public.photos
  add constraint photos_video_url_https
  check (video_url is null or (video_url ~ '^https://' and length(video_url) <= 2048));

comment on column public.photos.video_url is
  'A video played from this link; storage_path is then its poster image.';
