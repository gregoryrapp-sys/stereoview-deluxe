import { makeSbsVideoThumbnail } from '@/lib/makeThumbnail';
import type { VideoLink } from '../../supabase/functions/_shared/videoLinks';
import { videoLinkSiteName } from '../../supabase/functions/_shared/videoLinks';

/**
 * The poster and a default name for a pasted video link, made in the browser
 * (nothing on our server fetches other sites):
 * - YouTube / Vimeo: the site's own thumbnail and title (both allow it);
 * - a Dropbox file link: a frame from the video, via its download address;
 * - a video file on any other host: a frame from it, if the host allows it;
 * - otherwise (Google Drive, hosts that refuse): a drawn stand-in.
 */
export interface LinkPoster {
  blob: Blob;
  title: string;
}

export interface LinkPosterDeps {
  fetch: typeof fetch;
  frame: (url: string) => Promise<{ blob: Blob }>;
  resolveDropbox: (url: string) => Promise<string>;
  placeholder: (label: string) => Promise<Blob>;
}

async function okBlob(fetcher: typeof fetch, url: string): Promise<Blob | null> {
  try {
    const response = await fetcher(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    return blob.type.startsWith('image/') && blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

async function oembedTitle(fetcher: typeof fetch, endpoint: string): Promise<{ title?: string; thumbnail_url?: string }> {
  try {
    const response = await fetcher(endpoint);
    return response.ok ? await response.json() : {};
  } catch {
    return {};
  }
}

/** "Robert-Plant-Spatial" from ".../Robert-Plant-Spatial.mp4?x=1". */
export function nameFromUrl(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    return last.replace(/\.[A-Za-z0-9]{2,4}$/, '').trim();
  } catch {
    return '';
  }
}

export async function makeVideoLinkPoster(link: VideoLink, deps: LinkPosterDeps = defaultDeps): Promise<LinkPoster> {
  const site = videoLinkSiteName(link);
  const fallbackTitle = nameFromUrl(link.url) || `${site} video`;

  switch (link.kind) {
    case 'youtube': {
      const info = await oembedTitle(
        deps.fetch,
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link.url)}`,
      );
      // maxresdefault is missing for some videos; hqdefault always exists.
      const blob =
        (await okBlob(deps.fetch, `https://i.ytimg.com/vi/${link.id}/maxresdefault.jpg`)) ??
        (await okBlob(deps.fetch, link.thumbnailUrl));
      return { blob: blob ?? (await deps.placeholder(site)), title: info.title || 'YouTube video' };
    }
    case 'vimeo': {
      const info = await oembedTitle(
        deps.fetch,
        `https://vimeo.com/api/oembed.json?width=1280&url=${encodeURIComponent(link.url)}`,
      );
      const blob = info.thumbnail_url ? await okBlob(deps.fetch, info.thumbnail_url) : null;
      return { blob: blob ?? (await deps.placeholder(site)), title: info.title || 'Vimeo video' };
    }
    case 'dropbox':
    case 'file': {
      try {
        const url = link.kind === 'dropbox' ? await deps.resolveDropbox(link.url) : link.url;
        return { blob: (await deps.frame(url)).blob, title: fallbackTitle };
      } catch {
        return { blob: await deps.placeholder(site), title: fallbackTitle };
      }
    }
    default:
      // Drive addresses end in /view or /preview, not the file's name.
      return { blob: await deps.placeholder(site), title: `${site} video` };
  }
}

/**
 * A stand-in poster: the same picture in both halves (so it reads as a
 * side-by-side pair in the grid), a play mark and where the video plays.
 */
export async function drawPlaceholderPoster(label: string): Promise<Blob> {
  const eye = { width: 640, height: 360 };
  const canvas = document.createElement('canvas');
  canvas.width = eye.width * 2;
  canvas.height = eye.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available');
  for (const x of [0, eye.width]) {
    const gradient = ctx.createLinearGradient(x, 0, x, eye.height);
    gradient.addColorStop(0, '#1d2733');
    gradient.addColorStop(1, '#0b0f14');
    ctx.fillStyle = gradient;
    ctx.fillRect(x, 0, eye.width, eye.height);
    const cx = x + eye.width / 2;
    const cy = eye.height / 2 - 18;
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.arc(cx, cy, 52, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.moveTo(cx - 16, cy - 26);
    ctx.lineTo(cx + 28, cy);
    ctx.lineTo(cx - 16, cy + 26);
    ctx.closePath();
    ctx.fill();
    ctx.font = '500 26px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fillText(label, cx, cy + 100, eye.width - 60);
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not draw the poster'))), 'image/jpeg', 0.85),
  );
}

const defaultDeps: LinkPosterDeps = {
  fetch: (input, init) => fetch(input, init),
  frame: makeSbsVideoThumbnail,
  resolveDropbox: async (url) => (await import('@/services/galleryService')).resolveDropboxVideoLink(url),
  placeholder: drawPlaceholderPoster,
};
