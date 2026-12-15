import { useCallback, useEffect, useRef, useState } from 'react';
import { type DropboxFile, fetchDropboxPhotos } from '@/services/galleryService';

export type ListingStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface DropboxListing {
  files: DropboxFile[];
  /**
   * 'loading' from the very first render for a new folder - before the
   * request has even started - so a page never shows "0 photos" or "This
   * album is empty" for a folder that simply has not been listed yet.
   * A refresh keeps the current status and files on screen meanwhile.
   */
  status: ListingStatus;
  /** Lists the folder again now. False when it could not be listed. */
  refresh: () => Promise<boolean>;
  /** A refresh the user asked for is running (the automatic one is silent). */
  refreshing: boolean;
}

const NO_FILES: DropboxFile[] = [];
/** How often an open live album looks for new photos. One small request each. */
export const LIVE_REFRESH_MS = 60_000;
/** After failures (rate limit, no network) the checks space out up to this. */
const MAX_BACKOFF_MS = 10 * 60_000;

const listingKey = (files: DropboxFile[]) =>
  files.map((file) => `${file.id}:${file.name}:${file.client_modified ?? ''}`).sort().join('|');

/**
 * The files of a live Dropbox album's folder; null folder = not a live album.
 *
 * The listing is one request, so its result is the final count: it is either
 * not in yet (loading) or complete (ready). Results are tied to the folder
 * they were fetched for, so switching albums never shows the previous
 * album's files while the next one loads.
 *
 * While the page is on screen the folder is listed again every minute, so
 * photos added during an event appear by themselves. `paused` holds that off
 * while a photo is open: the viewer pages by position, and a new file would
 * move the picture being looked at. A check that came due runs on resuming.
 */
export function useDropboxListing(
  folderUrl: string | null | undefined,
  onError?: (error: Error) => void,
  { paused = false }: { paused?: boolean } = {},
): DropboxListing {
  const [result, setResult] = useState<{ folderUrl: string; files: DropboxFile[]; failed: boolean } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const folderRef = useRef(folderUrl);
  folderRef.current = folderUrl;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const lastCheckRef = useRef(0);
  const failuresRef = useRef(0);

  useEffect(() => {
    if (!folderUrl) return;
    let cancelled = false;
    lastCheckRef.current = Date.now();
    failuresRef.current = 0;
    fetchDropboxPhotos(folderUrl, { includeVideos: true }).then(
      (files) => {
        if (!cancelled) setResult({ folderUrl, files, failed: false });
      },
      (error) => {
        if (cancelled) return;
        console.error('Failed to list Dropbox folder', error);
        setResult({ folderUrl, files: NO_FILES, failed: true });
        onErrorRef.current?.(error instanceof Error ? error : new Error(String(error)));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [folderUrl]);

  /** Lists again without disturbing what is on screen; a failure changes nothing. */
  const relist = useCallback(async (): Promise<boolean> => {
    const folder = folderRef.current;
    if (!folder) return false;
    lastCheckRef.current = Date.now();
    try {
      const files = await fetchDropboxPhotos(folder, { includeVideos: true });
      failuresRef.current = 0;
      if (folderRef.current !== folder) return true;
      if (pausedRef.current) {
        // A photo was opened meanwhile: look again once it is closed.
        lastCheckRef.current = 0;
        return true;
      }
      setResult((current) =>
        current?.folderUrl === folder && !current.failed && listingKey(current.files) === listingKey(files)
          ? current
          : { folderUrl: folder, files, failed: false },
      );
      return true;
    } catch (error) {
      failuresRef.current += 1;
      console.warn('Dropbox folder could not be refreshed', error);
      return false;
    }
  }, []);

  const loaded = !!folderUrl && result?.folderUrl === folderUrl;
  useEffect(() => {
    if (!loaded || paused) return;
    let timer = 0;
    let stopped = false;
    const schedule = () => {
      window.clearTimeout(timer);
      if (stopped || document.visibilityState === 'hidden') return;
      const every = Math.min(LIVE_REFRESH_MS * 2 ** failuresRef.current, MAX_BACKOFF_MS);
      const due = Math.max(0, lastCheckRef.current + every - Date.now());
      timer = window.setTimeout(() => void relist().then(schedule), due);
    };
    schedule();
    // Nothing is checked in a background tab; coming back catches up.
    document.addEventListener('visibilitychange', schedule);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [loaded, paused, folderUrl, relist]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      return await relist();
    } finally {
      setRefreshing(false);
    }
  }, [relist]);

  const current = folderUrl && result?.folderUrl === folderUrl ? result : null;
  return {
    files: current?.files ?? NO_FILES,
    status: !folderUrl ? 'idle' : !current ? 'loading' : current.failed ? 'error' : 'ready',
    refresh,
    refreshing,
  };
}
