import { describe, expect, it, vi } from 'vitest';
import { dropboxVideoPoster, type PosterDeps } from './dropboxVideoPoster';

const posterBlob = new Blob(['poster']);

function deps(cached: Blob | null): PosterDeps & { [K in keyof PosterDeps]: ReturnType<typeof vi.fn> } {
  return {
    cached: vi.fn(async () => cached),
    streamUrl: vi.fn(async () => 'https://dl.dropboxusercontent.com/x'),
    make: vi.fn(async () => ({ blob: posterBlob })),
    save: vi.fn(async () => undefined),
  } as never;
}

const file = { folderUrl: 'https://www.dropbox.com/scl/fo/f', fileName: 'v.mp4', modified: '2026-01-01' };

describe('dropboxVideoPoster', () => {
  it('uses the cached poster when there is one, without touching the video', async () => {
    const cachedBlob = new Blob(['cached']);
    const d = deps(cachedBlob);
    expect(await dropboxVideoPoster({ ...file, saveForAlbumId: 'album' }, d)).toBe(cachedBlob);
    expect(d.streamUrl).not.toHaveBeenCalled();
    expect(d.save).not.toHaveBeenCalled();
  });

  it("makes one from the stream and saves it when it is the photographer's view", async () => {
    const d = deps(null);
    expect(await dropboxVideoPoster({ ...file, saveForAlbumId: 'album' }, d)).toBe(posterBlob);
    expect(d.make).toHaveBeenCalledWith('https://dl.dropboxusercontent.com/x');
    expect(d.save).toHaveBeenCalledWith({ albumId: 'album', fileName: 'v.mp4', modified: '2026-01-01', poster: posterBlob });
  });

  it("makes one for a visitor without saving it", async () => {
    const d = deps(null);
    await dropboxVideoPoster({ ...file, saveForAlbumId: null }, d);
    expect(d.make).toHaveBeenCalled();
    expect(d.save).not.toHaveBeenCalled();
  });

  it('makes at most two at a time', async () => {
    let running = 0;
    let peak = 0;
    const d = deps(null);
    d.make.mockImplementation(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      return { blob: posterBlob };
    });
    await Promise.all([1, 2, 3, 4, 5].map((n) => dropboxVideoPoster({ ...file, fileName: `${n}.mp4` }, d)));
    expect(peak).toBe(2);
    expect(d.make).toHaveBeenCalledTimes(5);
  });
});
