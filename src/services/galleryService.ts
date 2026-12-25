import type { Photo } from '@/data/photos';
import { FunctionsHttpError } from '@supabase/supabase-js';
import { FUNCTIONS_REGION, PHOTOS_BUCKET, SUPABASE_KEY, SUPABASE_URL, supabase } from '@/lib/supabase';
import { deriveThumbPath, photoObjectPath, type ThumbExtension } from '@/lib/photoPaths';
import { type PhotoFiles, unusedObjects } from '@/lib/photoFiles';
import { makeSbsThumbnail, makeSbsVideoThumbnail, type SbsThumbnail } from '@/lib/makeThumbnail';
import { isVideoPath, videoContentType } from '@/lib/media';
import { findSavedUpload, resumableUpload, videoUploadFingerprint } from '@/lib/resumableUpload';
import { albumAlignment, type StereoAlignment } from '@/lib/stereoAlign/types';
import { isLiveDropboxAlbum } from '@/lib/albumSource';
import { folderVideoLink, linkedVideoOf, parseVideoLink } from '../../supabase/functions/_shared/videoLinks';
import { VIDEO_POSTER_VERSION } from '../../supabase/functions/_shared/videoMedia';
import type {
  AlbumRecord,
  EventRecord,
  PhotoRecord,
  PhotographerDirectoryRow,
  Profile,
} from '@/types/database';

export interface GalleryPhoto extends Photo {
  albumId?: string;
  eventId?: string;
  storagePath?: string;
  /** Signed URL of the downscaled whole-SBS thumbnail, when one exists. Grids prefer it. */
  thumbSrc?: string;
  thumbPath?: string;
  /** The album's left/right order ("camera writes right-eye first"); no per-photo alignment. */
  alignment?: StereoAlignment;
  rightSrc?: string; // For Dropbox pairs
  created_at?: string;
  extension?: string; // File extension (lowercase, without dot) when available
  /** A video in a Dropbox folder (live, or left there by an import): streamed from Dropbox, never through us. */
  dropboxVideo?: { folderUrl: string; fileName: string };
  /** A pasted video link (a video file on any https host, or a Dropbox file). */
  videoLink?: string;
  /** Live Dropbox: the grid preview is still being fetched. */
  thumbPending?: boolean;
}

export interface DropboxFile {
  name: string;
  path_lower: string;
  id: string; // Dropbox ID
  src: string; // Direct download URL for <img> tags
  client_modified?: string; // Dropbox FileMetadata client_modified timestamp
}

export interface GalleryData {
  events: EventRecord[];
  albums: AlbumRecord[];
  photos: GalleryPhoto[];
}

/**
 * Rows as unlock-access/gallery returns them: never with the bcrypt hash, and
 * with `locked: true` on a private row the viewer has not unlocked (a stub with
 * id, slug, title and little else).
 */
export type PublicProfile = Omit<Profile, 'email' | 'password'> & { locked?: boolean };
export type PublicEvent = Omit<EventRecord, 'password'> & { locked?: boolean };
export type PublicAlbum = Omit<AlbumRecord, 'password'> & { locked?: boolean };

export interface SharedGalleryData {
  /** Photos per album id on the public listing pages, where `photos` carries only the covers. */
  photoCounts?: Record<string, number>;
  profile: PublicProfile;
  events: PublicEvent[];
  albums: PublicAlbum[];
  photos: GalleryPhoto[];
}

export interface PhotographerDirectoryItem extends PhotographerDirectoryRow {
  /** Private profile: shown with a lock, PIN required to open. */
  locked: boolean;
  coverPhoto?: GalleryPhoto | null;
  dropboxCoverFolderUrl?: string | null;
  dropboxCoverImageName?: string | null;
}

export type UploadImageSource =
  | {
      kind: 'file';
      file: File;
    }
  | {
      kind: 'url';
      url: string;
      fileName: string;
    };

/**
 * Signed URLs live for a week and are reused from a persisted cache.
 *
 * The old one-hour expiry was minted fresh on every fetch, so the URL string -
 * and with it the browser's HTTP cache key, and every in-app cache key derived
 * from `src` - changed on every single page load. Nothing could ever be a cache
 * hit. It also meant a gallery left open for an hour went dead.
 *
 * The trade is a bounded revocation tail: an album made private stays reachable
 * to whoever already holds a URL until it expires. A week is the deliberate
 * ceiling on that.
 */
const SIGNED_URL_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;

/** Re-sign below this much remaining life, so a URL never expires mid-session. */
const SIGNED_URL_MIN_REMAINING_MS = 12 * 60 * 60 * 1000;

/** Supabase caps a single createSignedUrls call; chunk well under it. */
const SIGNED_URL_BATCH_SIZE = 500;

const SIGNED_URL_STORAGE_KEY = 'svd:signed-urls:v1';
/** A URL handed to us by the server is worth keeping while it has at least this long to live. */
const ADOPTED_URL_MIN_REMAINING_MS = 60 * 60 * 1000;

/** One year. Photo objects are write-once under a UUID path, so they never change. */
export const PHOTO_CACHE_CONTROL_SECONDS = '31536000';

interface SignedUrlEntry {
  url: string;
  expiresAt: number;
}

let signedUrlCache: Map<string, SignedUrlEntry> | null = null;

function loadSignedUrlCache(): Map<string, SignedUrlEntry> {
  if (signedUrlCache) return signedUrlCache;

  signedUrlCache = new Map();
  try {
    const raw = localStorage.getItem(SIGNED_URL_STORAGE_KEY);
    if (raw) {
      const now = Date.now();
      for (const [path, entry] of Object.entries(JSON.parse(raw) as Record<string, SignedUrlEntry>)) {
        if (entry?.url && entry.expiresAt - now > ADOPTED_URL_MIN_REMAINING_MS) {
          signedUrlCache.set(path, entry);
        }
      }
    }
  } catch {
    // Private browsing, cleared site data, or a corrupt entry. Start empty -
    // this cache is an optimisation, never a source of truth.
  }
  return signedUrlCache;
}

function persistSignedUrlCache(): void {
  if (!signedUrlCache) return;
  try {
    localStorage.setItem(
      SIGNED_URL_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(signedUrlCache)),
    );
  } catch {
    // Quota exceeded or storage unavailable; the in-memory cache still works.
  }
}

