import { useState } from 'react';
import { AlertCircle, CheckCircle2, Link2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { addVideoLink, albumVideoLinks } from '@/services/galleryService';
import { makeVideoLinkPoster } from '@/lib/videoLinkPoster';
import {
  isEmbeddedVideoLink,
  parseVideoLink,
  videoLinkSiteName,
} from '../../supabase/functions/_shared/videoLinks';

interface AddVideoLinksDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  albumId: string;
  eventId: string;
  ownerId: string;
  onAdded: () => void;
}

type LineStatus = 'pending' | 'working' | 'done' | 'skipped' | 'failed';

interface Line {
  url: string;
  status: LineStatus;
  note: string;
}

/** One address per line; blank lines and repeats dropped. */
function linesOf(text: string): string[] {
  return [...new Set(text.split(/\s+/).map((line) => line.trim()).filter(Boolean))];
}

/**
 * Adds videos that play from links: a video file on any https host, a
 * Dropbox file link, YouTube, Vimeo or Google Drive. Each becomes an album
 * item with a poster; the video itself stays where it is.
 */
export default function AddVideoLinksDialog({ open, onOpenChange, albumId, eventId, ownerId, onAdded }: AddVideoLinksDialogProps) {
  const [text, setText] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [running, setRunning] = useState(false);

  const set = (index: number, patch: Partial<Line>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));

  const add = async () => {
    const urls = linesOf(text);
    if (urls.length === 0) return;
    setLines(urls.map((url) => ({ url, status: 'pending', note: '' })));
    setRunning(true);
    let added = 0;
    let existing = new Set<string>();
    try {
      existing = await albumVideoLinks(albumId);
    } catch {
      // Duplicates are a nuisance, not a failure: carry on without the check.
    }
    for (const [index, url] of urls.entries()) {
      const link = parseVideoLink(url);
      if ('error' in link) {
        set(index, { status: 'failed', note: link.error });
        continue;
      }
      if (existing.has(link.url)) {
        set(index, { status: 'skipped', note: 'Already in this album' });
        continue;
      }
      set(index, { status: 'working', note: 'Making the thumbnail…' });
      try {
        const poster = await makeVideoLinkPoster(link);
        await addVideoLink({ albumId, eventId, ownerId, url: link.url, title: poster.title, poster: poster.blob });
        existing.add(link.url);
        added += 1;
        set(index, {
          status: 'done',
          note: isEmbeddedVideoLink(link)
            ? `${poster.title} · plays in ${videoLinkSiteName(link)}'s player (no zoom)`
            : `${poster.title} · plays here with zoom`,
        });
      } catch (error) {
        set(index, { status: 'failed', note: error instanceof Error ? error.message : 'Could not add this link' });
      }
    }
    setRunning(false);
    if (added > 0) {
      setText('');
      onAdded();
    }
  };

  const close = (next: boolean) => {
    if (running) return;
    if (!next) setLines([]);
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="h-5 w-5" /> Add video links
          </DialogTitle>
          <DialogDescription>
            Paste links to side-by-side videos, one per line. The videos stay where they are; only a
            thumbnail is stored.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor="video-links">Links</Label>
          <Textarea
            id="video-links"
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={5}
            disabled={running}
            placeholder={'https://www.dropbox.com/scl/fi/…/concert.mp4?rlkey=…&dl=0\nhttps://www.youtube.com/watch?v=…\nhttps://example.com/videos/clip.mp4'}
            className="font-mono text-xs"
          />
          <ul className="space-y-1 text-xs text-muted-foreground">
            <li>
              <strong className="font-medium text-foreground">Zoom, pan and 3D split:</strong> Dropbox file
              links (Share → Copy link) and direct links to .mp4 / .mov files on any website.
            </li>
            <li>
              <strong className="font-medium text-foreground">Shown whole, in the site’s player:</strong>{' '}
              YouTube, Vimeo and Google Drive. These sites do not hand out the video file, so zoom is not
              possible.
            </li>
          </ul>
        </div>

        {lines.length > 0 && (
          <ul className="max-h-48 space-y-1.5 overflow-y-auto rounded-md border p-2 text-xs" aria-live="polite">
            {lines.map((line) => (
              <li key={line.url} className="flex items-start gap-2">
                {line.status === 'working' && <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />}
                {line.status === 'done' && <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-green-600" />}
                {(line.status === 'failed' || line.status === 'skipped') && (
                  <AlertCircle
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${line.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                  />
                )}
                {line.status === 'pending' && <span className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono">{line.url}</span>
                  {line.note && (
                    <span className={line.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>{line.note}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => close(false)} disabled={running}>
            Close
          </Button>
          <Button onClick={add} disabled={running || linesOf(text).length === 0} className="gap-2">
            {running && <Loader2 className="h-4 w-4 animate-spin" />}
            Add {linesOf(text).length > 1 ? `${linesOf(text).length} videos` : 'video'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
