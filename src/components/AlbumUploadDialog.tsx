import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ImagePlus, Loader2, Upload, X } from 'lucide-react';
import type { DragEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { uploadSbsPhoto, uploadSbsVideo } from '@/services/galleryService';
import { convertSpatialToSbs } from '@/lib/spatial/convertSpatial';
import { isHeifFile } from '@/lib/spatial/heifBoxes';
import { ACCEPTED_TYPES, isAcceptedFile, isVideoFile } from '@/lib/media';
import { inspectVideoFile, readFileRange, videoFileAdvice } from '@/lib/videoFileCheck';

/**
 * Guided upload flow for an album.
 *
 * This replaces an inline form that sat next to "Save Album" and shared nothing
 * with it. Selecting files and then clicking Save uploaded nothing and warned
 * about nothing - the selection was simply dropped. Owning the pending files
 * inside a modal makes that failure structurally impossible rather than something
 * to warn about, and it keeps the workflow contained without needing router-level
 * navigation blocking (which would mean migrating the app to a data router purely
 * to use useBlocker).
 */

/** `converting` is the spatial-HEIC step: both eyes are decoded into an SBS JPEG before upload. */
type UploadStatus = 'pending' | 'converting' | 'uploading' | 'done' | 'failed';

interface QueuedFile {
  id: string;
  file: File;
  status: UploadStatus;
  error?: string;
  /** Videos only: how much of the file has been sent, 0-100. */
  percent?: number;
  /** Videos only: export advice from the file's header; null when it streams well. */
  advice?: string | null;
}

type Step = 'select' | 'uploading' | 'summary';

/** Uploads run a few at a time; sequential was needlessly slow for large batches. */
const UPLOAD_CONCURRENCY = 3;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface AlbumUploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Omitted only with `prepareDestination`. */
  albumId?: string;
  albumTitle: string;
  eventId?: string;
  ownerId: string;
  /** Files already chosen elsewhere (QuickView), listed when the dialog opens. */
  initialFiles?: File[];
  /**
   * Finds or creates the album when the upload starts, so cancelling the
   * dialog leaves no empty album behind.
   */
  prepareDestination?: () => Promise<{ albumId: string; eventId: string }>;
  /** Called once after a run, with the files that made it, so the page can refresh. */
  onUploaded: (uploaded: File[]) => void;
}

