/**
 * Side-by-side videos in Dropbox folders: the pure parts, shared by the edge
 * functions and tested with vitest (no Deno imports here).
 *
 * Videos are never pulled through our functions. The browser streams them
 * straight from Dropbox with a temporary link (range requests, CORS allowed),
 * and the grid shows a poster made in the browser from an early frame that
 * is not a fade from black, cached beside the Dropbox photo thumbnails.
 */

export const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v"];

export function isVideoName(name: string): boolean {
  const lower = name.toLowerCase();
  return VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** A poster is a small image; anything bigger is not one. */
export const MAX_POSTER_BYTES = 400 * 1024;

/** The poster's type from its first bytes (JPEG or WebP), or null for anything else. */
export function posterImageType(bytes: Uint8Array): "image/jpeg" | "image/webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Thumbnail cache entries are content-addressed: folder, file, modified time, size. */
export const THUMB_CACHE_PREFIX = "_cache/dropbox-thumbs";
/** bestfit: a 2:1 side-by-side lands at 1024x512, the same width as our own thumbnails. */
export const THUMB_SIZE = "w1024h768";

/**
 * The version of the browser code that makes video posters. The app sends it
 * with every poster read and save, and it is part of the cache key, so a
 * change in how posters are made (a new version here) makes them again - and
 * an older page still open somewhere keeps to its own, older entries instead
 * of filling the new ones with old-style posters. v3: skips a fade from black
 * (v1 took the frame 1 s in, near black on videos that fade in).
 */
export const VIDEO_POSTER_VERSION = "poster-v3";

/** A poster version as sent by the app; anything else is ignored. */
export function posterVersionOf(value: unknown): string | undefined {
  return typeof value === "string" && /^poster-v\d{1,3}$/.test(value) ? value : undefined;
}

export async function thumbCacheKey(
  folderUrl: string,
  fileName: string,
  modified: string | undefined,
  posterVersion?: string,
): Promise<string> {
  // Photo thumbnails keep their keys; a video poster carries the version of
  // the code that made it (none from pages older than versioning).
  const parts = [folderUrl, fileName, modified ?? "", THUMB_SIZE];
  if (posterVersion && isVideoName(fileName)) parts.push(posterVersion);
  const data = new TextEncoder().encode(parts.join("\n"));
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${THUMB_CACHE_PREFIX}/${hex}.webp`;
}

/**
 * Dropbox temporary links last four hours. Reuse one for three, so a viewer
 * opening the same video again (or a second visitor on the same isolate)
 * costs no Dropbox calls, and a link handed out always has an hour left.
 */
export const STREAM_LINK_REUSE_MS = 3 * 60 * 60 * 1000;

export class ExpiringCache<V> {
  private entries = new Map<string, { value: V; expiresAt: number }>();
  constructor(private readonly ttlMs: number, private readonly maxEntries = 500) {}

  get(key: string, now = Date.now()): { value: V; expiresAt: number } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (now >= entry.expiresAt) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  set(key: string, value: V, now = Date.now()): { value: V; expiresAt: number } {
    if (this.entries.size >= this.maxEntries) {
      // Oldest first: Map keeps insertion order.
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    const entry = { value, expiresAt: now + this.ttlMs };
    this.entries.set(key, entry);
    return entry;
  }
}
