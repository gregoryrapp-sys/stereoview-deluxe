import { useEffect, useState } from 'react';
import { fetchDropboxStreamUrl, type GalleryPhoto } from '@/services/galleryService';
import { isVideoPhoto } from '@/lib/media';

/**
 * Where a video item plays from.
 *
 * Uploaded videos (and QuickView files) already carry their URL. A video in
 * a Dropbox folder first gets a temporary stream link, so the browser plays it
 * straight from Dropbox - range requests for seeking, CORS allowed for drawing
 * into the eye canvases - and none of it passes through us.
 */
export function videoSourceKey(photo: GalleryPhoto): string | null {
  const dropbox = photo.dropboxVideo;
  if (dropbox) return `dropbox\n${dropbox.folderUrl}\n${dropbox.fileName}`;
  return photo.src || null;
}

export async function resolveVideoSource(photo: GalleryPhoto): Promise<string> {
  const dropbox = photo.dropboxVideo;
  if (dropbox) return fetchDropboxStreamUrl({ folderUrl: dropbox.folderUrl, fileName: dropbox.fileName });
  if (!photo.src) throw new Error('This video has no address.');
  return photo.src;
}

/** Whether a source needs a round trip before it can play (worth starting early). */
const needsResolving = (photo: GalleryPhoto) => !!photo.dropboxVideo;

export function useVideoSource(photo: GalleryPhoto, isVideo: boolean): { src: string | null; error: string | null } {
  const key = isVideo ? videoSourceKey(photo) : null;
  const [resolved, setResolved] = useState<{ key: string; src: string | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!key || !needsResolving(photo)) return;
    let cancelled = false;
    resolveVideoSource(photo).then(
      (src) => !cancelled && setResolved({ key, src, error: null }),
      (error) =>
        !cancelled &&
        setResolved({
          key,
          src: null,
          error: error instanceof Error && error.message ? error.message : 'The video could not be opened.',
        }),
    );
    return () => {
      cancelled = true;
    };
    // `key` identifies the source; the photo object may be rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!isVideo) return { src: null, error: null };
  if (!needsResolving(photo)) return { src: photo.src || null, error: null };
  // Still resolving (or the answer is for a previous video): nothing to play yet.
  if (resolved?.key !== key) return { src: null, error: null };
  return { src: resolved.src, error: resolved.error };
}

/**
 * Gets the neighbouring videos ready to start: their stream links resolved
 * (cached, so opening one skips that round trip) and their headers - the
 * duration, size and index a player needs before the first frame - fetched
 * by a detached element with preload="metadata". Only the header, never the
 * video itself: these files run to hundreds of megabytes.
 */
export function usePreloadVideoStarts(items: GalleryPhoto[]): void {
  const videos = items.filter(isVideoPhoto);
  const keys = videos.map(videoSourceKey).filter(Boolean).join('\n\n');

  useEffect(() => {
    if (!keys) return;
    let cancelled = false;
    const elements: HTMLVideoElement[] = [];
    for (const photo of videos) {
      resolveVideoSource(photo).then(
        (src) => {
          if (cancelled) return;
          const element = document.createElement('video');
          element.crossOrigin = 'anonymous';
          element.muted = true;
          element.preload = 'metadata';
          element.src = src;
          elements.push(element);
        },
        () => undefined, // the viewer reports it if this video is opened
      );
    }
    return () => {
      cancelled = true;
      for (const element of elements) {
        element.removeAttribute('src');
        element.load(); // stops any download still running
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);
}