export default function AlbumUploadDialog({
  open,
  onOpenChange,
  albumId: givenAlbumId,
  albumTitle,
  eventId: givenEventId,
  ownerId,
  initialFiles,
  prepareDestination,
  onUploaded,
}: AlbumUploadDialogProps) {
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [namePrefix, setNamePrefix] = useState('');
  const [step, setStep] = useState<Step>('select');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isUploading = step === 'uploading';

  const counts = useMemo(() => {
    const done = queue.filter((item) => item.status === 'done').length;
    const failed = queue.filter((item) => item.status === 'failed').length;
    return { done, failed, total: queue.length, settled: done + failed };
  }, [queue]);

  const totalBytes = useMemo(
    () => queue.reduce((sum, item) => sum + item.file.size, 0),
    [queue],
  );

  const reset = useCallback(() => {
    setQueue([]);
    setNamePrefix('');
    setStep('select');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  // Browser refresh/close during an active upload. In-app navigation is covered
  // by the dialog itself, which cannot be dismissed while uploading.
  useEffect(() => {
    if (!isUploading) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isUploading]);

  const [dragActive, setDragActive] = useState(false);

  const addFiles = (files: FileList | File[] | null) => {
    if (!files?.length) return;
    const added = Array.from(files).map((file) => ({
      id: `${file.name}:${file.size}:${file.lastModified}:${crypto.randomUUID()}`,
      file,
      status: 'pending' as const,
    }));
    setQueue((current) => [...current, ...added]);
    // A few kilobytes of each video's header: will it start quickly when streamed?
    for (const item of added) {
      if (!isVideoFile(item.file)) continue;
      void inspectVideoFile(readFileRange(item.file), item.file.size).then((facts) => {
        const advice = videoFileAdvice(facts);
        if (advice) setQueue((current) => current.map((q) => (q.id === item.id ? { ...q, advice } : q)));
      });
    }
  };

  // Files handed over by the opener, once per opening.
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  const initialFilesRef = useRef(initialFiles);
  initialFilesRef.current = initialFiles;
  useEffect(() => {
    if (open) addFilesRef.current(initialFilesRef.current ?? null);
  }, [open]);

  // Drag and drop onto the dialog. A drop anywhere else in the window would
  // make the browser open the image and leave the app, so while files can
  // be chosen the whole window swallows drags; only the zone accepts them.
  useEffect(() => {
    if (!open || step !== 'select') return;
    const swallow = (event: globalThis.DragEvent) => {
      event.preventDefault();
    };
    window.addEventListener('dragover', swallow);
    window.addEventListener('drop', swallow);
    return () => {
      window.removeEventListener('dragover', swallow);
      window.removeEventListener('drop', swallow);
    };
  }, [open, step]);

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    // Leaving for a child element also fires dragleave; only react to leaving the zone.
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const dropped = Array.from(event.dataTransfer.files ?? []);
    const accepted = dropped.filter(isAcceptedFile);
    addFiles(accepted);
    if (accepted.length < dropped.length) {
      const skipped = dropped.length - accepted.length;
      toast({
        title: `${skipped} ${skipped === 1 ? 'file' : 'files'} skipped`,
        description: 'Only JPG, PNG, WebP and HEIC images and MP4/MOV videos can be uploaded.',
      });
    }
  };

  const removeFile = (id: string) => {
    setQueue((current) => current.filter((item) => item.id !== id));
  };

  const setStatus = (id: string, status: UploadStatus, error?: string) => {
    setQueue((current) =>
      current.map((item) => (item.id === id ? { ...item, status, error } : item)),
    );
  };

  /** Re-renders only when the whole percentage changes, not on every progress event. */
  const setPercent = (id: string, fraction: number) => {
    const percent = Math.floor(fraction * 100);
    setQueue((current) =>
      current.some((item) => item.id === id && item.percent !== percent)
        ? current.map((item) => (item.id === id ? { ...item, percent } : item))
        : current,
    );
  };

  const startUpload = async () => {
    if (queue.length === 0) return;
    setStep('uploading');

    let albumId = givenAlbumId;
    let eventId = givenEventId;
    if (prepareDestination) {
      try {
        ({ albumId, eventId } = await prepareDestination());
      } catch (error) {
        setStep('select');
        toast({
          title: 'Could not create the album',
          description: error instanceof Error ? error.message : (error as { message?: string })?.message ?? 'Please try again.',
          variant: 'destructive',
        });
        return;
      }
    }
    if (!albumId || !eventId) {
      setStep('select');
      return;
    }
    const uploaded: File[] = [];

    // Snapshot the order now so the index used for prefix naming is stable even
    // though queue state is being mutated as uploads settle.
    const batch = queue.map((item, index) => ({ item, index }));
    let cursor = 0;

    const worker = async () => {
      while (cursor < batch.length) {
        const { item, index } = batch[cursor++];
        try {
          // A spatial HEIC becomes an ordinary side-by-side JPEG first; from
          // here on nothing downstream knows it was ever anything else.
          let file = item.file;
          if (isHeifFile(file)) {
            setStatus(item.id, 'converting');
            file = (await convertSpatialToSbs(file)).file;
          }
          setStatus(item.id, 'uploading');

          const alt = namePrefix ? `${namePrefix} ${index + 1}` : item.file.name.replace(/\.[^.]+$/, '');
          // Videos are stored as they are, with a progress readout: they run to
          // hundreds of megabytes.
          if (isVideoFile(file)) {
            await uploadSbsVideo({ albumId, eventId, ownerId, file, alt, onProgress: (fraction) => setPercent(item.id, fraction) });
          } else {
            await uploadSbsPhoto({ albumId, eventId, ownerId, file, alt });
          }
          uploaded.push(item.file);
          setStatus(item.id, 'done');
        } catch (error) {
          // One bad file must not abandon the rest of the batch. The old loop
          // threw on the first failure and left the album half uploaded with no
          // record of which files had made it.
          setStatus(item.id, 'failed', error instanceof Error ? error.message : 'Upload failed');
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_CONCURRENCY, batch.length) }, worker),
    );

    setStep('summary');
    onUploaded(uploaded);
  };

  const requestClose = (nextOpen: boolean) => {
    if (nextOpen) {
      onOpenChange(true);
      return;
    }
    if (isUploading) return;

    const hasUnsent = queue.some((item) => item.status === 'pending');
    // Files handed over by the opener are still there after closing.
    if (hasUnsent && !initialFiles && !window.confirm('Discard the selected photos without uploading?')) {
      return;
    }

    reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent
        className="max-w-lg"
        // Escape and outside clicks must not abandon an upload in flight.
        onEscapeKeyDown={(event) => isUploading && event.preventDefault()}
        onInteractOutside={(event) => isUploading && event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{initialFiles ? 'Save to album' : 'Upload photos and videos'}</DialogTitle>
          <DialogDescription>
            {initialFiles ? (
              <>These files are uploaded to {albumTitle}.</>
            ) : (
              <>
                Add side-by-side stereo images, Apple spatial photos (.HEIC) or side-by-side videos
                (MP4/MOV) to {albumTitle}. You can select several files at once.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {step === 'select' && (
          <div
            className={cn(
              'space-y-4 rounded-md border-2 border-dashed p-3 transition-colors',
              dragActive ? 'border-primary bg-primary/5' : 'border-transparent',
            )}
            onDragOver={handleDragOver}
            onDragEnter={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {!initialFiles && (
              <div className="space-y-2">
                <Label htmlFor="album-upload-files">Choose files</Label>
                <Input
                  id="album-upload-files"
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_TYPES}
                  multiple
                  onChange={(event) => {
                    addFiles(event.target.files);
                    // Allow re-picking the same file after removing it from the list.
                    event.target.value = '';
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  {dragActive ? 'Drop to add them to the list.' : 'Or drag photos and videos from your computer and drop them here.'}
                </p>
              </div>
            )}

            {queue.length > 0 && (
              <>
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium">
                    {queue.length} {queue.length === 1 ? 'file' : 'files'} ready
                  </span>
                  <span className="text-muted-foreground">{formatBytes(totalBytes)}</span>
                </div>

                <ScrollArea className="h-48 rounded-md border">
                  <ul className="divide-y">
                    {queue.map((item) => (
                      <li key={item.id} className="px-3 py-2 text-sm">
                        <div className="flex items-center gap-2">
                          <ImagePlus className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{item.file.name}</span>
                          {isHeifFile(item.file) && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                              Spatial
                            </span>
                          )}
                          {isVideoFile(item.file) && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                              Video
                            </span>
                          )}
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {formatBytes(item.file.size)}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeFile(item.id)}
                            aria-label={`Remove ${item.file.name}`}
                            className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                        {item.advice && (
                          <p className="mt-1 pl-6 text-xs text-amber-600 dark:text-amber-400">{item.advice}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                </ScrollArea>

                {queue.some((item) => isVideoFile(item.file)) && (
                  <p className="text-xs text-muted-foreground">
                    Videos are uploaded as they are, with no conversion. Large videos take a while;
                    keep this window open until they finish. If the connection drops, Retry (or
                    choosing the same file again) continues where it stopped.
                  </p>
                )}

                {queue.some((item) => isHeifFile(item.file)) && (
                  <p className="text-xs text-muted-foreground">
                    Spatial photos are opened in your browser, both eyes are placed side by side, and
                    the result is uploaded as a normal stereo JPEG. Nothing is sent anywhere for
                    conversion.
                  </p>
                )}

                <div className="space-y-2">
                  <Label htmlFor="album-upload-prefix">Name prefix (optional)</Label>
                  <Input
                    id="album-upload-prefix"
                    value={namePrefix}
                    placeholder="Leave blank to keep the original file names"
                    onChange={(event) => setNamePrefix(event.target.value)}
                  />
                </div>
              </>
            )}
          </div>
        )}

        {step === 'uploading' && (
          <div className="space-y-4">
            <Progress value={(counts.settled / Math.max(counts.total, 1)) * 100} />
            <p className="text-sm text-muted-foreground">
              Uploading {Math.min(counts.settled + 1, counts.total)} of {counts.total}. Leave
              this window open until it finishes.
            </p>
            <ScrollArea className="h-48 rounded-md border">
              <ul className="divide-y">
                {queue.map((item) => (
                  <li key={item.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                    {(item.status === 'uploading' || item.status === 'converting') && (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
                    )}
                    {item.status === 'done' && (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-green-500" />
                    )}
                    {item.status === 'failed' && (
                      <AlertCircle className="h-4 w-4 shrink-0 text-destructive" />
                    )}
                    {item.status === 'pending' && (
                      <ImagePlus className="h-4 w-4 shrink-0 text-muted-foreground/40" />
                    )}
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate',
                        item.status === 'pending' && 'text-muted-foreground',
                      )}
                    >
                      {item.file.name}
                    </span>
                    {item.status === 'converting' && (
                      <span className="shrink-0 text-xs text-muted-foreground">converting spatial photo</span>
                    )}
                    {item.status === 'uploading' && item.percent !== undefined && (
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{item.percent}%</span>
                    )}
                  </li>
                ))}
              </ul>
            </ScrollArea>
          </div>
        )}

        {step === 'summary' && (
          <div className="space-y-3">
            <p className="text-sm">
              {counts.done} of {counts.total} {counts.total === 1 ? 'file' : 'files'} uploaded.
            </p>
            {counts.failed > 0 && (
              <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                <p className="text-sm font-medium text-destructive">
                  {counts.failed} failed. The rest were uploaded successfully.
                </p>
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {queue
                    .filter((item) => item.status === 'failed')
                    .map((item) => (
                      <li key={item.id}>
                        <span className="font-medium">{item.file.name}</span> - {item.error}
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {step === 'select' && (
            <>
              <Button variant="ghost" onClick={() => requestClose(false)}>
                Cancel
              </Button>
              <Button onClick={startUpload} disabled={queue.length === 0} className="gap-2">
                <Upload className="h-4 w-4" />
                Upload {queue.length > 0 && `${queue.length} `}
                {queue.length === 1 ? 'file' : 'files'}
              </Button>
            </>
          )}

          {step === 'uploading' && (
            <Button disabled className="gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Uploading...
            </Button>
          )}

          {step === 'summary' && (
            <>
              {counts.failed > 0 && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    // Retry only what failed, keeping the successful uploads out of the way.
                    setQueue((current) =>
                      current
                        .filter((item) => item.status === 'failed')
                        .map((item) => ({ ...item, status: 'pending' as const, error: undefined })),
                    );
                    setStep('select');
                  }}
                >
                  Retry failed
                </Button>
              )}
              <Button
                onClick={() => {
                  reset();
                  onOpenChange(false);
                }}
              >
                Done
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
