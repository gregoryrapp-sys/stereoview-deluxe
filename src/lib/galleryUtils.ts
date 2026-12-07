import type { GalleryPhoto } from '@/services/galleryService';
import type { AlbumRecord, EventRecord } from '@/types/database';
import { isLiveDropboxAlbum } from '@/lib/albumSource';

export type DropboxCoverMap = Record<string, { src: string; name: string }>;

/**
 * Where a live Dropbox album with no chosen cover keeps its stand-in (the
 * folder's first photo). Apart from `album.id`, which holds the chosen
 * cover, so the album settings never mistake the stand-in for a choice.
 */
export const albumDefaultCoverKey = (albumId: string) => `album-default:${albumId}`;

export const COLLECTION_SORT_OPTIONS = [
  { value: 'title_asc', label: 'Name A-Z' },
  { value: 'title_desc', label: 'Name Z-A' },
  { value: 'created_at_desc', label: 'Date New-Old' },
  { value: 'created_at_asc', label: 'Date Old-New' },
];

/** Alphabetical by title, as people read it: case-insensitive, "Album 2" before "Album 10". */
export function byTitle<T extends { title: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
}

export function getCoverPhoto(photos: GalleryPhoto[], coverPhotoId?: string | null): GalleryPhoto | null {
  return photos.find((photo) => photo.id === coverPhotoId) ?? photos[0] ?? null;
}

export function resolveEventCover(
  event: EventRecord,
  eventPhotos: GalleryPhoto[],
  dropboxCoverUrls: DropboxCoverMap,
): GalleryPhoto | null {
  // 1. Explicitly set Dropbox cover
  if (event.dropbox_cover_album_id && event.dropbox_cover_image_name) {
    const coverKey = `event-cover:${event.dropbox_cover_album_id}:${event.dropbox_cover_image_name}`;
    const coverInfo = dropboxCoverUrls[coverKey];
    if (coverInfo) {
      return {
        id: coverKey,
        src: coverInfo.src,
        alt: coverInfo.name,
        eventId: event.id,
        albumId: event.dropbox_cover_album_id,
      };
    }
  }

  // 2. Uploaded cover (explicit or fallback to first photo)
  const uploaded = getCoverPhoto(eventPhotos, event.cover_photo_id);
  if (uploaded) return uploaded;

  // 3. Default fetched Dropbox cover (first photo of first dropbox album)
  const defaultCover = dropboxCoverUrls[`event:${event.id}`];
  if (defaultCover) {
    return { id: `event-cover-${event.id}`, src: defaultCover.src, alt: defaultCover.name, eventId: event.id };
  }

  return null;
}

export function resolveAlbumCover(
  album: AlbumRecord,
  albumPhotos: GalleryPhoto[],
  dropboxCoverUrls: DropboxCoverMap,
): GalleryPhoto | null {
  if (isLiveDropboxAlbum(album) && album.dropbox_cover_image_name) {
    const coverInfo = dropboxCoverUrls[album.id];
    if (coverInfo) {
      return {
        id: `${album.id}-${album.dropbox_cover_image_name}`,
        src: coverInfo.src,
        alt: coverInfo.name,
        albumId: album.id,
        eventId: album.event_id,
      };
    }
    return null;
  }
  if (isLiveDropboxAlbum(album)) {
    // No cover chosen: the folder's first photo, as events already do.
    const defaultCover = dropboxCoverUrls[albumDefaultCoverKey(album.id)];
    if (defaultCover) {
      return {
        id: `album-cover-${album.id}`,
        src: defaultCover.src,
        alt: defaultCover.name,
        albumId: album.id,
        eventId: album.event_id,
      };
    }
  }
  return getCoverPhoto(albumPhotos, album.cover_photo_id);
}