/** `exp` of the JWT inside a Supabase signed URL, in ms; 0 when unreadable. */
function signedUrlExpiry(url: string): number {
  try {
    const token = new URL(url).searchParams.get('token');
    if (!token) return 0;
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

/**
 * Keeps a server-signed URL stable across page loads.
 *
 * The gallery function signs every path afresh on each request, so the same
 * cover arrived under a different URL on every visit and the browser cache
 * never matched. Prefer the URL this browser already holds for the path while
 * it is still valid; otherwise remember the fresh one, with the expiry read
 * from its own token. Call flushSignedUrlCache() once after a batch.
 */
export function adoptSignedUrl(path: string | undefined, freshUrl: string | undefined): string | undefined {
  if (!path || !freshUrl) return freshUrl;
  const cache = loadSignedUrlCache();
  const now = Date.now();
  const entry = cache.get(path);
  if (entry && entry.expiresAt - now > ADOPTED_URL_MIN_REMAINING_MS) return entry.url;
  cache.set(path, { url: freshUrl, expiresAt: signedUrlExpiry(freshUrl) || now + ADOPTED_URL_MIN_REMAINING_MS });
  return freshUrl;
}

export function flushSignedUrlCache(): void {
  persistSignedUrlCache();
}

/**
 * Signs many storage paths in one round trip, reusing still-valid URLs.
 *
 * Replaces one `createSignedUrl` HTTP request per photo - a 200-photo album
 * issued 200 concurrent requests, each running the three-table join inside
 * `can_read_storage_object`, before a single pixel could be requested.
 *
 * Paths that fail to sign are omitted from the result rather than failing the
 * whole gallery. That is safe here in a way it would not be during a sync: this
 * only decides what renders, so a missing object costs one broken tile, whereas
 * a short listing fed into a diff would read as a deletion.
 */
async function signStoragePaths(paths: string[]): Promise<Map<string, string>> {
  const cache = loadSignedUrlCache();
  const now = Date.now();
  const resolved = new Map<string, string>();
  const missing: string[] = [];

  for (const path of new Set(paths)) {
    const entry = cache.get(path);
    if (entry && entry.expiresAt - now > SIGNED_URL_MIN_REMAINING_MS) {
      resolved.set(path, entry.url);
    } else {
      missing.push(path);
    }
  }

  for (let offset = 0; offset < missing.length; offset += SIGNED_URL_BATCH_SIZE) {
    const chunk = missing.slice(offset, offset + SIGNED_URL_BATCH_SIZE);
    const { data, error } = await supabase.storage
      .from(PHOTOS_BUCKET)
      .createSignedUrls(chunk, SIGNED_URL_EXPIRES_IN_SECONDS);

    if (error) throw error;

    const expiresAt = Date.now() + SIGNED_URL_EXPIRES_IN_SECONDS * 1000;
    for (const item of data ?? []) {
      if (!item.path || !item.signedUrl) {
        console.warn('Could not sign storage object:', item.path, item.error);
        continue;
      }
      cache.set(item.path, { url: item.signedUrl, expiresAt });
      resolved.set(item.path, item.signedUrl);
    }
  }

  if (missing.length > 0) persistSignedUrlCache();

  return resolved;
}

/** Drops cached URLs for objects that no longer exist at that path (delete / move). */
function forgetSignedPaths(paths: string[]): void {
  const cache = loadSignedUrlCache();
  let changed = false;
  for (const path of paths) {
    if (cache.delete(path)) changed = true;
  }
  if (changed) persistSignedUrlCache();
}

function safeFileName(name: string) {
  return name.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-');
}

export function makeSlug(value: string) {
  return value
    .trim()
    .toLowerCase()
    // Apostrophes are dropped rather than treated as separators, so
    // "Ben and Isabel's Wedding" becomes ben-and-isabels-wedding rather than
    // ben-and-isabel-s-wedding. Must stay in step with public.slugify(), which
    // the DB triggers apply when a slug is submitted blank.
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function slugSuffix(): string {
  return Math.random().toString(36).slice(2, 6);
}

function withSlugCollisionSuffix(base: string): string {
  const suffix = slugSuffix();
  return base ? `${base}-${suffix}` : suffix;
}

export function getFileExtension(nameOrPath: string): string {
  const match = /\.([a-zA-Z0-9]+)$/.exec(nameOrPath.trim());
  return match ? match[1].toLowerCase() : '';
}

function getFileModifiedIso(file: File | null | undefined): string | null {
  if (!file || typeof file.lastModified !== 'number' || !file.lastModified) return null;
  return new Date(file.lastModified).toISOString();
}

function getSourceModifiedIso(source: UploadImageSource): string | null {
  return source.kind === 'file' ? getFileModifiedIso(source.file) : null;
}

function loadImageUrl(url: string, label: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new window.Image();

    image.onload = () => {
      resolve(image);
    };
    image.onerror = () => {
      reject(new Error(`Could not load ${label}`));
    };
    image.src = url;
  });
}

async function loadImageSource(source: UploadImageSource): Promise<HTMLImageElement> {
  if (source.kind === 'file') {
    const url = URL.createObjectURL(source.file);

    try {
      return await loadImageUrl(url, source.file.name);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const response = await fetch(source.url);
  if (!response.ok) {
    throw new Error(`Could not download ${source.fileName}`);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);

  try {
    return await loadImageUrl(url, source.fileName);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function drawContainedImage(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const imageRatio = image.naturalWidth / image.naturalHeight;
  const targetRatio = width / height;
  const drawWidth = imageRatio > targetRatio ? width : height * imageRatio;
  const drawHeight = imageRatio > targetRatio ? width / imageRatio : height;
  const offsetX = x + (width - drawWidth) / 2;
  const offsetY = y + (height - drawHeight) / 2;

  context.drawImage(image, offsetX, offsetY, drawWidth, drawHeight);
}

async function createStereoPairBlob(leftSource: UploadImageSource, rightSource: UploadImageSource): Promise<Blob> {
  const [leftImage, rightImage] = await Promise.all([
    loadImageSource(leftSource),
    loadImageSource(rightSource),
  ]);

  const halfWidth = Math.min(leftImage.naturalWidth, rightImage.naturalWidth);
  const height = Math.min(leftImage.naturalHeight, rightImage.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = halfWidth * 2;
  canvas.height = height;

  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Could not prepare stereo image');
  }

  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  drawContainedImage(context, leftImage, 0, 0, halfWidth, height);
  drawContainedImage(context, rightImage, halfWidth, 0, halfWidth, height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Could not encode stereo image'));
        }
      },
      'image/jpeg',
      0.92,
    );
  });
}

async function mapPhotoRowsToGalleryPhotos(photoRows: PhotoRecord[], albums: AlbumRecord[]): Promise<GalleryPhoto[]> {
  const albumEventIds = new Map(albums.map((album) => [album.id, album.event_id]));
  const albumSwapDefaults = new Map(albums.map((album) => [album.id, !!album.lr_swapped_default]));
  const albumFolders = new Map(albums.map((album) => [album.id, album.dropbox_folder_url]));

  // Originals and thumbnails are signed in the same batch. A thumbnail that
  // fails to sign costs nothing but the fallback to the original; the photo
  // itself is never dropped over it.
  const paths = photoRows.flatMap((photo) =>
    photo.thumb_path ? [photo.storage_path, photo.thumb_path] : [photo.storage_path],
  );
  const signedUrls = await signStoragePaths(paths);

  return photoRows.flatMap((photo) => {
    const src = signedUrls.get(photo.storage_path);
    if (!src) return [];

    return [{
      id: photo.id,
      src,
      alt: photo.alt,
      albumId: photo.album_id,
      eventId: albumEventIds.get(photo.album_id),
      storagePath: photo.storage_path,
      thumbPath: photo.thumb_path ?? undefined,
      thumbSrc: photo.thumb_path ? signedUrls.get(photo.thumb_path) : undefined,
      alignment: albumAlignment(albumSwapDefaults.get(photo.album_id) ?? false),
      created_at: photo.file_modified_at ?? photo.created_at,
      extension: getFileExtension(photo.storage_path),
      ...linkedVideoOf(photo, albumFolders.get(photo.album_id)),
    }];
  });
}

/**
 * Generates the grid thumbnail for an original that is already in hand.
 * Never throws: a photo without a thumbnail renders from the original, whereas
 * an upload that failed because of its thumbnail would be a lost photo.
 */
async function tryMakeThumbnail(source: Blob): Promise<SbsThumbnail | null> {
  try {
    return await makeSbsThumbnail(source);
  } catch (error) {
    console.warn('Thumbnail generation failed; the grid will use the original.', error);
    return null;
  }
}

/** Why a thumbnail upload was refused, with Storage's own words attached. */
export class ThumbnailUploadError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: string | number,
  ) {
    super(message);
    this.name = 'ThumbnailUploadError';
  }
}

/**
 * Uploads a thumbnail beside its original and returns its path. Throws a
 * ThumbnailUploadError carrying Storage's message on failure; callers that
 * must not lose a photo over its thumbnail catch it (see uploadThumbnailSoft).
 * `upsert: true` because the path derives from the original's UUID path, so a
 * regenerated thumbnail legitimately replaces the old one.
 */
export async function uploadThumbnail(storagePath: string, thumb: SbsThumbnail): Promise<string> {
  const thumbPath = deriveThumbPath(storagePath, thumb.extension);
  const { error } = await supabase.storage.from(PHOTOS_BUCKET).upload(thumbPath, thumb.blob, {
    cacheControl: PHOTO_CACHE_CONTROL_SECONDS,
    contentType: thumb.blob.type,
    upsert: true,
  });
  if (error) {
    const status = (error as { statusCode?: string | number }).statusCode;
    throw new ThumbnailUploadError(
      `Thumbnail could not be uploaded: ${error.message}${status ? ` (HTTP ${status})` : ''} [${thumb.blob.type || 'no type'}, ${thumbPath.split('/').pop()}]`,
      status,
    );
  }
  return thumbPath;
}

/** Upload-time variant: a photo without a thumbnail renders from the original, a lost photo does not. */
async function uploadThumbnailSoft(storagePath: string, thumb: SbsThumbnail | null): Promise<string | null> {
  if (!thumb) return null;
  try {
    return await uploadThumbnail(storagePath, thumb);
  } catch (error) {
    console.warn('Thumbnail upload failed; the grid will use the original.', error);
    return null;
  }
}

export interface PhotoMissingThumbnail {
  id: string;
  storage_path: string;
  /** A video an import left in Dropbox: its poster is made from the video, not from the stand-in file. */
  dropboxVideo?: { folderUrl: string; fileName: string };
}

const PHOTO_PAGE_SIZE = 1000;

/**
 * Photos in the given albums that have no thumbnail yet, paged explicitly.
 * PostgREST silently truncates at `max_rows = 1000`, so a single select would
 * under-count a large album and the backfill would stop early.
 */
export async function fetchPhotosMissingThumbnails(albumIds: string[]): Promise<PhotoMissingThumbnail[]> {
  if (albumIds.length === 0) return [];
  const rows: PhotoMissingThumbnail[] = [];
  for (let from = 0; ; from += PHOTO_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('photos')
      .select('id, storage_path, album_id, dropbox_name')
      .in('album_id', albumIds)
      .is('thumb_path', null)
      .is('deleted_at', null)
      .order('id')
      .range(from, from + PHOTO_PAGE_SIZE - 1);
    if (error) throw error;
    const page = (data ?? []) as Array<PhotoMissingThumbnail & { album_id: string; dropbox_name: string | null }>;
    rows.push(...page);
    if (page.length < PHOTO_PAGE_SIZE) break;
  }
  const raw = rows as Array<PhotoMissingThumbnail & { album_id: string; dropbox_name: string | null }>;
  if (!raw.some((row) => row.dropbox_name)) return raw.map(({ id, storage_path }) => ({ id, storage_path }));
  const { data: albums } = await supabase.from('albums').select('id, dropbox_folder_url').in('id', albumIds);
  const folders = new Map(((albums ?? []) as Pick<AlbumRecord, 'id' | 'dropbox_folder_url'>[]).map((a) => [a.id, a.dropbox_folder_url]));
  return raw.map(({ id, storage_path, album_id, dropbox_name }) => {
    const { dropboxVideo } = linkedVideoOf({ storage_path, dropbox_name }, folders.get(album_id));
    return dropboxVideo ? { id, storage_path, dropboxVideo } : { id, storage_path };
  });
}

