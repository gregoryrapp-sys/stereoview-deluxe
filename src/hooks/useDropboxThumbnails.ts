import { useEffect, useRef, useState } from 'react';
import { type DropboxFile, fetchDropboxThumbnailBlob, mapWithConcurrency } from '@/services/galleryService';
import { dropboxVideoPoster } from '@/lib/dropboxVideoPoster';
import { isVideoPath } from '@/lib/media';

/** A live album of 70 photos must not open 70 Dropbox requests at once. */
const THUMBNAIL_CONCURRENCY = 6;

/**
 * Object URLs of cached Dropbox thumbnails for the files of one live album,
 * keyed by file id.
 *
 * Every grid that lists a live (not yet imported) Dropbox album reads from
 * here: the public album page, the signed-in gallery and album management.
 * The thumbnails come from the proxy's Storage cache after their first view,
 * so a grid costs one small request per tile instead of a multi-megabyte
 * original. The viewer still fetches the original of the photo being viewed.
 * A thumbnail is revoked when its file leaves the folder, and all of them
 * when the folder changes or the component unmounts.
 *
 * `failed` holds the files whose thumbnail could not be fetched, so a grid can
 * stop showing them as still loading; `settled` counts both, for progress.
 *
 * Videos get a poster instead (see dropboxVideoPoster): cached, or made in
 * this browser and - with `posterAlbumId`, i.e. on the photographer's own
 * pages - saved for visitors.
 */
export interface DropboxThumbnails {
  urls: Record<string, string>;
  failed: Record<string, true>;
  /** Thumbnails fetched or given up on so far. */
  settled: number;
}

export function useDropboxThumbnails(
  folderUrl: string | null | undefined,
  files: DropboxFile[],
  { posterAlbumId }: { posterAlbumId?: string | null } = {},
): DropboxThumbnails {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Record<string, true>>({});
  /** Thumbnails on hand, by file id, with the version of the file they show. */
  const heldRef = useRef(new Map<string, { version: string; url: string }>());
  const filesKey = files.map((file) => `${file.id}:${file.client_modified ?? ''}`).join('|');

  // Another folder (or leaving the page): nothing carries over.
  useEffect(() => {
    const held = heldRef.current;
    return () => {
      held.forEach(({ url }) => URL.revokeObjectURL(url));
      held.clear();
      setUrls({});
      setFailed({});
    };
  }, [folderUrl]);

  // A live folder is listed again while it is open, so only what changed is
  // fetched: tiles already on screen keep their picture.
  useEffect(() => {
    const held = heldRef.current;
    const version = (file: DropboxFile) => file.client_modified ?? '';
    const wanted = new Map(files.map((file) => [file.id, version(file)]));
    for (const [id, entry] of held) {
      if (wanted.get(id) === entry.version) continue;
      URL.revokeObjectURL(entry.url);
      held.delete(id);
    }
    const publish = () => setUrls(Object.fromEntries([...held].map(([id, entry]) => [id, entry.url])));
    publish();
    setFailed({});
    if (!folderUrl) return;

    let cancelled = false;
    void mapWithConcurrency(files.filter((file) => !held.has(file.id)), THUMBNAIL_CONCURRENCY, async (file) => {
      if (cancelled) return;
      let blob: Blob;
      try {
        const source = { folderUrl, fileName: file.name, modified: file.client_modified };
        blob = isVideoPath(file.name)
          ? await dropboxVideoPoster({ ...source, saveForAlbumId: posterAlbumId })
          : await fetchDropboxThumbnailBlob(source);
      } catch (error) {
        if (!cancelled) setFailed((current) => ({ ...current, [file.id]: true }));
        throw error;
      }
      if (cancelled) return;
      held.set(file.id, { version: version(file), url: URL.createObjectURL(blob) });
      publish();
    });

    return () => {
      cancelled = true;
    };
    // `files` is represented by filesKey so a re-created array with the same
    // contents does not refetch every thumbnail.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderUrl, filesKey]);

  return { urls, failed, settled: Object.keys(urls).length + Object.keys(failed).length };
}
