import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { corsHeaders } from "../_shared/cors.ts";
import { DropboxError, getSharedLinkMetadata, getTemporaryLink } from "../_shared/dropbox.ts";
import { adminClient, userClient } from "../_shared/supabaseAdmin.ts";
import {
  ExpiringCache,
  isVideoName,
  MAX_POSTER_BYTES,
  posterImageType,
  STREAM_LINK_REUSE_MS,
  thumbCacheKey,
} from "../_shared/videoMedia.ts";

/**
 * Side-by-side videos in Dropbox folders, without their bytes ever passing
 * through us.
 *
 * - stream {folderUrl, fileName}: a temporary Dropbox link for the browser to
 *   play from directly (range requests, CORS allowed), so the viewer's zoom
 *   and pan work as for uploaded videos. Works for folders in the connected
 *   Dropbox account, which is the only place Dropbox will mint such links.
 *   Same trust model as list-dropbox-files: whoever has the shared folder
 *   link can already download these files.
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
  const cached = links.get(key);
  if (cached) return json({ url: cached.value, expiresAt: cached.expiresAt });

  const meta = await getSharedLinkMetadata(folderUrl, fileName);
  // Dropbox reveals the file's own path only to its account. Without it no
  // temporary link can be made, and the alternative - relaying the video
  // through this function - is exactly the hosting cost being avoided.
  if (!meta.path_lower) {
    throw new HttpError(
      409,
      "This video's folder is not in the Dropbox account connected to the app, so it cannot be streamed.",
    );
  }
  const { link } = await getTemporaryLink(meta.path_lower);
  const entry = links.set(key, link);
  return json({ url: entry.value, expiresAt: entry.expiresAt });
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function savePoster(req: Request, body: Record<string, unknown>): Promise<Response> {
  const { albumId, fileName, modified, poster } = body;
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

  const key = await thumbCacheKey(album.dropbox_folder_url, fileName, typeof modified === "string" ? modified : undefined);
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
    if (body?.action === "savePoster") return await savePoster(req, body);
    throw new HttpError(400, "Unknown action");
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err instanceof DropboxError ? err.status : 500;
    console.error("video-links failed:", err instanceof Error ? err.message : err);
    return json({ error: err instanceof Error ? err.message : String(err) }, status);
  }
}

serve(handler);