/**
 * Backfills one thumbnail: downloads the original through a signed URL,
 * generates the thumb in the browser, uploads it and records the path. Runs
 * as the owner, so RLS proves ownership; no service key leaves the server.
 */
export async function backfillPhotoThumbnail(photo: PhotoMissingThumbnail): Promise<void> {
  let thumb: SbsThumbnail;
  if (photo.dropboxVideo) {
    // A frame about a second in, read through range requests on the stream link.
    thumb = await makeSbsVideoThumbnail(await fetchDropboxStreamUrl(photo.dropboxVideo));
  } else {
    const signed = await signStoragePaths([photo.storage_path]);
    const url = signed.get(photo.storage_path);
    if (!url) throw new Error('Original could not be signed');

    const response = await fetch(url);
    if (!response.ok) throw new Error(`Original could not be downloaded (HTTP ${response.status})`);

    thumb = await makeSbsThumbnail(await response.blob());
  }
  const thumbPath = await uploadThumbnail(photo.storage_path, thumb);

  const { data, error } = await supabase
    .from('photos')
    .update({ thumb_path: thumbPath })
    // Every album showing this file gets the thumbnail.
    .eq('storage_path', photo.storage_path)
    .select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new Error('Photo row could not be updated');
}

/** Signs one original for a client-side pass (thumbnail backfill). */
export async function signedOriginalUrl(storagePath: string): Promise<string> {
  const signed = await signStoragePaths([storagePath]);
  const url = signed.get(storagePath);
  if (!url) throw new Error('Original could not be signed');
  return url;
}

/** Records the thumbnail background preparation made for a photo. */
export async function finishPhotoPreparation({ storagePath, thumbPath }: { storagePath: string; thumbPath: string }): Promise<void> {
  // Every album showing this file gets the thumbnail, not just the row being prepared.
  const { data, error } = await supabase.from('photos').update({ thumb_path: thumbPath }).eq('storage_path', storagePath).select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new Error('Photo row could not be updated');
}

export interface SoftDeletedPhoto {
  id: string;
  alt: string;
  dropbox_name: string | null;
  deleted_at: string;
}

/** Photos a Dropbox sync removed from the album. Their objects are still in Storage. */
export async function fetchSoftDeletedPhotos(albumId: string): Promise<SoftDeletedPhoto[]> {
  const { data, error } = await supabase
    .from('photos')
    .select('id, alt, dropbox_name, deleted_at')
    .eq('album_id', albumId)
    .not('deleted_at', 'is', null)
    .order('deleted_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as SoftDeletedPhoto[];
}

/**
 * Undoes a sync removal. If the file is still absent from Dropbox, the next
 * sync will list it as removed again - which is the honest outcome.
 */
export async function restorePhoto(photoId: string): Promise<void> {
  const { data, error } = await supabase
    .from('photos')
    .update({ deleted_at: null })
    .eq('id', photoId)
    .select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new Error('Photo could not be restored');
}

export async function fetchGalleryData(ownerId?: string): Promise<GalleryData> {
  let query = supabase
    .from('events')
    .select('*');
  if (ownerId) query = query.eq('owner_id', ownerId);
  const { data: events, error: eventsError } = await query
    .order('created_at', { ascending: false });

  if (eventsError) {
    throw eventsError;
  }

  const eventIds = events.map((event) => event.id);
  if (eventIds.length === 0) {
    return { events, albums: [], photos: [] };
  }

  const { data: albums, error: albumsError } = await supabase
    .from('albums')
    .select('*')
    .in('event_id', eventIds)
    .order('created_at', { ascending: false });

  if (albumsError) {
    throw albumsError;
  }

  const albumIds = albums.map((album) => album.id);
  if (albumIds.length === 0) {
    return { events, albums, photos: [] };
  }

  // Soft-deleted rows (a Dropbox sync found the file gone) stay out of every
  // gallery; their storage objects remain for Restore.
  // Paged: PostgREST stops at 1000 rows without saying so, and the newest
  // albums would then look empty and lose their covers.
  const photoRows: PhotoRecord[] = [];
  for (let from = 0; ; from += PHOTO_PAGE_SIZE) {
    const { data: page, error: photosError } = await supabase
      .from('photos')
      .select('*')
      .in('album_id', albumIds)
      .is('deleted_at', null)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PHOTO_PAGE_SIZE - 1);
    if (photosError) throw photosError;
    photoRows.push(...((page ?? []) as PhotoRecord[]));
    if (!page || page.length < PHOTO_PAGE_SIZE) break;
  }

  const photos = await mapPhotoRowsToGalleryPhotos(photoRows, albums);

  return { events, albums, photos };
}

export async function fetchDropboxPhotos(
  folderUrl: string,
  { includeVideos = false }: { includeVideos?: boolean } = {},
): Promise<DropboxFile[]> {
  const { data, error } = await supabase.functions.invoke('list-dropbox-files', {
    region: FUNCTIONS_REGION,
    // Names only: grids use proxy thumbnails and the viewer fetches originals
    // by name, so the direct links (one metadata call per file) are unused.
    // Album grids also ask for videos; cover pickers keep images only.
    body: { folderUrl, namesOnly: true, includeVideos },
  });
  if (error) {
    throw new Error(error.message || 'Failed to fetch Dropbox files');
  }
  // The edge function now returns entries with a direct 'src' URL.
  const files = data as DropboxFile[];
  // Client-side dedupe as safety net for stale/overlapping API data
  const seen = new Set<string>();
  const deduped: DropboxFile[] = [];
  for (const f of files) {
    const key = f.id || f.path_lower || f.name;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(f);
    }
  }
  return deduped;
}

/**
 * Resolves a single representative image for a folder, for use as a thumbnail.
 *
 * Callers wanting a cover previously called `fetchDropboxPhotos` and kept
 * `[0]`, which costs one Dropbox metadata request per file in the folder. With
 * ten uncovered events rendering at once that is a few hundred concurrent
 * Dropbox calls per page load, which exhausts the app's quota and makes even
 * `files/list_folder` return 429. This costs two calls regardless of folder
 * size.
 *
 * Returns null for a folder that contains no images.
 */
/**
 * The file a Live Dropbox folder's default cover comes from: its first image
 * by name. With `includeVideos`, a folder holding only videos gives its first
 * video (show it with dropboxCoverBlob, which knows to use the poster).
 */
