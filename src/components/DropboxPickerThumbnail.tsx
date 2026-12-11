import { useEffect, useRef, useState } from 'react';
import StereoThumbnail from '@/components/StereoThumbnail';
import { fetchDropboxThumbnailBlob, type GalleryPhoto } from '@/services/galleryService';
import type { AlbumRecord } from '@/types/database';

/**
 * A tile for a photo in a Live Dropbox folder, in the cover pickers.
 *
 * Folder listings carry names only (no address to show), so each tile fetches
 * its Dropbox thumbnail itself - the same cached one the album grid shows
 * (same `modified`, same cache entry) - once it scrolls into view, and a few
 * at a time: an event picker can list hundreds of photos.
 */
const MAX_LOADING = 6;
let loading = 0;
const waiting: Array<() => void> = [];

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (loading >= MAX_LOADING) await new Promise<void>((resolve) => waiting.push(resolve));
  loading += 1;
  try {
    return await task();
  } finally {
    loading -= 1;
    waiting.shift()?.();
  }
}

interface DropboxPickerThumbnailProps {
  photo: GalleryPhoto;
  folderUrl: string | null | undefined;
  album?: AlbumRecord | null;
}

export default function DropboxPickerThumbnail({ photo, folderUrl, album }: DropboxPickerThumbnailProps) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !folderUrl) return;
    let cancelled = false;
    let created: string | null = null;
    setUrl(null);
    setFailed(false);
    limited(() =>
      cancelled
        ? Promise.resolve(null)
        : fetchDropboxThumbnailBlob({ folderUrl, fileName: photo.alt, modified: photo.created_at ?? undefined }),
    ).then(
      (blob) => {
        if (cancelled || !blob) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      },
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [visible, folderUrl, photo.alt, photo.created_at]);

  return (
    <div ref={box} className="h-full w-full">
      <StereoThumbnail photo={{ ...photo, src: url ?? '', thumbSrc: undefined, thumbPending: !url && !failed }} album={album} />
    </div>
  );
}
