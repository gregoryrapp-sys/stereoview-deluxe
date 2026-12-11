import type { AlbumRecord } from '@/types/database';

/**
 * Whether an album's photos are still streamed from Dropbox at view time.
 *
 * `source_type === 'dropbox'` means "this album has a Dropbox folder behind
 * it" and never changes - shipped Capacitor bundles are frozen on it and keep
 * streaming live. `import_state` says whether the photos have been imported
 * into Storage. Read surfaces (galleries, covers, the viewer) must use THIS
 * predicate, so an album flips from live to imported per row, with no deploy,
 * and flips back with one UPDATE if an import goes wrong.
 *
 * Owner-side code that means "this album is linked to Dropbox" (the folder URL
 * field, the Sync button, the upload restriction) keeps checking source_type.
 */
export function isLiveDropboxAlbum(
  album: Pick<AlbumRecord, 'source_type'> & { import_state?: AlbumRecord['import_state'] } | null | undefined,
): boolean {
  return !!album && album.source_type === 'dropbox' && album.import_state !== 'imported';
}

/** Linked to Dropbox and already serving from Storage. */
export function isImportedDropboxAlbum(
  album: Pick<AlbumRecord, 'source_type'> & { import_state?: AlbumRecord['import_state'] } | null | undefined,
): boolean {
  return !!album && album.source_type === 'dropbox' && album.import_state === 'imported';
}

/**
 * Why a pasted Dropbox link can't be an album's folder, or null when it can.
 *
 * The folder is listed through Dropbox's shared-link API, which needs a
 * public *folder* link (`/scl/fo/…`, or the older `/sh/…`). A folder name,
 * a path, or a link to a single file saves fine but lists nothing, and the
 * album then shows "Photos could not be listed" to every visitor.
 */
export function dropboxFolderLinkProblem(input: string): string | null {
  const text = input.trim();
  if (!text) return 'Paste the Dropbox folder link.';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return 'This is not a link. In Dropbox, open the folder, choose Share → Copy link, and paste it here.';
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || (host !== 'dropbox.com' && host !== 'www.dropbox.com')) {
    return 'This is not a Dropbox link. In Dropbox, open the folder, choose Share → Copy link, and paste it here.';
  }
  if (/^\/(scl\/fo|sh)\//.test(url.pathname)) return null;
  if (/^\/(scl\/fi|s)\//.test(url.pathname)) {
    return 'This links to a single file. Share the folder that holds the photos instead.';
  }
  return 'This Dropbox link is not a shared folder link. In Dropbox, open the folder, choose Share → Copy link, and paste it here.';
}

export type AlbumSourceKind = 'upload' | 'dropbox-live' | 'dropbox-sync';

/**
 * Where an album's photos come from, as the owner names it: uploaded by hand,
 * streamed live from a Dropbox folder, or imported from one and kept in sync.
 */
export function albumSourceKind(
  album: Pick<AlbumRecord, 'source_type'> & { import_state?: AlbumRecord['import_state'] },
): AlbumSourceKind {
  if (album.source_type !== 'dropbox') return 'upload';
  return isImportedDropboxAlbum(album) ? 'dropbox-sync' : 'dropbox-live';
}

export const ALBUM_SOURCE_LABEL: Record<AlbumSourceKind, string> = {
  upload: 'Manual Upload',
  'dropbox-live': 'Dropbox Live',
  'dropbox-sync': 'Dropbox Sync',
};