export async function fetchDropboxFolderCover(
  folderUrl: string,
  { includeVideos = false }: { includeVideos?: boolean } = {},
): Promise<DropboxFile | null> {
  const { data, error } = await supabase.functions.invoke('list-dropbox-files', {
    region: FUNCTIONS_REGION,
    body: { folderUrl, coverOnly: true, namesOnly: true, includeVideos },
  });
  if (error) {
    throw new Error(error.message || 'Failed to fetch Dropbox cover');
  }
  const cover = (data as DropboxFile | null) ?? null;
  if (cover || !includeVideos) return cover;
  // No image in the folder. A list-dropbox-files deployed before the video
  // fallback answers null here, so find the first video from the full
  // listing instead - one more call, only for folders without any image.
  const videos = (await fetchDropboxPhotos(folderUrl, { includeVideos: true }))
    .filter((file) => isVideoPath(file.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  return videos[0] ?? null;
}

export async function fetchDropboxPhoto(folderUrl: string, fileName: string): Promise<DropboxFile> {
  const { data, error } = await supabase.functions.invoke('list-dropbox-files', {
    region: FUNCTIONS_REGION,
    body: { folderUrl, fileName },
  });
  if (error) {
    throw new Error(error.message || 'Failed to fetch Dropbox file data');
  }
  // The edge function returns a single file object when fileName is provided
  return data as DropboxFile;
}

/**
 * Fetches the binary content (blob) of a single Dropbox file via our proxy edge function.
 * This is used for operations that need pixel data, like image processing, to avoid CORS issues.
 */
/**
 * A Dropbox-rendered thumbnail of one file (whole side-by-side image, ~1024 px
 * wide), served and cached by the proxy function. Grids and covers use this;
 * the viewer still pulls the original through fetchDropboxFileBlob on demand.
 * `modified` (client_modified from a listing) makes the cache key change when
 * the file is replaced in Dropbox.
 */
export async function fetchDropboxThumbnailBlob({
  folderUrl,
  fileName,
  modified,
}: {
  folderUrl: string;
  fileName: string;
  modified?: string;
}): Promise<Blob> {
  const { data, error } = await supabase.functions.invoke('dropbox-file', {
    region: FUNCTIONS_REGION,
    body: { folderUrl, fileName, variant: 'thumbnail', modified },
  });
  if (error) throw error;
  if (!(data instanceof Blob)) throw new Error('Thumbnail proxy returned no image');
  return data;
}

/** The `{ error }` message a function answered with, and its HTTP status. */
async function functionFailure(error: unknown): Promise<{ status: number | null; message: string }> {
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response;
    try {
      const body = await response.clone().json();
      if (typeof body?.error === 'string') return { status: response.status, message: body.error };
    } catch {
      // Not JSON; fall through to the status.
    }
    return { status: response.status, message: `HTTP ${response.status}` };
  }
  return { status: null, message: error instanceof Error ? error.message : String(error) };
}

/**
 * The cached poster of a video in a live Dropbox folder, or null when none
 * has been made yet (the browser then makes one from the video itself).
 */
export async function fetchDropboxPosterBlob({
  folderUrl,
  fileName,
  modified,
}: {
  folderUrl: string;
  fileName: string;
  modified?: string;
}): Promise<Blob | null> {
  const { data, error } = await supabase.functions.invoke('dropbox-file', {
    region: FUNCTIONS_REGION,
    body: { folderUrl, fileName, variant: 'thumbnail', modified, posterVersion: VIDEO_POSTER_VERSION },
  });
  if (error) {
    const failure = await functionFailure(error);
    if (failure.status === 404) return null;
    throw new Error(failure.message);
  }
  return data instanceof Blob ? data : null;
}

/** Stream links already handed out, kept until shortly before they expire. */
const streamLinks = new Map<string, { url: string; expiresAt: number }>();
const STREAM_LINK_MARGIN_MS = 10 * 60 * 1000;

/**
 * A link the browser can play a Dropbox video from directly (range requests
 * and CORS allowed, so seeking, zoom and pan all work). Dropbox mints these
 * only for folders in the Dropbox account connected to the app.
 */
export async function fetchDropboxStreamUrl({ folderUrl, fileName }: { folderUrl: string; fileName: string }): Promise<string> {
  const key = `${folderUrl}\n${fileName}`;
  const known = streamLinks.get(key);
  if (known && known.expiresAt - STREAM_LINK_MARGIN_MS > Date.now()) return known.url;

  const { data, error } = await supabase.functions.invoke('video-links', {
    region: FUNCTIONS_REGION,
    body: { action: 'stream', folderUrl, fileName },
  });
  if (error) throw new Error((await functionFailure(error)).message);
  if (!data?.url) throw new Error('No stream link was returned.');
  streamLinks.set(key, { url: data.url, expiresAt: Number(data.expiresAt) || Date.now() + 60 * 60 * 1000 });
  return data.url;
}

/** Resolved Dropbox file links, until shortly before Dropbox retires them. */
const resolvedLinks = new Map<string, { url: string; expiresAt: number }>();

/**
 * A pasted Dropbox file link -> the address it redirects to on Dropbox's
 * download host, which streams and allows drawing into the eye canvases.
 * The browser cannot read a redirect's target, so video-links does it.
 */
export async function resolveDropboxVideoLink(link: string): Promise<string> {
  const known = resolvedLinks.get(link);
  if (known && known.expiresAt - STREAM_LINK_MARGIN_MS > Date.now()) return known.url;
  const { data, error } = await supabase.functions.invoke('video-links', {
    region: FUNCTIONS_REGION,
    body: { action: 'resolve', url: link },
  });
  if (error) throw new Error((await functionFailure(error)).message);
  if (!data?.url) throw new Error('Dropbox did not return a download for this link.');
  resolvedLinks.set(link, { url: data.url, expiresAt: Number(data.expiresAt) || Date.now() + 60 * 60 * 1000 });
  return data.url;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Stores a video's poster for everyone (the album's photographer only). */
export async function saveDropboxPoster({
  albumId,
  fileName,
  modified,
  poster,
}: {
  albumId: string;
  fileName: string;
  modified?: string;
  poster: Blob;
}): Promise<void> {
  const { error } = await supabase.functions.invoke('video-links', {
    region: FUNCTIONS_REGION,
    body: {
      action: 'savePoster',
      albumId,
      fileName,
      modified,
      posterVersion: VIDEO_POSTER_VERSION,
      poster: await blobToBase64(poster),
    },
  });
  if (error) throw new Error((await functionFailure(error)).message);
}

/** Runs `fn` over `items` at most `limit` at a time; one failure does not stop the rest. */
export async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await fn(items[index], index).catch((error) => console.error('Item failed:', error));
    }
  });
  await Promise.all(workers);
}

export async function fetchDropboxFileBlob({folderUrl,fileName,}: {folderUrl: string;  fileName: string;}): Promise<Blob> {
  const { data, error } = await supabase.functions.invoke('dropbox-file', {
    region: FUNCTIONS_REGION,
    body: { folderUrl, fileName },
  });

  if (error) {
    throw error;
  }

  return data;
}

export async function uploadStereoPairPhoto({
  albumId,
  eventId,
  ownerId,
  leftSource,
  rightSource,
  alt,
}: {
  albumId: string;
  eventId: string;
  ownerId: string;
  leftSource: UploadImageSource;
  rightSource: UploadImageSource;
  alt: string;
}): Promise<void> {
  const stereoBlob = await createStereoPairBlob(leftSource, rightSource);
  const baseName = safeFileName(alt || 'stereo-photo');
  const photoId = crypto.randomUUID();
  const storagePath = photoObjectPath(ownerId, eventId, albumId, photoId);
  const thumb = await tryMakeThumbnail(stereoBlob);

  const uploadResult = await supabase.storage
    .from(PHOTOS_BUCKET)
    .upload(storagePath, stereoBlob, {
      // Immutable by construction: the path carries a per-photo UUID, so these
      // bytes are never replaced in place. An hour was throwing away the cache.
      cacheControl: PHOTO_CACHE_CONTROL_SECONDS,
      contentType: 'image/jpeg',
      upsert: false,
    });

  if (uploadResult.error) {
    throw uploadResult.error;
  }

  const thumbPath = await uploadThumbnailSoft(storagePath, thumb);

  const insertResult = await supabase.from('photos').insert({
    id: photoId,
    album_id: albumId,
    storage_path: storagePath,
    thumb_path: thumbPath,
    alt: baseName,
    file_modified_at: getSourceModifiedIso(leftSource) ?? getSourceModifiedIso(rightSource),
  });

  if (insertResult.error) {
    throw insertResult.error;
  }
}

/** Video links already in an album, so pasting the same one twice adds it once. */
export async function albumVideoLinks(albumId: string): Promise<Set<string>> {
  const { data, error } = await supabase
    .from('photos')
    .select('video_url')
    .eq('album_id', albumId)
    .not('video_url', 'is', null)
    .is('deleted_at', null);
  if (error) throw error;
  return new Set(((data ?? []) as { video_url: string }[]).map((row) => row.video_url));
}

/**
 * Adds a video that plays from a link (a video file on any https host, or a
 * Dropbox file). Nothing of the video is stored: the row's
 * file is its poster, so it sorts, copies, moves and deletes like a photo.
 */
export async function addVideoLink({
  albumId,
  eventId,
  ownerId,
  url,
  title,
  poster,
}: {
  albumId: string;
  eventId: string;
  ownerId: string;
  url: string;
  title: string;
  poster: Blob;
}): Promise<void> {
  const link = parseVideoLink(url);
  if ('error' in link) throw new Error(link.error);
  const photoId = crypto.randomUUID();
  const extension = poster.type === 'image/webp' ? 'webp' : poster.type === 'image/png' ? 'png' : 'jpg';
  const storagePath = photoObjectPath(ownerId, eventId, albumId, photoId, extension);

  const upload = await supabase.storage.from(PHOTOS_BUCKET).upload(storagePath, poster, {
    cacheControl: PHOTO_CACHE_CONTROL_SECONDS,
    contentType: poster.type || 'image/jpeg',
    upsert: false,
  });
  if (upload.error) throw upload.error;

  const insert = await supabase.from('photos').insert({
    id: photoId,
    album_id: albumId,
    storage_path: storagePath,
    thumb_path: null,
    alt: title.trim().slice(0, 200) || 'Video',
    video_url: link.url,
  } as never);
  if (insert.error) {
    // No row, no use for the poster.
    await supabase.storage.from(PHOTOS_BUCKET).remove([storagePath]);
    throw insert.error;
  }
}

