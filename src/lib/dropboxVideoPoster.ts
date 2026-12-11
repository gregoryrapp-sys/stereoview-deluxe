import { makeSbsVideoThumbnail } from '@/lib/makeThumbnail';
import { fetchDropboxPosterBlob, fetchDropboxStreamUrl, fetchDropboxThumbnailBlob, saveDropboxPoster } from '@/services/galleryService';
import { isVideoPath } from '@/lib/media';

/**
 * The grid poster of a video in a live Dropbox folder.
 *
 * Dropbox renders thumbnails of images only, so a video's poster is made in
 * the browser from about a second in (only that much of the video is read,
 * through range requests on the stream link). When the photographer's own
 * browser makes it, it is saved to the shared thumbnail cache, and every
 * visitor after that gets the ready-made one. A visitor who arrives first
 * makes one for themselves without saving it.
 *
 * At most two are made at once: each one opens a video decoder.
 */

export interface PosterDeps {
  cached: typeof fetchDropboxPosterBlob;
  streamUrl: typeof fetchDropboxStreamUrl;
  make: (url: string) => Promise<{ blob: Blob }>;
  save: typeof saveDropboxPoster;
}

const defaultDeps: PosterDeps = {
  cached: fetchDropboxPosterBlob,
  streamUrl: fetchDropboxStreamUrl,
  make: makeSbsVideoThumbnail,
  save: saveDropboxPoster,
};

const MAX_MAKING = 2;
let making = 0;
const waiting: Array<() => void> = [];

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (making >= MAX_MAKING) await new Promise<void>((resolve) => waiting.push(resolve));
  making += 1;
  try {
    return await task();
  } finally {
    making -= 1;
    waiting.shift()?.();
  }
}

export async function dropboxVideoPoster(
  {
    folderUrl,
    fileName,
    modified,
    saveForAlbumId,
  }: { folderUrl: string; fileName: string; modified?: string; saveForAlbumId?: string | null },
  deps: PosterDeps = defaultDeps,
): Promise<Blob> {
  const cached = await deps.cached({ folderUrl, fileName, modified });
  if (cached) return cached;

  const { blob } = await limited(async () => deps.make(await deps.streamUrl({ folderUrl, fileName })));
  if (saveForAlbumId) {
    // Best effort: the grid already has its poster either way.
    deps.save({ albumId: saveForAlbumId, fileName, modified, poster: blob }).catch((error) =>
      console.warn('Could not save the video poster for visitors', fileName, error),
    );
  }
  return blob;
}

/**
 * The picture for a Live Dropbox cover: a photo's Dropbox thumbnail, or a
 * video's poster (the same one its grid tile shows, so `modified` should be
 * the listing's client_modified). Covers never save posters: the album's own
 * grid does that when its photographer opens it.
 */
export async function dropboxCoverBlob({
  folderUrl,
  fileName,
  modified,
}: {
  folderUrl: string;
  fileName: string;
  modified?: string;
}): Promise<Blob> {
  return isVideoPath(fileName)
    ? await dropboxVideoPoster({ folderUrl, fileName, modified })
    : await fetchDropboxThumbnailBlob({ folderUrl, fileName });
}
