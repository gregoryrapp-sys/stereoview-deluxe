import { useCallback, useEffect, useState } from 'react';

/**
 * The viewer's own Flip L/R for an album: exchanges the left and right
 * halves on top of the album's "camera writes right-eye first" setting.
 *
 * It belongs to this device, not the album: a visitor who sees an album the
 * wrong way round can fix it for themselves, and the choice is remembered
 * per album until flipped back. The photographer fixes it for everyone with
 * the album setting.
 */
const KEY_PREFIX = 'viewer-flip:';

function read(albumId: string | null): boolean {
  if (!albumId) return false;
  try {
    return localStorage.getItem(KEY_PREFIX + albumId) === '1';
  } catch {
    return false;
  }
}

function write(albumId: string, flipped: boolean) {
  try {
    if (flipped) localStorage.setItem(KEY_PREFIX + albumId, '1');
    else localStorage.removeItem(KEY_PREFIX + albumId);
  } catch {
    // Private mode: the flip lasts while the viewer stays open.
  }
}

export function useAlbumFlip(albumId: string | null) {
  const [flipped, setFlipped] = useState(() => read(albumId));
  useEffect(() => setFlipped(read(albumId)), [albumId]);

  const toggle = useCallback(() => {
    setFlipped((current) => {
      if (albumId) write(albumId, !current);
      return !current;
    });
  }, [albumId]);

  return { flipped, toggle };
}
