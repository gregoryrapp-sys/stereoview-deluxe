/**
 * The event and album last used as a Copy/Move destination, kept on this
 * device so the next Copy/Move opens with them already chosen.
 */
export interface LastPlacement {
  eventId: string | null;
  albumId: string | null;
}

const KEY = 'svd:last-placement';

export function readLastPlacement(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): LastPlacement | null {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<LastPlacement>;
    const eventId = typeof value.eventId === 'string' ? value.eventId : null;
    const albumId = typeof value.albumId === 'string' ? value.albumId : null;
    return eventId || albumId ? { eventId, albumId } : null;
  } catch {
    return null;
  }
}

export function writeLastPlacement(
  placement: LastPlacement,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(KEY, JSON.stringify(placement));
  } catch {
    // Private mode or full storage: the dialog simply starts empty next time.
  }
}
