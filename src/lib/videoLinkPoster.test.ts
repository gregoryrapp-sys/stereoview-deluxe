import { describe, expect, it, vi } from 'vitest';
import { makeVideoLinkPoster, nameFromUrl, type LinkPosterDeps } from './videoLinkPoster';
import { parseVideoLink, type VideoLink } from '../../supabase/functions/_shared/videoLinks';

const image = new Blob(['jpeg'], { type: 'image/jpeg' });
const stand = new Blob(['stand-in'], { type: 'image/jpeg' });
const link = (url: string) => parseVideoLink(url) as VideoLink;

function deps(over: Partial<LinkPosterDeps> = {}): LinkPosterDeps {
  return {
    fetch: vi.fn(async () => new Response(null, { status: 404 })) as unknown as typeof fetch,
    frame: vi.fn(async () => ({ blob: image })),
    resolveDropbox: vi.fn(async () => 'https://uc1.dl.dropboxusercontent.com/cd/0/inline/x'),
    placeholder: vi.fn(async () => stand),
    ...over,
  };
}

describe('makeVideoLinkPoster', () => {
  it('takes a frame from a Dropbox link through its download address', async () => {
    const d = deps();
    const poster = await makeVideoLinkPoster(link('https://www.dropbox.com/scl/fi/a/Robert-Plant-Spatial.mp4?rlkey=k&dl=0'), d);
    expect(d.frame).toHaveBeenCalledWith('https://uc1.dl.dropboxusercontent.com/cd/0/inline/x');
    expect(poster).toEqual({ blob: image, title: 'Robert-Plant-Spatial' });
  });

  it('draws a stand-in when a host will not share a frame', async () => {
    const d = deps({ frame: vi.fn(async () => Promise.reject(new Error('CORS'))) });
    const poster = await makeVideoLinkPoster(link('https://cdn.example.com/films/clip.mp4'), d);
    expect(poster).toEqual({ blob: stand, title: 'clip' });
    expect(d.placeholder).toHaveBeenCalledWith('cdn.example.com');
  });
});

describe('nameFromUrl', () => {
  it('keeps the file name without its extension', () => {
    expect(nameFromUrl('https://x.com/a/My%20Clip.mov?x=1')).toBe('My Clip');
    expect(nameFromUrl('https://x.com/')).toBe('');
  });
});