export async function uploadSbsPhoto({
  albumId,
  eventId,
  ownerId,
  file,
  alt,
}: {
  albumId: string;
  eventId: string;
  ownerId: string;
  file: File;
  alt: string;
}): Promise<void> {
  const baseName = safeFileName(alt || file.name.replace(/\.[^.]+$/, '') || 'stereo-photo');
  const photoId = crypto.randomUUID();
  const storagePath = photoObjectPath(ownerId, eventId, albumId, photoId);
  const thumb = await tryMakeThumbnail(file);

  const uploadResult = await supabase.storage
    .from(PHOTOS_BUCKET)
    .upload(storagePath, file, {
      cacheControl: PHOTO_CACHE_CONTROL_SECONDS,
      contentType: file.type || 'image/jpeg',
      upsert: false,
    });

  if (uploadResult.error) {
    throw uploadResult.error;
  }

  const thumbPath = await uploadThumbnailSoft(storagePath, thumb);

  const insertResult = await supabase.from('photos').insert({
    id: photoId,
    album_id: albumId,
    storage_path: storagePath,
    thumb_path: thumbPath,
    alt: baseName,
    file_modified_at: getFileModifiedIso(file),
  });

  if (insertResult.error) {
    throw insertResult.error;
  }
}

/** Grid poster for a video; never throws (a video without one shows a placeholder tile). */
async function tryMakeVideoThumbnail(file: File): Promise<SbsThumbnail | null> {
  try {
    return await makeSbsVideoThumbnail(file);
  } catch (error) {
    console.warn('Video poster could not be made; the grid will show a placeholder.', error);
    return null;
  }
}

/**
 * A side-by-side video, stored like a photo: the original as-is (no
 * re-encoding), a poster frame as its thumbnail, one photos row. The video
 * goes up resumably (see resumableUpload); `onProgress` reports it, 0 to 1.
 */
export async function uploadSbsVideo({
  albumId,
  eventId,
  ownerId,
  file,
  alt,
  onProgress,
}: {
  albumId: string;
  eventId: string;
  ownerId: string;
  file: File;
  alt: string;
  onProgress?: (fraction: number) => void;
}): Promise<void> {
  const baseName = safeFileName(alt || file.name.replace(/\.[^.]+$/, '') || 'stereo-video');
  // An unfinished upload of this same file (Retry, or the file picked again
  // after a reload) continues into the object it started, so it keeps that
  // path rather than starting a new one.
  const fingerprint = videoUploadFingerprint(albumId, file);
  const extension = getFileExtension(file.name) || 'mp4';
  const storagePath =
    findSavedUpload(fingerprint)?.objectName ?? photoObjectPath(ownerId, eventId, albumId, crypto.randomUUID(), extension);
  const thumb = await tryMakeVideoThumbnail(file);

  await resumableUpload({
    endpoint: `${SUPABASE_URL}/storage/v1/upload/resumable`,
    bucket: PHOTOS_BUCKET,
    objectName: storagePath,
    file,
    contentType: videoContentType(file),
    cacheControl: PHOTO_CACHE_CONTROL_SECONDS,
    // Fresh each request: a long upload can outlive the access token it began with.
    getHeaders: async () => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error('Sign in again to upload.');
      return { authorization: `Bearer ${token}`, apikey: SUPABASE_KEY };
    },
    fingerprint,
    onProgress,
  });

  const thumbPath = await uploadThumbnailSoft(storagePath, thumb);

  const insertResult = await supabase.from('photos').insert({
    album_id: albumId,
    storage_path: storagePath,
    thumb_path: thumbPath,
    alt: baseName,
    file_modified_at: getFileModifiedIso(file),
  });

  if (insertResult.error) {
    // Do not leave hundreds of megabytes behind with no row pointing at them.
    await supabase.storage.from(PHOTOS_BUCKET).remove(thumbPath ? [storagePath, thumbPath] : [storagePath]);
    throw insertResult.error;
  }
}

export async function createEvent({
  ownerId,
  title,
  description,
  slug,
}: {
  ownerId: string;
  title: string;
  description?: string;
  slug?: string;
}): Promise<EventRecord> {
  const baseSlug = slug ? makeSlug(slug) : undefined;
  let attemptSlug: string | undefined = baseSlug;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await supabase
      .from('events')
      .insert({
        owner_id: ownerId,
        title,
        description: description || null,
        slug: attemptSlug,
        // Private by default: reachable by link / QR code, not listed.
        is_listed: false,
      })
      .select('*')
      .single();
    if (!error) return data;
    const isUniqueViolation = (error as any).code === '23505';
    if (!isUniqueViolation || attempt === 2) throw error;
    attemptSlug = withSlugCollisionSuffix(baseSlug ?? makeSlug(title) ?? 'event');
  }
  throw new Error('Could not create event');
}

export async function createAlbum({
  eventId,
  title,
  description,
  slug,
  source_type,
  dropbox_folder_url,
}: {
  eventId: string;
  title: string;
  description?: string;
  slug?: string;
  source_type?: 'upload' | 'dropbox';
  dropbox_folder_url?: string | null;
}): Promise<AlbumRecord> {
  const baseSlug = slug ? makeSlug(slug) : null;
  let attemptSlug: string | null | undefined = baseSlug;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await supabase
      .from('albums')
      .insert({
        event_id: eventId,
        title,
        description: description || null,
        slug: attemptSlug,
        source_type: source_type ?? 'upload',
        dropbox_folder_url: dropbox_folder_url ?? null,
        // Public by default: a Private album is missing from its event's
        // album list, so sharing the event would not show it.
        is_listed: true,
      })
      .select('*')
      .single();
    if (!error) return data;
    const isUniqueViolation = (error as any).code === '23505';
    if (!isUniqueViolation || attempt === 2) throw error;
    attemptSlug = withSlugCollisionSuffix(baseSlug ?? makeSlug(title) ?? 'album');
  }
  throw new Error('Could not create album');
}

export async function updateEvent({
  eventId,
  title,
  description,
  slug,
  coverPhotoId,
  dropboxCoverAlbumId,
  dropboxCoverImageName,
  isPublic,
  isListed,
  password,
}: {
  eventId: string;
  title: string;
  description?: string;
  slug?: string;
  coverPhotoId?: string | null;
  dropboxCoverAlbumId?: string | null;
  dropboxCoverImageName?: string | null;
  isPublic?: boolean;
  isListed?: boolean;
  password?: string | null;
}): Promise<void> {
  const coverUpdate: {
    cover_photo_id?: string | null;
    dropbox_cover_album_id?: string | null;
    dropbox_cover_image_name?: string | null;
  } = {};
  if (dropboxCoverImageName) {
    coverUpdate.dropbox_cover_album_id = dropboxCoverAlbumId;
    coverUpdate.dropbox_cover_image_name = dropboxCoverImageName;
    coverUpdate.cover_photo_id = null;
  } else if (coverPhotoId !== undefined) {
    coverUpdate.cover_photo_id = coverPhotoId;
    coverUpdate.dropbox_cover_album_id = null;
    coverUpdate.dropbox_cover_image_name = null;
  }

  const privacyUpdate: { is_public?: boolean; is_listed?: boolean; password?: string | null } = {};
  if (isPublic !== undefined) {
    privacyUpdate.is_public = isPublic;
  }
  if (isListed !== undefined) {
    privacyUpdate.is_listed = isListed;
  }
  if (password) {
    privacyUpdate.password = await hashPassword(password);
  } else if (password === null) {
    privacyUpdate.password = null;
  }

  // `.select('id')` is what makes an RLS rejection visible. Postgres does not
  // raise when a policy denies an UPDATE - it matches zero rows and reports
  // success - so without this a save that never happened still toasts "saved".
  const { data, error } = await supabase
    .from('events')
    .update({
      title,
      description: description || null,
      ...(slug !== undefined ? { slug: makeSlug(slug) } : {}),
      ...coverUpdate,
      ...privacyUpdate,
    })
    .eq('id', eventId)
    .select('id');

  if (error) {
    throw error;
  }

  if (!data || data.length === 0) {
    throw new Error(
      'Event could not be saved. You may not have permission to update this event.',
    );
  }
}

export async function updateAlbum({
  albumId,
  title,
  description,
  slug,
  coverPhotoId,
  dropboxCoverImageName,
  dropbox_folder_url,
  sourceType,
  lrSwappedDefault,
  isPublic,
  isListed,
  password,
}: {
  albumId: string;
  title: string;
  description?: string;
  slug?: string;
  coverPhotoId?: string | null;
  dropboxCoverImageName?: string | null;
  dropbox_folder_url?: string | null;
  /** Only while the album is empty: an album with photos keeps its source. */
  sourceType?: 'upload' | 'dropbox';
  /** The camera behind this album writes right-eye-first. */
  lrSwappedDefault?: boolean;
  isPublic?: boolean;
  isListed?: boolean;
  password?: string | null;
}): Promise<void> {
  const coverUpdate: { cover_photo_id?: string | null; dropbox_cover_image_name?: string | null } = {};
  if (dropboxCoverImageName) {
    coverUpdate.dropbox_cover_image_name = dropboxCoverImageName;
    coverUpdate.cover_photo_id = null;
  } else if (coverPhotoId !== undefined) {
    coverUpdate.cover_photo_id = coverPhotoId;
    coverUpdate.dropbox_cover_image_name = null;
  }

  const privacyUpdate: { is_public?: boolean; is_listed?: boolean; password?: string | null } = {};
  if (isPublic !== undefined) {
    privacyUpdate.is_public = isPublic;
  }
  if (isListed !== undefined) {
    privacyUpdate.is_listed = isListed;
  }
  if (password) {
    privacyUpdate.password = await hashPassword(password);
  } else if (password === null) {
    privacyUpdate.password = null;
  }

  // `.select('id')` is what makes an RLS rejection visible. Postgres does not
  // raise when a policy denies an UPDATE - it matches zero rows and reports
  // success - so without this a save that never happened still toasts "saved".
  const { data, error } = await supabase
    .from('albums')
    .update({
      title: title,
      description: description || null,
      ...(slug !== undefined ? { slug: makeSlug(slug) } : {}),
      ...(dropbox_folder_url !== undefined ? { dropbox_folder_url: dropbox_folder_url } : {}),
      ...(sourceType !== undefined ? { source_type: sourceType } : {}),
      ...(lrSwappedDefault !== undefined ? { lr_swapped_default: lrSwappedDefault } : {}),
      ...coverUpdate,
      ...privacyUpdate,
    })
    .eq('id', albumId)
    .select('id');

  if (error) {
    throw error;
  }

  if (!data || data.length === 0) {
    throw new Error(
      'Album could not be saved. You may not have permission to update this album.',
    );
  }
}


