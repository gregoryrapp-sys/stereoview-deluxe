/**
 * Video links: what a pasted address is, and how it plays. Pure (no Deno, no
 * DOM), shared by the edge functions and the app.
 *
 * - `file`: any other https address. It is tried as a video file in our own
 *   player (zoom, pan, both eyes); a page that is not a file says so and
 *   offers to open the site instead.
 * - `dropbox`: a Dropbox file link. Played from Dropbox's download host,
 *   which allows streaming and drawing (the link itself redirects without
 *   allowing it, so the address is resolved first - video-links `resolve`).
 * - `youtube`, `vimeo`, `gdrive`: streaming sites. They only play inside
 *   their own player, so they are shown in it, whole, without our zoom.
 */

export type VideoLink =
  | { kind: "file"; url: string }
  | { kind: "dropbox"; url: string }
  | { kind: "youtube"; url: string; id: string; embedUrl: string; thumbnailUrl: string }
  | { kind: "vimeo"; url: string; id: string; embedUrl: string }
  | { kind: "gdrive"; url: string; id: string; embedUrl: string };

export type EmbeddedVideoLink = Extract<VideoLink, { kind: "youtube" | "vimeo" | "gdrive" }>;

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function youtubeId(url: URL): string | null {
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else {
      const match = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(url.pathname);
      id = match?.[1] ?? null;
    }
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

function vimeo(url: URL): { id: string; hash: string | null } | null {
  const host = url.hostname.replace(/^www\./, "");
  if (host === "player.vimeo.com") {
    const match = /^\/video\/(\d+)/.exec(url.pathname);
    return match ? { id: match[1], hash: url.searchParams.get("h") } : null;
  }
  if (host !== "vimeo.com") return null;
  // vimeo.com/123, vimeo.com/123/abcdef (unlisted), vimeo.com/channels/x/123
  const parts = url.pathname.split("/").filter(Boolean);
  const at = parts.findIndex((part) => /^\d+$/.test(part));
  if (at < 0) return null;
  const hash = parts[at + 1] && /^[0-9a-f]+$/i.test(parts[at + 1]) ? parts[at + 1] : null;
  return { id: parts[at], hash };
}

function driveId(url: URL): string | null {
  if (url.hostname !== "drive.google.com") return null;
  const match = /^\/file\/d\/([A-Za-z0-9_-]+)/.exec(url.pathname);
  if (match) return match[1];
  if (url.pathname === "/open" || url.pathname === "/uc") return url.searchParams.get("id");
  return null;
}

/** A Dropbox link to one file (not a folder). */
export function isDropboxFileUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (host === "www.dropbox.com" || host === "dropbox.com") && /^\/(scl\/fi|s)\//.test(url.pathname);
}

/** The download address of a Dropbox file link: same link, raw=1. */
export function dropboxRawUrl(link: string): string {
  const url = new URL(link);
  url.searchParams.delete("dl");
  url.searchParams.set("raw", "1");
  return url.toString();
}

/** Where a resolved Dropbox download may point (CORS allowed, streams). */
export function isDropboxDownloadHost(hostname: string): boolean {
  return hostname === "dl.dropboxusercontent.com" || hostname.endsWith(".dl.dropboxusercontent.com");
}

export function parseVideoLink(input: string): VideoLink | { error: string } {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: "Not a web address." };
  }
  if (url.protocol !== "https:") return { error: "Only https:// addresses can be played." };
  if (url.username || url.password) return { error: "Addresses with a user name or password are not accepted." };
  const href = url.toString();

  const yt = youtubeId(url);
  if (yt) {
    return {
      kind: "youtube",
      url: href,
      id: yt,
      embedUrl: `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&playsinline=1&rel=0`,
      thumbnailUrl: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`,
    };
  }
  const vm = vimeo(url);
  if (vm) {
    const hash = vm.hash ? `&h=${vm.hash}` : "";
    return { kind: "vimeo", url: href, id: vm.id, embedUrl: `https://player.vimeo.com/video/${vm.id}?autoplay=1${hash}` };
  }
  const drive = driveId(url);
  if (drive) {
    return { kind: "gdrive", url: href, id: drive, embedUrl: `https://drive.google.com/file/d/${drive}/preview` };
  }
  if (isDropboxFileUrl(url)) return { kind: "dropbox", url: href };
  if (/(^|\.)dropbox\.com$/i.test(url.hostname)) {
    return { error: "This Dropbox address is not a link to one file. In Dropbox, use Share → Copy link on the video." };
  }
  return { kind: "file", url: href };
}

export function isEmbeddedVideoLink(link: VideoLink): link is EmbeddedVideoLink {
  return link.kind === "youtube" || link.kind === "vimeo" || link.kind === "gdrive";
}

/** "YouTube", "Vimeo", or the site's host name: for "Open on …". */
export function videoLinkSiteName(link: VideoLink): string {
  switch (link.kind) {
    case "youtube":
      return "YouTube";
    case "vimeo":
      return "Vimeo";
    case "gdrive":
      return "Google Drive";
    case "dropbox":
      return "Dropbox";
    default:
      return new URL(link.url).hostname.replace(/^www\./, "");
  }
}

/** Same list as videoMedia.ts VIDEO_EXTENSIONS (kept import-free for the app). */
const VIDEO_NAME = /\.(mp4|mov|m4v)$/i;

/**
 * The video a photos row stands for, if any, beyond an uploaded video file:
 * - `videoLink`: a pasted link;
 * - `dropboxVideo`: a video left in the album's Dropbox folder by an import
 *   (the row's own file is then its poster image).
 * Used by both the app's and unlock-access's row mapping.
 */
export function linkedVideoOf(
  row: { video_url?: string | null; dropbox_name?: string | null; storage_path: string },
  albumFolderUrl: string | null | undefined,
): { videoLink?: string; dropboxVideo?: { folderUrl: string; fileName: string } } {
  if (row.video_url) {
    const inFolder = parseFolderVideoLink(row.video_url);
    return inFolder ? { dropboxVideo: inFolder } : { videoLink: row.video_url };
  }
  if (row.dropbox_name && albumFolderUrl && VIDEO_NAME.test(row.dropbox_name) && !VIDEO_NAME.test(row.storage_path)) {
    return { dropboxVideo: { folderUrl: albumFolderUrl, fileName: row.dropbox_name } };
  }
  return {};
}

/**
 * An imported Dropbox video that was copied or moved to another album keeps
 * its source as `<folder share link>#video=<file name>`: a file inside a
 * shared folder has no link of its own, and the new album's folder (if any)
 * is not where it lives.
 */
export function folderVideoLink(folderUrl: string, fileName: string): string {
  const url = new URL(folderUrl);
  url.hash = `video=${encodeURIComponent(fileName)}`;
  return url.toString();
}

export function parseFolderVideoLink(link: string): { folderUrl: string; fileName: string } | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "www.dropbox.com" && host !== "dropbox.com") return null;
  const match = /^#video=(.+)$/.exec(url.hash);
  if (!match || !/^\/(scl\/fo|sh)\//.test(url.pathname)) return null;
  const fileName = decodeURIComponent(match[1]);
  if (!VIDEO_NAME.test(fileName)) return null;
  url.hash = "";
  return { folderUrl: url.toString(), fileName };
}
