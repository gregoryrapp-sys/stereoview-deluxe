import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Call {
  table: string;
  op: 'select' | 'insert' | 'update' | 'delete';
  payload?: Record<string, unknown>;
  filters: [string, string, unknown][];
}
const calls: Call[] = [];
let respond: (call: Call) => { data: unknown; error: unknown } = () => ({ data: null, error: null });

vi.mock('@/lib/supabase', () => {
  const builder = (table: string) => {
    const call: Call = { table, op: 'select', filters: [] };
    const run = () => {
      calls.push(call);
      return Promise.resolve(respond(call));
    };
    const query: Record<string, unknown> = {
      select: () => query,
      insert: (payload: Record<string, unknown>) => ((call.op = 'insert'), (call.payload = payload), query),
      update: (payload: Record<string, unknown>) => ((call.op = 'update'), (call.payload = payload), query),
      eq: (column: string, value: unknown) => (call.filters.push(['eq', column, value]), query),
      in: (column: string, value: unknown) => (call.filters.push(['in', column, value]), query),
      order: () => query,
      single: run,
      maybeSingle: run,
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => run().then(resolve, reject),
    };
    return query;
  };
  return { supabase: { from: builder }, FUNCTIONS_REGION: '', PHOTOS_BUCKET: 'photos', SUPABASE_KEY: '', SUPABASE_URL: '' };
});

import { albumPlacementAllowed, copyAlbum, moveAlbum } from './galleryService';

const album = {
  id: 'a1',
  event_id: 'e1',
  title: 'Ceremony',
  description: 'The vows',
  slug: 'ceremony',
  cover_photo_id: null,
  dropbox_cover_image_name: 'IMG_1.jpg',
  source_type: 'dropbox',
  dropbox_folder_url: 'https://www.dropbox.com/scl/fo/x',
  import_state: 'live',
  lr_swapped_default: true,
  is_public: false,
  is_listed: false,
  password: 'hash',
};

const has = (call: Call, column: string, value: unknown) => call.filters.some(([, c, v]) => c === column && v === value);

describe('album copy / move', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('is allowed for every kind except a Dropbox album still importing', () => {
    expect(albumPlacementAllowed({ source_type: 'upload', import_state: null })).toBe(true);
    expect(albumPlacementAllowed({ source_type: 'dropbox', import_state: 'live' })).toBe(true);
    expect(albumPlacementAllowed({ source_type: 'dropbox', import_state: 'imported' })).toBe(true);
    expect(albumPlacementAllowed({ source_type: 'dropbox', import_state: 'importing' })).toBe(false);
  });

  it('moves the album, finds a free address, and releases the cover of the event it leaves', async () => {
    let updates = 0;
    respond = (call) => {
      if (call.table === 'albums' && call.op === 'select') return { data: album, error: null };
      if (call.table === 'photos') return { data: [{ id: 'p1' }, { id: 'p2' }], error: null };
      if (call.table === 'albums' && call.op === 'update') {
        updates += 1;
        // The destination already has a "ceremony".
        return updates === 1
          ? { data: null, error: { code: '23505' } }
          : { data: { ...album, ...call.payload }, error: null };
      }
      return { data: null, error: null };
    };

    const moved = await moveAlbum({ albumId: 'a1', destinationEventId: 'e2' });
    expect(moved.event_id).toBe('e2');
    expect(moved.slug).toMatch(/^ceremony-[a-z0-9]+$/);

    const eventUpdates = calls.filter((call) => call.table === 'events' && call.op === 'update');
    expect(eventUpdates).toHaveLength(2);
    expect(eventUpdates.every((call) => has(call, 'id', 'e1'))).toBe(true);
    expect(eventUpdates.some((call) => has(call, 'dropbox_cover_album_id', 'a1'))).toBe(true);
    expect(eventUpdates.some((call) => call.filters.some(([op, c]) => op === 'in' && c === 'cover_photo_id'))).toBe(true);
  });

  it('does nothing when the album is already in that event', async () => {
    respond = () => ({ data: album, error: null });
    await moveAlbum({ albumId: 'a1', destinationEventId: 'e1' });
    expect(calls.filter((call) => call.op === 'update')).toHaveLength(0);
  });

  it('copies a Live album as the same Dropbox folder, keeping its privacy and PIN', async () => {
    respond = (call) =>
      call.op === 'insert' ? { data: { ...call.payload, id: 'a2' }, error: null } : { data: album, error: null };

    const copy = await copyAlbum({ albumId: 'a1', destinationEventId: 'e2' });
    expect(copy).toMatchObject({
      id: 'a2',
      event_id: 'e2',
      slug: 'ceremony',
      source_type: 'dropbox',
      dropbox_folder_url: album.dropbox_folder_url,
      dropbox_cover_image_name: 'IMG_1.jpg',
      is_public: false,
      is_listed: false,
      password: 'hash',
    });
    // A Live album has no photo rows to copy.
    expect(calls.some((call) => call.table === 'photos')).toBe(false);
  });

  it('refuses an album still importing', async () => {
    respond = () => ({ data: { ...album, import_state: 'importing' }, error: null });
    await expect(moveAlbum({ albumId: 'a1', destinationEventId: 'e2' })).rejects.toThrow(/still importing/);
    await expect(copyAlbum({ albumId: 'a1', destinationEventId: 'e2' })).rejects.toThrow(/still importing/);
  });
});
