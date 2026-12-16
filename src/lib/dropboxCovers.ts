import type { AlbumRecord } from '@/types/database';
import { isLiveDropboxAlbum } from '@/lib/albumSource';
import { dropboxCoverBlob } from '@/lib/dropboxVideoPoster';
import { fetchDropboxFolderCover } from '@/services/galleryService';

/** A file in a Dropbox folder; without a name, the folder's first photo stands in. */
export interface DropboxCoverSource {
  folderUrl: string;
  fileName?: string | null;
}

export interface DropboxCoverJob {
  key: string;
  /** Tried in order until one gives a picture. */
  sources: DropboxCoverSource[];
}

export interface LoadedDropboxCover {
  blob: Blob;
  name: string;
}

/** Each cover is one or two function calls; a page can need dozens. */
const CONCURRENCY = 6;
/** Waits before the second and third try: Dropbox limits bursts of requests for a few seconds. */
const RETRY_DELAYS_MS = [1_500, 6_000];
/** A dead link in one album should not cost a call per album of a large event. */
const MAX_EVENT_SOURCES = 3;

/**
 * Where an event with no cover of its own takes one from: its Live Dropbox
 * albums, each by its chosen cover (which needs no folder listing) or else
 * its first photo.
 */
type CoverAlbum = Pick<AlbumRecord, 'event_id' | 'source_type' | 'import_state' | 'dropbox_folder_url' | 'dropbox_cover_image_name'>;

export function eventCoverSources(eventId: string, albums: CoverAlbum[]): DropboxCoverSource[] {
  return albums
    .filter((album) => album.event_id === eventId && isLiveDropboxAlbum(album) && album.dropbox_folder_url)
    .slice(0, MAX_EVENT_SOURCES)
    .map((album) => ({ folderUrl: album.dropbox_folder_url!, fileName: album.dropbox_cover_image_name }));
}

async function loadOne({ folderUrl, fileName }: DropboxCoverSource): Promise<LoadedDropboxCover | null> {
  if (fileName) return { blob: await dropboxCoverBlob({ folderUrl, fileName }), name: fileName };
  const first = await fetchDropboxFolderCover(folderUrl, { includeVideos: true });
  if (!first) return null;
  return { blob: await dropboxCoverBlob({ folderUrl, fileName: first.name, modified: first.client_modified }), name: first.name };
}

/** The first source that gives a picture; null when all are empty, the last error when any failed. */
async function loadJob(job: DropboxCoverJob, load: typeof loadOne): Promise<LoadedDropboxCover | null> {
  let failure: unknown = null;
  for (const source of job.sources) {
    try {
      const cover = await load(source);
      if (cover) return cover;
    } catch (error) {
      failure = error;
    }
  }
  if (failure) throw failure;
  return null;
}

/**
 * Loads covers and hands over each one as it arrives, so a slow folder holds
 * up no other. Those that fail are tried again a little later, then given up.
 */
export async function loadDropboxCovers(
  jobs: DropboxCoverJob[],
  onCover: (key: string, cover: LoadedDropboxCover) => void,
  {
    isCancelled = () => false,
    load = loadOne,
    retryDelays = RETRY_DELAYS_MS,
  }: { isCancelled?: () => boolean; load?: typeof loadOne; retryDelays?: number[] } = {},
): Promise<void> {
  let pending = jobs;
  for (let attempt = 0; ; attempt++) {
    const failed: DropboxCoverJob[] = [];
    let next = 0;
    const lastAttempt = attempt >= retryDelays.length;
    const worker = async () => {
      while (next < pending.length && !isCancelled()) {
        const job = pending[next++];
        try {
          const cover = await loadJob(job, load);
          if (cover && !isCancelled()) onCover(job.key, cover);
        } catch (error) {
          failed.push(job);
          if (lastAttempt) {
            // The card keeps its placeholder; usually a Dropbox link that no
            // longer resolves, which the owner fixes in Album Settings.
            console.warn('Dropbox cover unavailable, showing placeholder:', error instanceof Error ? error.message : error);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker));
    if (failed.length === 0 || lastAttempt || isCancelled()) return;
    await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
    pending = failed;
  }
}
