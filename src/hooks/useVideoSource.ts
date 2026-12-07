import { useEffect, useState } from 'react';
import { fetchDropboxStreamUrl, resolveDropboxVideoLink, type GalleryPhoto } from '@/services/galleryService';
import { isVideoPhoto } from '@/lib/media';
import { isEmbeddedVideoLink, parseVideoLink } from '../../supabase/functions/_shared/videoLinks';

/**
 * Where a video item plays from, and whether its host lets us read the frames.
 *
 * - Uploaded videos (and QuickView files) already carry their URL.
 * - A video in a Dropbox folder first gets a temporary stream link, so the
 *   browser plays it straight from Dropbox - range requests for seeking,
 *   CORS allowed - and none of it passes through us.
 * - A pasted Dropbox file link is resolved to its download address (same host).
 * - Any other pasted link plays as it is. Frames are drawn into the eye
 *   canvases either way; `cors` only says whether the element may ask for
 *   them with CORS (asking a host that does not allow it fails the load).
 * - YouTube / Vimeo / Google Drive links never come here: they play in their
 *   own embedded player (see EmbeddedVideoViewer).
 */
export interface VideoSource {
  src: string;
  cors: boolean;
}

export function videoSourceKey(photo: GalleryPhoto): string | null {
  const dropbox = photo.dropboxVideo;
  if (dropbox) return `dropbox\n${dropbox.folderUrl}\n${dropbox.fileName}`;
  if (photo.videoLink) return `link\n${photo.videoLink}`;
  return photo.src || null;
}

/** Whether a host answers with CORS: one byte asked for, the rest never read. */
async function allowsCors(url: string): Promise<boolean> {
  const controller = new AbortController();
  try {
    const response = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal: controller.signal, cache: 'no-store' });
    return response.ok;
  } catch {
    return false;
  } finally {
    controller.abort(); // a host that ignores Range must not send the whole file
  }
}

export async function resolveVideoSource(photo: GalleryPhoto): Promise<VideoSource> {
  const dropbox = photo.dropboxVideo;
  if (dropbox) {
    return { src: await fetchDropboxStreamUrl({ folderUrl: dropbox.folderUrl, fileName: dropbox.fileName }), cors: true };
  }
  if (photo.videoLink) {
    const link = parseVideoLink(photo.videoLink);
    if ('error' in link) throw new Error(link.error);
    if (isEmbeddedVideoLink(link)) throw new Error('This video plays in its own site’s player.');
    if (link.kind === 'dropbox') return { src: await resolveDropboxVideoLink(link.url), cors: true };
    return { src: link.url, cors: await allowsCors(link.url) };
  }
  if (!photo.src) throw new Error('This video has no address.');
  return { src: photo.src, cors: true };
}

/** Whether a source needs a round trip before it can play (worth starting early). */
const needsResolving = (photo: GalleryPhoto) => !!photo.dropboxVideo || !!photo.videoLink;

export function useVideoSource(
  photo: GalleryPhoto,
  isVideo: boolean,
): { src: string | null; cors: boolean; error: string | null } {
  const key = isVideo ? videoSourceKey(photo) : null;
  const [resolved, setResolved] = useState<{ key: string; source: VideoSource | null; error: string | null } | null>(null);

  useEffect(() => {
    if (!key || !needsResolving(photo)) return;
    let cancelled = false;
    resolveVideoSource(photo).then(
      (source) => !cancelled && setResolved({ key, source, error: null }),
      (error) =>
        !cancelled &&
        setResolved({
          key,
          source: null,
          error: error instanceof Error && error.message ? error.message : 'The video could not be opened.',
        }),
    );
    return () => {
      cancelled = true;
    };
    // `key` identifies the source; the photo object may be rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!isVideo) return { src: null, cors: true, error: null };
  if (!needsResolving(photo)) return { src: photo.src || null, cors: true, error: null };
  // Still resolving (or the answer is for a previous video): nothing to play yet.
  if (resolved?.key !== key) return { src: null, cors: true, error: null };
  return { src: resolved.source?.src ?? null, cors: resolved.source?.cors ?? true, error: resolved.error };
}

/**
 * Gets the neighbouring videos ready to start: their addresses resolved
 * (cached, so opening one skips that round trip) and their headers - the
 * duration, size and index a player needs before the first frame - fetched
 * by a detached element with preload="metadata". Only the header, never the
 * video itself: these files run to hundreds of megabytes.
 */
export function usePreloadVideoStarts(items: GalleryPhoto[]): void {
  const videos = items.filter((item) => isVideoPhoto(item) && !isEmbedded(item));
  const keys = videos.map(videoSourceKey).filter(Boolean).join('\n\n');

  useEffect(() => {
    if (!keys) return;
    let cancelled = false;
    const elements: HTMLVideoElement[] = [];
    for (const photo of videos) {
      resolveVideoSource(photo).then(
        ({ src, cors }) => {
          if (cancelled) return;
          const element = document.createElement('video');
          if (cors) element.crossOrigin = 'anonymous';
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

/** A pasted YouTube / Vimeo / Google Drive link: plays in that site's own player. */
export function isEmbedded(photo: GalleryPhoto): boolean {
  if (!photo.videoLink) return false;
  const link = parseVideoLink(photo.videoLink);
  return !('error' in link) && isEmbeddedVideoLink(link);
}
