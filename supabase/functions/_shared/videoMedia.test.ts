import { describe, expect, it } from 'vitest';
import { ExpiringCache, isVideoName, posterImageType, thumbCacheKey } from './videoMedia';

describe('isVideoName', () => {
  it('recognises the video types, any case', () => {
    expect(isVideoName('Robert-Plant-Spatial.MP4')).toBe(true);
    expect(isVideoName('clip.mov')).toBe(true);
    expect(isVideoName('clip.m4v')).toBe(true);
    expect(isVideoName('DSC_0647.JPG')).toBe(false);
    expect(isVideoName('notes.mp4.txt')).toBe(false);
  });
});

describe('posterImageType', () => {
  it('accepts JPEG and WebP by their first bytes, nothing else', () => {
    expect(posterImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    const webp = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');
    expect(posterImageType(webp)).toBe('image/webp');
    expect(posterImageType(new TextEncoder().encode('<svg onload=x>'))).toBeNull();
    expect(posterImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
  });
});

describe('thumbCacheKey', () => {
  it('versions video poster keys by the version the page sends; photos never', async () => {
    const { THUMB_CACHE_PREFIX, THUMB_SIZE } = await import('./videoMedia');
    const digest = async (parts: string[]) => {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n'))));
      return `${THUMB_CACHE_PREFIX}/${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}.webp`;
    };
    const legacy = await digest(['https://dropbox/f', 'v.mp4', 'm', THUMB_SIZE]);
    // An older page (no version) keeps the old entry.
    expect(await thumbCacheKey('https://dropbox/f', 'v.mp4', 'm')).toBe(legacy);
    expect(await thumbCacheKey('https://dropbox/f', 'v.mp4', 'm', 'poster-v3')).toBe(
      await digest(['https://dropbox/f', 'v.mp4', 'm', THUMB_SIZE, 'poster-v3']),
    );
    expect(await thumbCacheKey('https://dropbox/f', 'p.jpg', 'm', 'poster-v3')).toBe(
      await digest(['https://dropbox/f', 'p.jpg', 'm', THUMB_SIZE]),
    );
  });

  it('accepts only well-formed poster versions', async () => {
    const { posterVersionOf, VIDEO_POSTER_VERSION } = await import('./videoMedia');
    expect(posterVersionOf(VIDEO_POSTER_VERSION)).toBe(VIDEO_POSTER_VERSION);
    expect(posterVersionOf('../../etc')).toBeUndefined();
    expect(posterVersionOf(3)).toBeUndefined();
  });

  it('is stable for the same file version and changes with the version', async () => {
    const a = await thumbCacheKey('https://dropbox/f', 'v.mp4', '2026-01-01');
    expect(a).toMatch(/^_cache\/dropbox-thumbs\/[0-9a-f]{64}\.webp$/);
    expect(await thumbCacheKey('https://dropbox/f', 'v.mp4', '2026-01-01')).toBe(a);
    expect(await thumbCacheKey('https://dropbox/f', 'v.mp4', '2026-02-01')).not.toBe(a);
  });
});

describe('ExpiringCache', () => {
  it('serves an entry until it expires', () => {
    const cache = new ExpiringCache<string>(1000);
    cache.set('k', 'link', 0);
    expect(cache.get('k', 999)?.value).toBe('link');
    expect(cache.get('k', 1000)).toBeNull();
  });

  it('drops the oldest entry when full', () => {
    const cache = new ExpiringCache<number>(1000, 2);
    cache.set('a', 1, 0);
    cache.set('b', 2, 0);
    cache.set('c', 3, 0);
    expect(cache.get('a', 1)).toBeNull();
    expect(cache.get('c', 1)?.value).toBe(3);
  });
});
