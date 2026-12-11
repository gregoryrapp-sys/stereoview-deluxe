import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { corsHeaders } from "../_shared/cors.ts";
import { DropboxError, getSharedLinkMetadata, getTemporaryLink } from "../_shared/dropbox.ts";
import { adminClient, userClient } from "../_shared/supabaseAdmin.ts";
import {
  ExpiringCache,
  isVideoName,
  MAX_POSTER_BYTES,
  posterImageType,
  posterVersionOf,
  STREAM_LINK_REUSE_MS,
  thumbCacheKey,
} from "../_shared/videoMedia.ts";
import { dropboxRawUrl, isDropboxDownloadHost, parseVideoLink } from "../_shared/videoLinks.ts";

/**
 * Side-by-side videos in Dropbox folders, without their bytes ever passing
 * through us.
 *
 * - stream {folderUrl, fileName}: an address the browser plays from directly
 *   (range requests, CORS allowed), so the viewer's zoom and pan work as for
 *   uploaded videos. Dropbox describes a file inside a shared folder link
 *   with its own link (`.../scl/fo/<folder>/<file key>/<name>?rlkey=...`),
 *   which redirects to its download host like a pasted file link does: that
 *   is followed, for any shared folder. Dropbox gives the file's path only
 *   when it is asked about the folder itself (never about a file inside
 *   it), so the connected account's temporary link is a fallback.
 *   Same trust model as list-dropbox-files: whoever has the shared folder
 *   link can already download these files.
 *
 * - resolve {url}: a pasted Dropbox FILE link -> the download address it
 *   redirects to, on Dropbox's download host (range requests, CORS allowed).
 *   The browser cannot read a redirect's target itself. Only dropbox.com
 *   links are fetched, and only redirects to Dropbox hosts are followed, so
 *   this cannot be pointed at anything else.
 *
 * - savePoster {albumId, fileName, modified, poster (base64)}: the album's
 *   owner stores the poster their browser made, in the Dropbox thumbnail
 *   cache, so visitors get it ready-made. Owner-only, image-only, small.
 */

const PHOTOS_BUCKET = "photos";
const links = new ExpiringCache<string>(STREAM_LINK_REUSE_MS);

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

async function stream(folderUrl: unknown, fileName: unknown): Promise<Response> {
  if (typeof folderUrl !== "string" || typeof fileName !== "string" || !folderUrl || !fileName) {
    throw new HttpError(400, "folderUrl and fileName are required");
  }
  if (!isVideoName(fileName)) throw new HttpError(400, "Only videos are streamed this way.");

  const key = `${folderUrl}\n${fileName}`;
  const cached = resolved.get(key) ?? links.get(key);
  if (cached) return json({ url: cached.value, expiresAt: cached.expiresAt });

  const meta = await getSharedLinkMetadata(folderUrl, fileName);
  if (meta.url) {
    try {
      const url = await followToDownloadHost(dropboxRawUrl(meta.url));
      const entry = resolved.set(key, url);
      return json({ url: entry.value, expiresAt: entry.expiresAt });
    } catch (error) {
      if (!meta.path_lower) throw error;
      // Fall through to the connected account's own link.
    }
  }
  if (!meta.path_lower) {
    throw new HttpError(502, "Dropbox did not hand out a stream for this video. Check that the folder is still shared.");
  }
  const { link } = await getTemporaryLink(meta.path_lower);
  const entry = links.set(key, link);
  return json({ url: entry.value, expiresAt: entry.expiresAt });
}

/** Dropbox download addresses are short-lived; reuse one well inside that. */
const RESOLVED_REUSE_MS = 60 * 60 * 1000;
const resolved = new ExpiringCache<string>(RESOLVED_REUSE_MS);
const MAX_REDIRECTS = 3;

async function resolve(input: unknown): Promise<Response> {
  if (typeof input !== "string" || !input) throw new HttpError(400, "url is required");
  const link = parseVideoLink(input);
  if ("error" in link) throw new HttpError(400, link.error);
  if (link.kind !== "dropbox") throw new HttpError(400, "Only Dropbox file links need resolving.");

  const cached = resolved.get(link.url);
  if (cached) return json({ url: cached.value, expiresAt: cached.expiresAt });

  const entry = resolved.set(link.url, await followToDownloadHost(dropboxRawUrl(link.url)));
  return json({ url: entry.value, expiresAt: entry.expiresAt });
}

