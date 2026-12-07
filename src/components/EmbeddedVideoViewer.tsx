import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import type { EmbeddedVideoLink } from '../../supabase/functions/_shared/videoLinks';
import { videoLinkSiteName } from '../../supabase/functions/_shared/videoLinks';

interface EmbeddedVideoViewerProps {
  link: EmbeddedVideoLink;
  title: string;
  /** "2 / 9" */
  position?: string;
  onClose: () => void;
  onPrevious: () => void;
  onNext: () => void;
  hasPrevious: boolean;
  hasNext: boolean;
}

/**
 * A YouTube, Vimeo or Google Drive video, in that site's own player. Those
 * sites never hand out the video file, so our zoom, pan and eye split cannot
 * reach it: the side-by-side frame is shown whole, as the site plays it,
 * which a headset or free-viewing still fuses. The controls sit outside the
 * player so they keep working while it has the focus.
 */
export default function EmbeddedVideoViewer({
  link,
  title,
  position,
  onClose,
  onPrevious,
  onNext,
  hasPrevious,
  hasNext,
}: EmbeddedVideoViewerProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowLeft' && hasPrevious) onPrevious();
      else if (event.key === 'ArrowRight' && hasNext) onNext();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, onPrevious, onNext, hasPrevious, hasNext]);

  const site = videoLinkSiteName(link);
  const button =
    'flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/25 bg-white/10 text-white ' +
    'transition-colors hover:bg-white/20 disabled:opacity-30';

  return (
    <div className="flex h-full w-full flex-col bg-black text-white">
      <div className="flex items-center gap-2 px-[max(0.75rem,env(safe-area-inset-left))] py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{title}</p>
          <p className="text-xs text-white/60">
            {position && <span className="tabular-nums">{position} · </span>}
            Played by {site} · zoom is not available for {site} videos
          </p>
        </div>
        <a
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          className="hidden items-center gap-1.5 rounded-full border border-white/25 px-3 py-2 text-xs hover:bg-white/10 sm:flex"
        >
          <ExternalLink className="h-4 w-4" /> Open on {site}
        </a>
        <button onClick={onPrevious} disabled={!hasPrevious} className={button} aria-label="Previous">
          <ChevronLeft className="h-6 w-6" />
        </button>
        <button onClick={onNext} disabled={!hasNext} className={button} aria-label="Next">
          <ChevronRight className="h-6 w-6" />
        </button>
        <button onClick={onClose} className={button} aria-label="Close">
          <X className="h-6 w-6" />
        </button>
      </div>
      <iframe
        key={link.embedUrl}
        src={link.embedUrl}
        title={title}
        className="min-h-0 w-full flex-1 border-0"
        allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
      />
    </div>
  );
}
