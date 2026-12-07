import { describe, expect, it } from 'vitest';
import type { AlbumRecord } from '@/types/database';
import { albumDefaultCoverKey, resolveAlbumCover } from './galleryUtils';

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
