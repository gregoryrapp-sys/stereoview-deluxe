import { describe, expect, it } from 'vitest';
import type { AlbumRecord } from '@/types/database';
import { albumDefaultCoverKey, byTitle, resolveAlbumCover } from './galleryUtils';

const liveAlbum = (over: Partial<AlbumRecord> = {}) =>
  ({
    id: 'a1',
    event_id: 'e1',
    source_type: 'dropbox',
    import_state: 'live',
    dropbox_folder_url: 'https://www.dropbox.com/scl/fo/x/y',
    dropbox_cover_image_name: null,
    cover_photo_id: null,
    ...over,
  }) as AlbumRecord;

describe('resolveAlbumCover for live Dropbox albums', () => {
  it('uses the folder\'s first photo when no cover was chosen', () => {
    const cover = resolveAlbumCover(liveAlbum(), [], { [albumDefaultCoverKey('a1')]: { src: 'blob:first', name: 'first.jpg' } });
    expect(cover?.src).toBe('blob:first');
  });

  it('shows nothing until that photo has loaded', () => {
    expect(resolveAlbumCover(liveAlbum(), [], {})).toBeNull();
  });

  it('prefers the chosen cover and never shows the stand-in in its place', () => {
    const album = liveAlbum({ dropbox_cover_image_name: 'chosen.jpg' });
    const stand = { [albumDefaultCoverKey('a1')]: { src: 'blob:first', name: 'first.jpg' } };
    expect(resolveAlbumCover(album, [], stand)).toBeNull();
    expect(resolveAlbumCover(album, [], { ...stand, a1: { src: 'blob:chosen', name: 'chosen.jpg' } })?.src).toBe('blob:chosen');
  });

  it('leaves imported albums to their stored photos', () => {
    const album = liveAlbum({ import_state: 'imported' });
    const photo = { id: 'p1', src: 'stored', alt: '' };
    expect(resolveAlbumCover(album, [photo], { [albumDefaultCoverKey('a1')]: { src: 'blob:first', name: 'f' } })?.src).toBe('stored');
  });
});

describe('byTitle', () => {
  it('sorts alphabetically, ignoring case, with numbers in natural order', () => {
    const titles = ['storm King', 'Album 10', 'misc', 'Album 2', 'Dead show'].map((title) => ({ title }));
    expect(byTitle(titles).map((t) => t.title)).toEqual(['Album 2', 'Album 10', 'Dead show', 'misc', 'storm King']);
  });

  it('leaves the original list as it was', () => {
    const titles = [{ title: 'b' }, { title: 'a' }];
    byTitle(titles);
    expect(titles[0].title).toBe('b');
  });
});