/**
 * Follows a dropbox.com link's redirects to its download host (range
 * requests, CORS allowed). Only Dropbox hosts are followed, so this cannot be
 * pointed at anything else.
 */
async function followToDownloadHost(start: string): Promise<string> {
  let next = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const host = new URL(next).hostname;
    if (isDropboxDownloadHost(host)) return next;
    if (host !== "www.dropbox.com" && host !== "dropbox.com") break;
    const response = await fetch(next, { method: "HEAD", redirect: "manual" });
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (response.status === 404 || response.status === 410) {
      throw new HttpError(404, "Dropbox says this link no longer exists.");
    }
    if (!location || response.status < 300 || response.status >= 400) break;
    const target = new URL(location, next);
    if (target.protocol !== "https:") break;
    next = target.toString();
  }
  throw new HttpError(502, "Dropbox did not hand out a download for this link. Check that it is shared publicly.");
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function savePoster(req: Request, body: Record<string, unknown>): Promise<Response> {
  const { albumId, fileName, modified, poster, posterVersion } = body;
  if (typeof albumId !== "string" || typeof fileName !== "string" || typeof poster !== "string") {
    throw new HttpError(400, "albumId, fileName and poster are required");
  }
  if (!isVideoName(fileName)) throw new HttpError(400, "Posters are for videos only.");
  if (poster.length > Math.ceil(MAX_POSTER_BYTES / 3) * 4) throw new HttpError(413, "Poster too large.");

  // Owner (or admin) only. Reading the album as the caller is not proof by
  // itself - public albums are readable by anyone - so compare its event's
  // owner with the signed-in user.
  const caller = userClient(req.headers.get("Authorization"));
  const { data: auth, error: authError } = await caller.auth.getUser();
  if (authError || !auth.user) throw new HttpError(401, "Authentication required.");
  const { data: album, error } = await adminClient()
    .from("albums")
    .select("id, source_type, dropbox_folder_url, events!albums_event_id_fkey(owner_id)")
    .eq("id", albumId)
    .maybeSingle();
  if (error) throw new HttpError(500, `Album lookup failed: ${error.message}`);
  if (!album || album.source_type !== "dropbox" || !album.dropbox_folder_url) {
    throw new HttpError(404, "Album not found.");
  }
  const ownerId = (album as { events?: { owner_id?: string } }).events?.owner_id;
  if (ownerId !== auth.user.id) {
    const { data: isAdmin } = await caller.rpc("is_admin");
    if (isAdmin !== true) throw new HttpError(403, "Only the album's photographer can save posters.");
  }

  const bytes = decodeBase64(poster);
  const type = posterImageType(bytes);
  if (!type || bytes.length > MAX_POSTER_BYTES) throw new HttpError(400, "Not a poster image.");

  const key = await thumbCacheKey(
    album.dropbox_folder_url,
    fileName,
    typeof modified === "string" ? modified : undefined,
    posterVersionOf(posterVersion),
  );
  const { error: uploadError } = await adminClient()
    .storage.from(PHOTOS_BUCKET)
    .upload(key, bytes, { contentType: type, cacheControl: "31536000", upsert: true });
  if (uploadError) throw new HttpError(500, `Poster could not be stored: ${uploadError.message}`);
  return json({ saved: true });
}

async function handler(req: Request) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  try {
    const body = await req.json();
    if (body?.action === "stream") return await stream(body.folderUrl, body.fileName);
    if (body?.action === "resolve") return await resolve(body.url);
    if (body?.action === "savePoster") return await savePoster(req, body);
    throw new HttpError(400, "Unknown action");
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err instanceof DropboxError ? err.status : 500;
    console.error("video-links failed:", err instanceof Error ? err.message : err);
    return json({ error: err instanceof Error ? err.message : String(err) }, status);
  }
}

serve(handler);
