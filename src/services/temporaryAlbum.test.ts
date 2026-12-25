import { beforeEach, describe, expect, it, vi } from 'vitest';

const tables: Record<string, { id: string; slug: string }[]> = { events: [], albums: [] };
const filters: [string, string, unknown][] = [];
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters.push([table, column, value]);
          return query;
        },
        limit: async () => ({ data: tables[table], error: null }),
      };
      return query;
    },
  },
}));
const createEvent = vi.fn(async () => ({ id: 'new-event', slug: 'temporary' }));
const createAlbum = vi.fn(async () => ({ id: 'new-album', slug: '2027-12-04' }));
vi.mock('@/services/galleryService', () => ({
  createEvent: (...args: unknown[]) => createEvent(...(args as [])),
  createAlbum: (...args: unknown[]) => createAlbum(...(args as [])),
}));

import { ensureTemporaryAlbum, temporaryAlbumTitle } from './temporaryAlbum';

const day = new Date(2027, 11, 4, 23, 30);

describe('temporary album', () => {
  beforeEach(() => {
    tables.events = [];
    tables.albums = [];
    filters.length = 0;
    vi.clearAllMocks();
  });

  it('is named by the local date', () => {
    expect(temporaryAlbumTitle(day)).toBe('2027-12-04');
  });

  it('creates the event and the day album the first time', async () => {
    expect(await ensureTemporaryAlbum('owner', day)).toEqual({
      eventId: 'new-event', albumId: 'new-album', title: '2027-12-04', eventSlug: 'temporary', albumSlug: '2027-12-04',
    });
    expect(createEvent).toHaveBeenCalledWith({ ownerId: 'owner', title: 'TEMPORARY', slug: 'temporary' });
    expect(createAlbum).toHaveBeenCalledWith({ eventId: 'new-event', title: '2027-12-04', slug: '2027-12-04' });
  });

  it('adds to the same event and album later that day, only among the owner\'s own', async () => {
    tables.events = [{ id: 'e1', slug: 'temporary' }];
    tables.albums = [{ id: 'a1', slug: '2027-12-04-2' }];
    expect(await ensureTemporaryAlbum('owner', day)).toEqual({
      eventId: 'e1', albumId: 'a1', title: '2027-12-04', eventSlug: 'temporary', albumSlug: '2027-12-04-2',
    });
    expect(createEvent).not.toHaveBeenCalled();
    expect(createAlbum).not.toHaveBeenCalled();
    expect(filters).toContainEqual(['events', 'owner_id', 'owner']);
    expect(filters).toContainEqual(['albums', 'event_id', 'e1']);
  });
});
