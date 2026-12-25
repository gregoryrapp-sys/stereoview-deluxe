import { supabase } from '@/lib/supabase';
import { createAlbum, createEvent } from '@/services/galleryService';

/** The standing event QuickView saves into, found again by this slug. */
export const TEMPORARY_EVENT_TITLE = 'TEMPORARY';
export const TEMPORARY_EVENT_SLUG = 'temporary';

/** An album per day, named by the photographer's own calendar date: 2026-12-15. */
export function temporaryAlbumTitle(date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export interface TemporaryAlbum {
  eventId: string;
  albumId: string;
  title: string;
}

/**
 * Today's album in the TEMPORARY event, creating either when missing. Both
 * start as any new event or album does (the event Private, the album Public
 * inside it), and are ordinary upload albums,
 * so photos can be copied or moved out of them later.
 */
export async function ensureTemporaryAlbum(ownerId: string, date = new Date()): Promise<TemporaryAlbum> {
  const title = temporaryAlbumTitle(date);

  const events = await supabase
    .from('events')
    .select('id')
    .eq('owner_id', ownerId)
    .eq('slug', TEMPORARY_EVENT_SLUG)
    .limit(1);
  if (events.error) throw events.error;
  const eventId =
    (events.data as { id: string }[])[0]?.id ??
    (await createEvent({ ownerId, title: TEMPORARY_EVENT_TITLE, slug: TEMPORARY_EVENT_SLUG })).id;

  const albums = await supabase
    .from('albums')
    .select('id')
    .eq('event_id', eventId)
    .eq('title', title)
    .eq('source_type', 'upload')
    .limit(1);
  if (albums.error) throw albums.error;
  const albumId = (albums.data as { id: string }[])[0]?.id ?? (await createAlbum({ eventId, title, slug: title })).id;

  return { eventId, albumId, title };
}
