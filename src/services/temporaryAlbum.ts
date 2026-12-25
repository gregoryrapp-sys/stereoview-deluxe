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
  /** For the album's own page, /<photographer>/<eventSlug>/<albumSlug>. */
  eventSlug: string;
  albumSlug: string;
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
    .select('id, slug')
    .eq('owner_id', ownerId)
    .eq('slug', TEMPORARY_EVENT_SLUG)
    .limit(1);
  if (events.error) throw events.error;
  const event =
    (events.data as { id: string; slug: string }[])[0] ??
    (await createEvent({ ownerId, title: TEMPORARY_EVENT_TITLE, slug: TEMPORARY_EVENT_SLUG }));
  const eventId = event.id;

  const albums = await supabase
    .from('albums')
    .select('id, slug')
    .eq('event_id', eventId)
    .eq('title', title)
    .eq('source_type', 'upload')
    .limit(1);
  if (albums.error) throw albums.error;
  const album =
    (albums.data as { id: string; slug: string }[])[0] ?? (await createAlbum({ eventId, title, slug: title }));

  // A slug taken by another album gets a suffix, so return the real ones.
  return { eventId, albumId: album.id, title, eventSlug: event.slug, albumSlug: album.slug };
}