export async function updateProfilePresentation({
  profileId,
  displayName,
  slug,
  coverPhotoId,
  dropboxCoverAlbumId,
  dropboxCoverImageName,
  isPublic,
  isListed,
  password,
}: {
  profileId: string;
  displayName?: string | null;
  slug?: string;
  coverPhotoId?: string | null;
  dropboxCoverAlbumId?: string | null;
  dropboxCoverImageName?: string | null;
  isPublic?: boolean;
  isListed?: boolean;
  password?: string | null;
}): Promise<void> {
  const coverUpdate: {
    cover_photo_id?: string | null;
    dropbox_cover_album_id?: string | null;
    dropbox_cover_image_name?: string | null;
  } = {};
  if (dropboxCoverImageName) {
    coverUpdate.dropbox_cover_album_id = dropboxCoverAlbumId;
    coverUpdate.dropbox_cover_image_name = dropboxCoverImageName;
    coverUpdate.cover_photo_id = null;
  } else if (coverPhotoId) {
    // A specific uploaded photo is chosen
    coverUpdate.cover_photo_id = coverPhotoId;
    coverUpdate.dropbox_cover_album_id = null;
    coverUpdate.dropbox_cover_image_name = null;
  } else if (coverPhotoId === null) {
    // "Automatic" is chosen, clear all cover fields
    coverUpdate.cover_photo_id = null;
    coverUpdate.dropbox_cover_album_id = null;
    coverUpdate.dropbox_cover_image_name = null;
  }

  const privacyUpdate: { is_public?: boolean; is_listed?: boolean; password?: string | null } = {};
  if (isPublic !== undefined) {
    privacyUpdate.is_public = isPublic;
  }
  if (isListed !== undefined) {
    privacyUpdate.is_listed = isListed;
  }
  if (password) {
    privacyUpdate.password = await hashPassword(password);
  } else if (password === null) {
    privacyUpdate.password = null;
  }

  // `.select()` is what makes an RLS rejection visible. Postgres does not raise
  // when a policy denies an UPDATE - the statement simply matches zero rows and
  // returns success. Without checking the returned rows, a profile save that RLS
  // silently discarded reported success to the user, which is exactly how the
  // missing self-update policy went unnoticed for months.
  const { data, error } = await supabase
    .from('profiles')
    .update({
      ...(displayName !== undefined ? { display_name: displayName || null } : {}),
      ...(slug !== undefined ? { slug: makeSlug(slug) } : {}),
      ...coverUpdate,
      ...privacyUpdate,
    })
    .eq('id', profileId)
    .select('id');

  if (error) {
    throw error;
  }

  if (!data || data.length === 0) {
    throw new Error(
      'Profile could not be saved. You may not have permission to update this profile.',
    );
  }
}

