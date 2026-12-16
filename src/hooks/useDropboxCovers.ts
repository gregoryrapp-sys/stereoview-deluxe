import { useEffect, useRef, useState } from 'react';
import type { AlbumRecord, EventRecord } from '@/types/database';
import { isLiveDropboxAlbum } from '@/lib/albumSource';
import { eventCoverSources, loadDropboxCovers, type DropboxCoverJob } from '@/lib/dropboxCovers';
import { albumDefaultCoverKey, type DropboxCoverMap } from '@/lib/galleryUtils';

/**
 * Fetches and caches Dropbox cover images for albums and events of live (not
 * yet imported) Dropbox albums. Imported albums never come here: their covers
 * are ordinary photos with thumbnails in Storage.
 *
 * - `albumCoverSources`: albums to resolve explicit album covers for (e.g. the
 *   albums of the currently viewed event).
 * - `events` / `albums`: the full gallery data used to resolve both explicit
 *   event covers and default covers (first photo of the first Dropbox album).
 *
 * Every cover is a thumbnail from the proxy's Storage cache (about 60 KB),
 * held as an object URL and revoked on unmount. Direct Dropbox links were
 * used before; they carry the full original and Dropbox serves them with
 * `application/binary` + nosniff, which an <img> may refuse.
 *
 * Returns the cover map, a setter so callers can register extra covers (e.g.
 * profile covers in the management page), and `trackObjectUrl` so those
 * callers' object URLs are revoked together with the hook's own.
 */
export function useDropboxCovers(
  events: EventRecord[],
  albums: AlbumRecord[],
  albumCoverSources: AlbumRecord[],
): {
  dropboxCoverUrls: DropboxCoverMap;
  setDropboxCoverUrls: React.Dispatch<React.SetStateAction<DropboxCoverMap>>;
  trackObjectUrl: (url: string) => string;
} {
  const [dropboxCoverUrls, setDropboxCoverUrls] = useState<DropboxCoverMap>({});

  // Each cover is asked for once per mount, however often the gallery data
  // is refreshed; loadDropboxCovers does its own few retries.
  const attempted = useRef<Set<string>>(new Set());
  const claim = (key: string): boolean => {
    if (attempted.current.has(key)) return false;
    attempted.current.add(key);
    return true;
  };

  const objectUrls = useRef<string[]>([]);
  const trackObjectUrl = (url: string): string => {
    objectUrls.current.push(url);
    return url;
  };
  const unmounted = useRef(false);
  useEffect(() => {
    const asked = attempted.current;
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      asked.clear();
      objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
      objectUrls.current = [];
    };
  }, []);

  useEffect(() => {
    const jobs: DropboxCoverJob[] = [];
    const add = (key: string, sources: DropboxCoverJob['sources']) => {
      if (sources.length > 0 && !dropboxCoverUrls[key] && claim(key)) jobs.push({ key, sources });
    };

    // Live albums on screen: the chosen cover, or else the folder's first
    // photo (one listing to learn its name, then the cached thumbnail).
    for (const album of albumCoverSources ?? []) {
      if (!isLiveDropboxAlbum(album) || !album.dropbox_folder_url) continue;
      add(album.dropbox_cover_image_name ? album.id : albumDefaultCoverKey(album.id), [
        { folderUrl: album.dropbox_folder_url, fileName: album.dropbox_cover_image_name },
      ]);
    }

    for (const event of events ?? []) {
      if (event.dropbox_cover_album_id && event.dropbox_cover_image_name) {
        const album = albums.find((a) => a.id === event.dropbox_cover_album_id);
        if (album?.dropbox_folder_url) {
          add(`event-cover:${event.dropbox_cover_album_id}:${event.dropbox_cover_image_name}`, [
            { folderUrl: album.dropbox_folder_url, fileName: event.dropbox_cover_image_name },
          ]);
        }
      }
      if (!event.cover_photo_id) add(`event:${event.id}`, eventCoverSources(event.id, albums));
    }

    if (jobs.length === 0) return;
    void loadDropboxCovers(
      jobs,
      (key, { blob, name }) => {
        const src = trackObjectUrl(URL.createObjectURL(blob));
        setDropboxCoverUrls((prev) => ({ ...prev, [key]: { src, name } }));
      },
      { isCancelled: () => unmounted.current },
    );
    // dropboxCoverUrls only says what is already here; its changes start no work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, albums, albumCoverSources]);

  return { dropboxCoverUrls, setDropboxCoverUrls, trackObjectUrl };
}
