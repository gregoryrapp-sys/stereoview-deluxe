import { useEffect, useState } from 'react';
import { fetchDropboxStreamUrl, type GalleryPhoto } from '@/services/galleryService';

/**
 * Where the viewer plays a video from.
 *
 * Uploaded videos (and QuickView files) already carry their URL. A video in
 * a live Dropbox folder first gets a temporary stream link, so the browser
 * plays it straight from Dropbox - range requests for seeking, CORS allowed
 * for drawing into the eye canvases - and none of it passes through us.
 */
export function useVideoSource(photo: GalleryPhoto, isVideo: boolean): { src: string | null; error: string | null } {
  const folderUrl = photo.dropboxVideo?.folderUrl;
  const fileName = photo.dropboxVideo?.fileName;
  const [resolved, setResolved] = useState<{ key: string; src: string | null; error: string | null } | null>(null);

  const key = folderUrl && fileName ? `${folderUrl}\n${fileName}` : null;

  useEffect(() => {
    if (!isVideo || !key || !folderUrl || !fileName) return;
    let cancelled = false;
    fetchDropboxStreamUrl({ folderUrl, fileName }).then(
      (src) => !cancelled && setResolved({ key, src, error: null }),
      (error) =>
        !cancelled &&
        setResolved({
          key,
          src: null,
          error: error instanceof Error && error.message ? error.message : 'The video could not be opened from Dropbox.',
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [isVideo, key, folderUrl, fileName]);

  if (!isVideo) return { src: null, error: null };
  if (!key) return { src: photo.src || null, error: null };
  // Still asking Dropbox (or the answer is for a previous video): nothing to play yet.
  if (resolved?.key !== key) return { src: null, error: null };
  return { src: resolved.src, error: resolved.error };
}