export async function hashPassword(password: string): Promise<string> {
  const { data, error } = await supabase.functions.invoke('password-service', {
    region: FUNCTIONS_REGION,
    body: { type: 'hash', password: password },
  });

  if (error) {
    // supabase-js collapses every non-2xx into "Edge Function returned a
    // non-2xx status code" and parks the real Response on `error.context`.
    // The function always answers with `{ error: string }`, and that message
    // ("Authentication required.", "Worker is not defined", ...) is what tells
    // the owner - and us - what actually went wrong.
    let detail = error.message;
    if (error instanceof FunctionsHttpError) {
      const response = error.context as Response;
      try {
        const body = await response.json();
        detail = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`;
      } catch {
        detail = `HTTP ${response.status}`;
      }
      if (response.status === 401) {
        detail = 'Your session has expired. Please sign in again.';
      }
    }
    throw new Error(`Could not set PIN: ${detail}`);
  }
  if (!data || !data.hash) {
    throw new Error('Password service did not return a hash.');
  }
  return data.hash;
}

/**
 * The Photographers page.
 *
 * Reads public.photographer_directory() rather than the profiles table: listed
 * private profiles must appear (with a lock), and a direct table read would
 * either miss them (RLS hides private rows) or hand out their bcrypt hashes.
 * The function returns `has_pin` instead, and no cover fields for private rows.
 */
export async function fetchPublicPhotographers(): Promise<PhotographerDirectoryItem[]> {
  const { data: rows, error: directoryError } = await supabase.rpc('photographer_directory');
  if (directoryError) throw directoryError;

  const profiles = (rows ?? []) as PhotographerDirectoryRow[];

  // Only what the covers need - never every photo of every album.
  const photoIds = profiles.map((p) => p.cover_photo_id).filter((id): id is string => !!id);
  const albumIds = profiles.map((p) => p.dropbox_cover_album_id).filter((id): id is string => !!id);

  const { data: photos, error: photosError } = await supabase
    .from('photos')
    .select('*')
    .in('id', photoIds)
    .is('deleted_at', null);
  if (photosError) throw photosError;

  const { data: albums, error: albumsError } = await supabase.from('albums').select('*').in('id', albumIds);
  if (albumsError) throw albumsError;

  const photoMap = new Map((await mapPhotoRowsToGalleryPhotos(photos, albums)).map((p) => [p.id, p]));

  return profiles.map((profile) => {
    let coverPhoto: GalleryPhoto | null = null;
    let dropboxCoverFolderUrl: string | null = null;
    let dropboxCoverImageName: string | null = null;

    if (profile.dropbox_cover_album_id && profile.dropbox_cover_image_name) {
      const album = albums.find((a) => a.id === profile.dropbox_cover_album_id);
      if (album?.dropbox_folder_url) {
        dropboxCoverFolderUrl = album.dropbox_folder_url;
        dropboxCoverImageName = profile.dropbox_cover_image_name;
        coverPhoto = {
          id: `dropbox-cover-${profile.id}`,
          src: '',
          alt: dropboxCoverImageName,
        };
      }
    } else if (profile.cover_photo_id) {
      coverPhoto = photoMap.get(profile.cover_photo_id) ?? null;
    }

    return {
      ...profile,
      locked: !profile.is_public,
      coverPhoto,
      dropboxCoverFolderUrl,
      dropboxCoverImageName,
    };
  });
}
/** Storage `remove` takes a list; keep each call well under any practical limit. */
const STORAGE_REMOVE_BATCH_SIZE = 100;

async function removeStorageObjects(paths: string[]) {
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return;

  for (let offset = 0; offset < unique.length; offset += STORAGE_REMOVE_BATCH_SIZE) {
    const { error } = await supabase.storage
      .from(PHOTOS_BUCKET)
      .remove(unique.slice(offset, offset + STORAGE_REMOVE_BATCH_SIZE));
    if (error) throw error;
  }

  forgetSignedPaths(unique);
}

/**
 * The files (original + thumbnail) of every photo row in the given albums,
 * paged past PostgREST's `max_rows` cap so a large album is not silently
 * half-deleted.
 */
async function collectPhotoFiles(albumIds: string[]): Promise<PhotoFiles[]> {
  if (albumIds.length === 0) return [];
  const files: PhotoFiles[] = [];
  for (let from = 0; ; from += PHOTO_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('photos')
      .select('storage_path, thumb_path')
      .in('album_id', albumIds)
      .order('id')
      .range(from, from + PHOTO_PAGE_SIZE - 1);
    if (error) throw error;
    const page = (data ?? []) as PhotoFiles[];
    files.push(...page);
    if (page.length < PHOTO_PAGE_SIZE) break;
  }
  return files;
}

/** `in` filters go in the URL; keep each list short. */
const PATH_FILTER_BATCH_SIZE = 100;

/**
 * How many photo rows use each file, in any album and including rows a Dropbox
 * sync soft-deleted (so Restore still finds the file). All rows sharing a file
 * belong to one photographer (enforced in the database), so the owner sees
 * every one of them.
 */
async function fileUseCounts(storagePaths: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const unique = [...new Set(storagePaths)];
  for (let offset = 0; offset < unique.length; offset += PATH_FILTER_BATCH_SIZE) {
    const batch = unique.slice(offset, offset + PATH_FILTER_BATCH_SIZE);
    for (let from = 0; ; from += PHOTO_PAGE_SIZE) {
      const { data, error } = await supabase
        .from('photos')
        .select('storage_path')
        .in('storage_path', batch)
        .order('id')
        .range(from, from + PHOTO_PAGE_SIZE - 1);
      if (error) throw error;
      const page = (data ?? []) as Pick<PhotoRecord, 'storage_path'>[];
      for (const row of page) counts.set(row.storage_path, (counts.get(row.storage_path) ?? 0) + 1);
      if (page.length < PHOTO_PAGE_SIZE) break;
    }
  }
  return counts;
}

/**
 * Takes a photo out of its album. The file itself is deleted only when no
 * other album shows it: returns 'deleted' then, 'removed' when it stays.
 * The row goes first, so a failed file removal leaves an unused file (costs
 * storage) rather than a photo whose file is gone.
 */
export async function deletePhoto(
  photoId: string,
  storagePath: string,
  thumbPath?: string | null,
): Promise<'deleted' | 'removed'> {
  const { data, error } = await supabase.from('photos').delete().eq('id', photoId).select('id');
  if (error) throw error;
  if (!data || data.length === 0) {
    throw new Error('Photo could not be deleted. You may not have permission to edit this album.');
  }

  const orphaned = unusedObjects(
    [{ storage_path: storagePath, thumb_path: thumbPath ?? null }],
    await fileUseCounts([storagePath]),
  );
  await removeStorageObjects(orphaned);
  return orphaned.length > 0 ? 'deleted' : 'removed';
}

/** Deletes rows' files that no remaining row uses (after an album or event delete). */
async function removeUnusedFiles(files: PhotoFiles[]): Promise<void> {
  const remaining = await fileUseCounts(files.map((file) => file.storage_path));
  await removeStorageObjects(unusedObjects(files, remaining));
}

export async function deleteAlbumWithPhotos(albumId: string): Promise<void> {
  const files = await collectPhotoFiles([albumId]);

  const { error } = await supabase.from('albums').delete().eq('id', albumId);
  if (error) throw error;

  // Photos also shown in other albums keep their files.
  await removeUnusedFiles(files);
}

export async function deleteEventWithPhotos(eventId: string): Promise<void> {
  const { data: albums, error: albumsError } = await supabase
    .from('albums')
    .select('id')
    .eq('event_id', eventId);

  if (albumsError) {
    throw albumsError;
  }

  const files = await collectPhotoFiles(albums.map((album) => album.id));

  const { error } = await supabase.from('events').delete().eq('id', eventId);
  if (error) throw error;

  await removeUnusedFiles(files);
}

type PlacementSource = Pick<PhotoRecord, 'id' | 'storage_path' | 'thumb_path' | 'alt' | 'file_modified_at' | 'created_at'>;

async function fetchPlacementSources(photoIds: string[]): Promise<PlacementSource[]> {
  const { data, error } = await supabase
    .from('photos')
    .select('id, storage_path, thumb_path, alt, file_modified_at, created_at')
    .in('id', photoIds);
  if (error) throw error;
  return (data ?? []) as PlacementSource[];
}

/**
 * The video link each row must carry into another album. A pasted link goes
 * as it is. A video an import left in Dropbox is found through its album's
 * folder, which the new album does not have, so it takes that folder along
 * (`folder#video=name`). Rows that are not such videos are absent.
 */
async function portableVideoUrls(photoIds: string[]): Promise<Map<string, string>> {
  const { data, error } = await supabase
    .from('photos')
    .select('id, album_id, storage_path, dropbox_name, video_url')
    .in('id', photoIds);
  // Before the video_url migration is applied: no links exist yet, so the
  // only videos to carry are imported Dropbox ones - and those need the
  // column to be written. Copy and Move must keep working for photos.
  if (error?.code === '42703') return new Map();
  if (error) throw error;
  const rows = (data ?? []) as Pick<PhotoRecord, 'id' | 'album_id' | 'storage_path' | 'dropbox_name' | 'video_url'>[];
  const result = new Map<string, string>();
  const needFolders = rows.filter((row) => !row.video_url && row.dropbox_name);
  const folders = new Map<string, string | null>();
  if (needFolders.length > 0) {
    const { data: albums } = await supabase
      .from('albums')
      .select('id, dropbox_folder_url')
      .in('id', [...new Set(needFolders.map((row) => row.album_id))]);
    for (const album of (albums ?? []) as Pick<AlbumRecord, 'id' | 'dropbox_folder_url'>[]) {
      folders.set(album.id, album.dropbox_folder_url);
    }
  }
  for (const row of rows) {
    if (row.video_url) {
      result.set(row.id, row.video_url);
      continue;
    }
    const { dropboxVideo } = linkedVideoOf(row, folders.get(row.album_id));
    if (dropboxVideo) result.set(row.id, folderVideoLink(dropboxVideo.folderUrl, dropboxVideo.fileName));
  }
  return result;
}

/** Files the destination album already shows; the same file appears once per album. */
async function filesAlreadyIn(albumId: string, storagePaths: string[]): Promise<Set<string>> {
  const present = new Set<string>();
  const unique = [...new Set(storagePaths)];
  for (let offset = 0; offset < unique.length; offset += PATH_FILTER_BATCH_SIZE) {
    const { data, error } = await supabase
      .from('photos')
      .select('storage_path')
      .eq('album_id', albumId)
      .in('storage_path', unique.slice(offset, offset + PATH_FILTER_BATCH_SIZE));
    if (error) throw error;
    for (const row of (data ?? []) as Pick<PhotoRecord, 'storage_path'>[]) present.add(row.storage_path);
  }
  return present;
}

/**
 * Shows photos in another album as well, without copying any file: each gets
 * a new row in the destination pointing at the same original and thumbnail.
 * Photos the destination already shows are skipped.
 */
export async function copyPhotos({
  photoIds,
  destinationAlbumId,
}: {
  photoIds: string[];
  destinationAlbumId: string;
}): Promise<{ copied: number; alreadyThere: number }> {
  if (photoIds.length === 0) return { copied: 0, alreadyThere: 0 };

  const sources = await fetchPlacementSources(photoIds);
  const videoUrls = await portableVideoUrls(photoIds);
  const present = await filesAlreadyIn(destinationAlbumId, sources.map((photo) => photo.storage_path));
  const seen = new Set<string>();
  const rows = sources
    .filter((photo) => {
      if (present.has(photo.storage_path) || seen.has(photo.storage_path)) return false;
      seen.add(photo.storage_path);
      return true;
    })
    .map((photo) => ({
      album_id: destinationAlbumId,
      storage_path: photo.storage_path,
      thumb_path: photo.thumb_path,
      alt: photo.alt,
      file_modified_at: photo.file_modified_at,
      // Same date as the original, so date sorting places it the same way.
      created_at: photo.created_at,
      // A video kept elsewhere plays from the same place in its new album.
      ...(videoUrls.has(photo.id) ? { video_url: videoUrls.get(photo.id) } : {}),
    }));

  if (rows.length > 0) {
    const { error } = await supabase.from('photos').insert(rows);
    if (error) throw error;
  }
  return { copied: rows.length, alreadyThere: sources.length - rows.length };
}

/**
 * Whether an album may be copied or moved to another event. An album still
 * importing from Dropbox is left alone until the import settles; any other
 * kind moves whole (its Dropbox link and sync go with it) or copies:
 * upload and Sync albums share their photo files, a Live album its link.
 */
export function albumPlacementAllowed(album: Pick<AlbumRecord, 'source_type' | 'import_state'>): boolean {
  return !(album.source_type === 'dropbox' && album.import_state === 'importing');
}

/** Saves an album row under a slug free in the destination event. */
async function withFreeSlug<T>(slug: string, save: (slug: string) => PromiseLike<{ data: T; error: unknown }>): Promise<T> {
  let attemptSlug = slug;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await save(attemptSlug);
    if (!error) return data;
    if ((error as { code?: string }).code !== '23505' || attempt === 2) throw error;
    attemptSlug = withSlugCollisionSuffix(slug);
  }
  throw new Error('Could not find a free album address');
}

/**
 * Copies a whole album into an event. The copy keeps the title, text,
 * privacy and PIN. Photos are shared with the original (copyPhotos), so no
 * storage is used; a Sync album's copy is an upload album holding the same
 * photos, since two syncs of one folder would fight. A Live album's copy
 * shows the same Dropbox folder.
 */
export async function copyAlbum({
  albumId,
  destinationEventId,
}: {
  albumId: string;
  destinationEventId: string;
}): Promise<AlbumRecord> {
  const { data: source, error: sourceError } = await supabase.from('albums').select('*').eq('id', albumId).single();
  if (sourceError) throw sourceError;
  const album = source as AlbumRecord;
  if (!albumPlacementAllowed(album)) throw new Error('This album is still importing from Dropbox. Try again when it is done.');
  const live = isLiveDropboxAlbum(album);

  const copy = await withFreeSlug<AlbumRecord>(album.slug, (slug) =>
    supabase
      .from('albums')
      .insert({
        event_id: destinationEventId,
        title: album.title,
        description: album.description,
        slug,
        source_type: live ? 'dropbox' : 'upload',
        dropbox_folder_url: live ? album.dropbox_folder_url : null,
        dropbox_cover_image_name: live ? album.dropbox_cover_image_name : null,
        lr_swapped_default: album.lr_swapped_default,
        is_public: album.is_public,
        is_listed: album.is_listed,
        password: album.password,
      } as never)
      .select('*')
      .single() as unknown as PromiseLike<{ data: AlbumRecord; error: unknown }>,
  );
  if (live) return copy;

  const { data: rows, error: rowsError } = await supabase
    .from('photos')
    .select('id, storage_path')
    .eq('album_id', albumId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (rowsError) throw rowsError;
  const photos = (rows ?? []) as Pick<PhotoRecord, 'id' | 'storage_path'>[];
  await copyPhotos({ photoIds: photos.map((photo) => photo.id), destinationAlbumId: copy.id });

  // The chosen cover: the copy's own row for the same file.
  const coverPath = photos.find((photo) => photo.id === album.cover_photo_id)?.storage_path;
  if (coverPath) {
    const { data: coverRow } = await supabase
      .from('photos')
      .select('id')
      .eq('album_id', copy.id)
      .eq('storage_path', coverPath)
      .maybeSingle();
    const coverId = (coverRow as { id: string } | null)?.id;
    if (coverId) {
      const { error } = await supabase.from('albums').update({ cover_photo_id: coverId } as never).eq('id', copy.id);
      if (!error) copy.cover_photo_id = coverId;
    }
  }
  return copy;
}

/**
 * Moves a whole album, with its photos, Dropbox link and sync, to another
 * event. Files stay where they are. The event it leaves stops using it as
 * its cover; that event goes back to its default cover.
 */
export async function moveAlbum({
  albumId,
  destinationEventId,
}: {
  albumId: string;
  destinationEventId: string;
}): Promise<AlbumRecord> {
  const { data: source, error: sourceError } = await supabase.from('albums').select('*').eq('id', albumId).single();
  if (sourceError) throw sourceError;
  const album = source as AlbumRecord;
  if (album.event_id === destinationEventId) return album;
  if (!albumPlacementAllowed(album)) throw new Error('This album is still importing from Dropbox. Try again when it is done.');

  const { data: rows, error: rowsError } = await supabase.from('photos').select('id').eq('album_id', albumId);
  if (rowsError) throw rowsError;
  const photoIds = ((rows ?? []) as { id: string }[]).map((photo) => photo.id);

  const moved = await withFreeSlug<AlbumRecord>(album.slug, (slug) =>
    supabase
      .from('albums')
      .update({ event_id: destinationEventId, slug } as never)
      .eq('id', albumId)
      .select('*')
      .single() as unknown as PromiseLike<{ data: AlbumRecord; error: unknown }>,
  );

  const { error: dropboxCoverError } = await supabase
    .from('events')
    .update({ dropbox_cover_album_id: null, dropbox_cover_image_name: null } as never)
    .eq('id', album.event_id)
    .eq('dropbox_cover_album_id', albumId);
  if (dropboxCoverError) throw new Error(`Could not release the event cover: ${dropboxCoverError.message}`);
  if (photoIds.length > 0) {
    const { error: coverError } = await supabase
      .from('events')
      .update({ cover_photo_id: null } as never)
      .eq('id', album.event_id)
      .in('cover_photo_id', photoIds);
    if (coverError) throw new Error(`Could not release the event cover: ${coverError.message}`);
  }
  return moved;
}

export async function movePhotos({
  photoIds,
  destinationAlbumId,
}: {
  photoIds: string[];
  destinationAlbumId: string;
}): Promise<void> {
  if (photoIds.length === 0) return;

  // 1. Get destination album details to find destination event and owner
  const { data: destAlbum, error: destAlbumError } = await supabase
    .from('albums')
    // Two foreign keys link albums and events; name the one we mean.
    .select('id, event_id, events!albums_event_id_fkey(owner_id)')
    .eq('id', destinationAlbumId)
    .single();

  if (destAlbumError) throw destAlbumError;
  if (!destAlbum) throw new Error('Destination album not found.');

  const destinationEventId = destAlbum.event_id;
  const ownerId = (destAlbum.events as any)?.owner_id; // type assertion needed due to Supabase join typing

  if (!ownerId) throw new Error('Could not determine owner of photos.');

  // 2. Get source photo details
  const { data: photoRows, error: photosError } = await supabase
    .from('photos')
    .select('id, storage_path, thumb_path')
    .in('id', photoIds);

  if (photosError) throw photosError;
  const photos = (photoRows ?? []) as Pick<PhotoRecord, 'id' | 'storage_path' | 'thumb_path'>[];
  if (photos.length === 0) return;

  // A cover chosen for the album (or event) the photos leave would point
  // outside it after the move: those albums and events go back to their
  // default cover, the first photo they still hold. A one-photo album whose
  // only photo is its cover can then be emptied like any other.
  const movingIds = photos.map((photo) => photo.id);
  const { error: albumCoverError } = await supabase
    .from('albums')
    .update({ cover_photo_id: null } as never)
    .in('cover_photo_id', movingIds)
    .neq('id', destinationAlbumId);
  if (albumCoverError) throw new Error(`Could not release the album cover: ${albumCoverError.message}`);
  const { error: eventCoverError } = await supabase
    .from('events')
    .update({ cover_photo_id: null } as never)
    .in('cover_photo_id', movingIds)
    .neq('id', destinationEventId);
  if (eventCoverError) throw new Error(`Could not release the event cover: ${eventCoverError.message}`);

  const paths = photos.map((photo) => photo.storage_path);
  const useCounts = await fileUseCounts(paths);
  // A video kept elsewhere keeps playing from there in its new album.
  const videoUrls = await portableVideoUrls(photos.map((photo) => photo.id));
  const videoPatch = (id: string) => (videoUrls.has(id) ? { video_url: videoUrls.get(id) } : {});
  const present = await filesAlreadyIn(destinationAlbumId, paths);

  // 3. Move each photo - the original and, when present, its thumbnail
  for (const photo of photos) {
    if (!photo.storage_path) continue;

    // The destination already shows this file: moving just takes it out of
    // the source album. The destination's row keeps the file.
    if (present.has(photo.storage_path)) {
      const { error } = await supabase.from('photos').delete().eq('id', photo.id);
      if (error) throw new Error(`Failed to move photo ${photo.id}: ${error.message}`);
      continue;
    }

    // Shown in other albums too: those rows point at this file, so it stays
    // where it is and only this row changes album.
    if ((useCounts.get(photo.storage_path) ?? 0) > 1) {
      const { error } = await supabase
        .from('photos')
        .update({ album_id: destinationAlbumId, ...videoPatch(photo.id) } as never)
        .eq('id', photo.id);
      if (error) throw new Error(`Failed to update database for photo ${photo.id}: ${error.message}`);
      continue;
    }

    // Keep the original's extension rather than forcing `.jpg`: legacy admin
    // uploads may be PNG/WebP, and the stored bytes do not change on a move.
    const extension = getFileExtension(photo.storage_path) || 'jpg';
    const newStoragePath = photoObjectPath(ownerId, destinationEventId, destinationAlbumId, photo.id, extension);
    const newThumbPath = photo.thumb_path
      ? deriveThumbPath(newStoragePath, (getFileExtension(photo.thumb_path) || 'webp') as ThumbExtension)
      : null;

    // 3a. Move files in storage
    const { error: moveError } = await supabase.storage.from(PHOTOS_BUCKET).move(photo.storage_path, newStoragePath);
    if (moveError) {
      throw new Error(`Failed to move file ${photo.id}: ${moveError.message}`);
    }

    if (photo.thumb_path && newThumbPath) {
      const { error: thumbMoveError } = await supabase.storage.from(PHOTOS_BUCKET).move(photo.thumb_path, newThumbPath);
      if (thumbMoveError) {
        await supabase.storage.from(PHOTOS_BUCKET).move(newStoragePath, photo.storage_path);
        throw new Error(`Failed to move thumbnail for ${photo.id}: ${thumbMoveError.message}`);
      }
    }

    // 3b. Update database record; on failure put both objects back
    const { error: updateError } = await supabase
      .from('photos')
      .update({ album_id: destinationAlbumId, storage_path: newStoragePath, thumb_path: newThumbPath, ...videoPatch(photo.id) } as never)
      .eq('id', photo.id);

    if (updateError) {
      await supabase.storage.from(PHOTOS_BUCKET).move(newStoragePath, photo.storage_path);
      if (photo.thumb_path && newThumbPath) {
        await supabase.storage.from(PHOTOS_BUCKET).move(newThumbPath, photo.thumb_path);
      }
      throw new Error(`Failed to update database for photo ${photo.id}: ${updateError.message}`);
    }

    forgetSignedPaths([photo.storage_path, ...(photo.thumb_path ? [photo.thumb_path] : [])]);
  }
}
