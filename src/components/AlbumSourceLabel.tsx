import { Cloud, RefreshCw, Upload } from 'lucide-react';
import { ALBUM_SOURCE_LABEL, albumSourceKind, type AlbumSourceKind } from '@/lib/albumSource';
import type { AlbumRecord } from '@/types/database';
import { cn } from '@/lib/utils';

const ICON: Record<AlbumSourceKind, typeof Cloud> = {
  upload: Upload,
  'dropbox-live': Cloud,
  'dropbox-sync': RefreshCw,
};

const COLOR: Record<AlbumSourceKind, string> = {
  upload: 'text-muted-foreground',
  'dropbox-live': 'text-sky-600 dark:text-sky-400',
  'dropbox-sync': 'text-violet-600 dark:text-violet-400',
};

/** "Dropbox Live" / "Dropbox Sync" / "Manual Upload" on an album card. */
export function AlbumSourceLabel({
  album,
  className,
}: {
  album: Pick<AlbumRecord, 'source_type'> & { import_state?: AlbumRecord['import_state'] };
  className?: string;
}) {
  const kind = albumSourceKind(album);
  const Icon = ICON[kind];
  return (
    <span className={cn('flex items-center gap-1.5 text-xs font-medium', COLOR[kind], className)}>
      <Icon className="h-3 w-3" />
      {ALBUM_SOURCE_LABEL[kind]}
    </span>
  );
}
