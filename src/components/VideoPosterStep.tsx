import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { backfillPhotoThumbnail, fetchPhotosMissingThumbnails } from '@/services/galleryService';

/**
 * After an import: the videos left in Dropbox get their real posters, made
 * here from a frame about a second in (the import could only give them a
 * stand-in). Once saved, every visitor's grid loads them from the app, with
 * no Dropbox call; Dropbox is only reached when a video is opened.
 */
export default function VideoPosterStep({ albumId, onDone }: { albumId: string; onDone: () => void }) {
  const [state, setState] = useState<{ total: number; done: number; failed: number; finished: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const videos = (await fetchPhotosMissingThumbnails([albumId])).filter((photo) => photo.dropboxVideo);
      if (cancelled || videos.length === 0) return;
      let done = 0;
      let failed = 0;
      setState({ total: videos.length, done, failed, finished: false });
      for (const photo of videos) {
        if (cancelled) return;
        try {
          await backfillPhotoThumbnail(photo);
          done += 1;
        } catch (error) {
          failed += 1;
          console.warn('Video poster could not be made:', photo.dropboxVideo?.fileName, error);
        }
        if (!cancelled) setState({ total: videos.length, done, failed, finished: false });
      }
      if (!cancelled) {
        setState({ total: videos.length, done, failed, finished: true });
        if (done > 0) onDone();
      }
    })().catch((error) => console.warn('Video posters skipped:', error));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [albumId]);

  if (!state) return null;
  return (
    <p className="flex items-center gap-2 text-sm" aria-live="polite">
      {state.finished ? (
        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
      ) : (
        <Loader2 className="h-4 w-4 animate-spin" />
      )}
      {state.finished
        ? `Video thumbnails ready (${state.done} of ${state.total})${state.failed ? `; ${state.failed} kept a stand-in and will be retried on the next Sync` : ''}.`
        : `Making video thumbnails ${state.done + state.failed} / ${state.total}… Keep this window open.`}
    </p>
  );
}
