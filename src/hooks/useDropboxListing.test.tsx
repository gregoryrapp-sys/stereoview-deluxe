import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const list = vi.fn();
const thumb = vi.fn(async (_: { fileName: string }) => new Blob(['x']));
vi.mock('@/services/galleryService', async () => ({
  fetchDropboxPhotos: () => list(),
  fetchDropboxThumbnailBlob: (source: { fileName: string }) => thumb(source),
  mapWithConcurrency: async (items: unknown[], _: number, fn: (item: unknown) => Promise<void>) => {
    for (const item of items) await fn(item).catch(() => {});
  },
}));
vi.mock('@/lib/dropboxVideoPoster', () => ({ dropboxVideoPoster: vi.fn() }));

import { LIVE_REFRESH_MS, useDropboxListing } from './useDropboxListing';
import { useDropboxThumbnails } from './useDropboxThumbnails';

const f = (id: string, client_modified = '1') => ({ id, path_lower: `/${id}.jpg`, name: `${id}.jpg`, src: '', client_modified });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let visibility = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  list.mockReset();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:${n++}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.useRealTimers());

describe('useDropboxListing', () => {
  it('finds new photos by itself every minute, keeping the list when nothing changed', async () => {
    list.mockResolvedValue([f('a')]);
    const { result } = renderHook(() => useDropboxListing('folder'));
    await advance(0);
    const first = result.current.files;
    await advance(LIVE_REFRESH_MS);
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.current.files).toBe(first);
    list.mockResolvedValue([f('a'), f('b')]);
    await advance(LIVE_REFRESH_MS);
    expect(result.current.files).toHaveLength(2);
    expect(result.current.status).toBe('ready');
  });

  it('waits while a photo is open, then catches up', async () => {
    list.mockResolvedValue([f('a')]);
    const { result, rerender } = renderHook(({ paused }) => useDropboxListing('folder', undefined, { paused }), { initialProps: { paused: false } });
    await advance(0);
    rerender({ paused: true });
    list.mockResolvedValue([f('a'), f('b')]);
    await advance(LIVE_REFRESH_MS * 5);
    expect(list).toHaveBeenCalledTimes(1);
    rerender({ paused: false });
    await advance(0);
    expect(result.current.files).toHaveLength(2);
  });

  it('does not move the open photo when a check was already under way', async () => {
    list.mockResolvedValue([f('a')]);
    const { result, rerender } = renderHook(({ paused }) => useDropboxListing('folder', undefined, { paused }), { initialProps: { paused: false } });
    await advance(0);
    let finish: (files: unknown) => void = () => {};
    list.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await advance(LIVE_REFRESH_MS);
    rerender({ paused: true });
    await act(async () => finish([f('a'), f('b')]));
    expect(result.current.files).toHaveLength(1);
    list.mockResolvedValue([f('a'), f('b')]);
    rerender({ paused: false });
    await advance(0);
    expect(result.current.files).toHaveLength(2);
  });

  it('a background tab checks nothing', async () => {
    list.mockResolvedValue([f('a')]);
    renderHook(() => useDropboxListing('folder'));
    await advance(0);
    visibility = 'hidden';
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await advance(LIVE_REFRESH_MS * 5);
    expect(list).toHaveBeenCalledTimes(1);
    visibility = 'visible';
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await advance(0);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('a failed refresh keeps the photos, says so, and slows the checks down', async () => {
    list.mockResolvedValue([f('a')]);
    const { result } = renderHook(() => useDropboxListing('folder'));
    await advance(0);
    list.mockRejectedValue(new Error('429'));
    let ok: boolean | undefined;
    await act(async () => { ok = await result.current.refresh(); });
    expect(ok).toBe(false);
    expect(result.current.files).toHaveLength(1);
    expect(result.current.status).toBe('ready');
    await advance(LIVE_REFRESH_MS); // this one fails too: wait longer
    const calls = list.mock.calls.length;
    await advance(LIVE_REFRESH_MS);
    expect(list).toHaveBeenCalledTimes(calls);
  });
});

describe('useDropboxThumbnails', () => {
  it('fetches only what changed, and drops what left the folder', async () => {
    const { result, rerender } = renderHook(({ files }) => useDropboxThumbnails('folder', files), {
      initialProps: { files: [f('a'), f('b')] },
    });
    await advance(0);
    const before = { ...result.current.urls };
    expect(Object.keys(before)).toEqual(['a', 'b']);
    thumb.mockClear();
    rerender({ files: [f('a'), f('b', '2'), f('c')] });
    expect(result.current.urls.a).toBe(before.a);
    await advance(0);
    expect(thumb.mock.calls.map(([s]) => s.fileName)).toEqual(['b.jpg', 'c.jpg']);
    expect(result.current.urls.a).toBe(before.a);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(before.b);
    rerender({ files: [f('a')] });
    expect(Object.keys(result.current.urls)).toEqual(['a']);
  });
});
