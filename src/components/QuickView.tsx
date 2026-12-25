import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, FolderPlus, Glasses, ImagePlus, Loader2, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import AlbumUploadDialog from '@/components/AlbumUploadDialog';
import SmartViewer from '@/components/SmartViewer';
import StereoThumbnail from '@/components/StereoThumbnail';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from '@/hooks/use-toast';
import { usePhotoSort } from '@/hooks/usePhotoSort';
import { useViewerFullscreen } from '@/hooks/useViewerFullscreen';
import { deviceKind } from '@/lib/device';
import { exitPhotoFullscreen } from '@/lib/fullscreen';
import { makeSbsThumbnail, makeSbsVideoThumbnail } from '@/lib/makeThumbnail';
import { ACCEPTED_TYPES, isAcceptedFile, isVideoFile } from '@/lib/media';
import { isHeifFile } from '@/lib/spatial/heifBoxes';
import { convertSpatialToSbs } from '@/lib/spatial/convertSpatial';
import type { GalleryPhoto } from '@/services/galleryService';
import { ensureTemporaryAlbum, TEMPORARY_EVENT_TITLE, temporaryAlbumTitle, type TemporaryAlbum } from '@/services/temporaryAlbum';

/**
 * QuickView: look at side-by-side photos and videos straight from this
 * device, in the same viewer the albums use (zoom, pan, swipe, video
 * controls), without uploading anything.
 *
 * Meant for showing someone a picture just taken, or checking how a shot
 * looks before uploading it. The chosen files appear as a sortable grid; a
 * single file opens in the viewer at once. Closing QuickView only hides it:
 * the files stay until Clear or a page reload, so they need not be chosen
 * again. Files are opened as blob: URLs and split in memory only (never
 * written to the eye cache). Spatial HEICs are converted on the device, as
 * at upload.
 *
 * A signed-in photographer can save the set to today's album in the
 * TEMPORARY event, to organise later with Copy / Move.
 *
 * Pictures straight off a camera can be stored right-eye first, so the
 * viewer gets a Flip L/R control here; the choice is remembered on this
 * device for the next QuickView.
 *
 * The provider holds the file picker, the grid and the viewer; pages put a
 * <QuickViewButton /> in their own header, so it sits in the page rather
 * than floating over it.
 */

interface QuickViewApi {
  open: () => void;
  preparing: boolean;
}

const QuickViewContext = createContext<QuickViewApi | null>(null);

/** The QuickView button, for a page's header row. */
export function QuickViewButton({ className }: { className?: string }) {
  const api = useContext(QuickViewContext);
  if (!api) return null;
  return (
    <Button
      type="button"
      variant="secondary"
      className={className ?? 'gap-2'}
      onClick={api.open}
      disabled={api.preparing}
      title="View side-by-side photos and videos from this device without uploading them"
    >
      {api.preparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Glasses className="h-4 w-4" />}
      {api.preparing ? 'Opening...' : 'QuickView'}
    </Button>
  );
}

const FLIP_STORAGE_KEY = 'quickview-flip-eyes';

function readFlip(): boolean {
  try {
    return localStorage.getItem(FLIP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeFlip(flipped: boolean) {
  try {
    localStorage.setItem(FLIP_STORAGE_KEY, flipped ? '1' : '0');
  } catch {
    // Private mode: the choice lasts for this QuickView only.
  }
}

interface LocalItem {
  id: string;
  /** The same file chosen twice appears once. */
  key: string;
  /** The file as it would be uploaded: a spatial HEIC is already side by side. */
  file: File;
  /** blob: URL of `file`. */
  src: string;
  /** Small preview; null while it is being made or when it could not be. */
  thumbSrc: string | null;
  thumbFailed: boolean;
  alt: string;
  created_at: string;
  /** Carries the file name, so the viewer can tell a video by its extension. */
  storagePath: string;
  /** Already in the temporary album. */
  saved: boolean;
}

const fileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;

function releaseItems(items: LocalItem[]) {
  for (const item of items) {
    URL.revokeObjectURL(item.src);
    if (item.thumbSrc) URL.revokeObjectURL(item.thumbSrc);
  }
}

/** Which files work from where. Phones hide spatial photos from web pages. */
function FileNotes() {
  if (deviceKind() === 'desktop') {
    return (
      <>
        <p>Side-by-side photos (JPG, PNG, WebP), spatial photos (HEIC) and side-by-side videos (MP4, MOV).</p>
        <p className="mt-1">Spatial videos play in 2D. To see one in 3D, convert it to side-by-side first.</p>
      </>
    );
  }
  return (
    <ul className="space-y-1">
      <li><span className="font-medium text-foreground">Photo Library:</span> side-by-side photos and videos</li>
      <li><span className="font-medium text-foreground">Choose Files:</span> side-by-side photos and videos, and spatial photos (HEIC)</li>
      <li><span className="font-medium text-foreground">Google Drive:</span> side-by-side photos and videos, through Choose Files</li>
      <li>On iPhone, a spatial photo must first be saved from Photos with Share, then Save to Files.</li>
      <li>Long videos take a while to open: the phone copies the file first.</li>
      <li>Spatial videos play in 2D. To see one in 3D, convert it to side-by-side first.</li>
    </ul>
  );
}

export default function QuickViewProvider({ children }: { children: ReactNode }) {
  const { user, profile } = useAuth();
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [items, setItems] = useState<LocalItem[]>([]);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [sort, setSort] = useState('alt_asc');
  const [preparing, setPreparing] = useState(false);
  const [flipped, setFlipped] = useState(readFlip);
  const [saveOpen, setSaveOpen] = useState(false);
  const [savedTo, setSavedTo] = useState<TemporaryAlbum | null>(null);

  // The viewer reads left/right order from the photo's alignment, the same
  // field an album's "camera writes right-eye first" setting fills.
  const photos = useMemo(
    () =>
      items.map((item) => ({
        id: item.id,
        src: item.src,
        thumbSrc: item.thumbSrc ?? undefined,
        alt: item.alt,
        created_at: item.created_at,
        storagePath: item.storagePath,
        alignment: { dx: 0, dy: 0, swapped: flipped },
      })) as unknown as GalleryPhoto[],
    [items, flipped],
  );
  const sorted = usePhotoSort(photos, sort);
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const index = viewingId ? sorted.findIndex((photo) => photo.id === viewingId) : -1;
  const isViewing = isOpen && index >= 0;

  // Back to the grid at once; the fullscreen exit is not awaited, so it cannot stall the X.
  const closeViewer = useCallback(() => {
    void exitPhotoFullscreen();
    setViewingId(null);
  }, []);
  useViewerFullscreen(isViewing, containerRef, closeViewer);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => () => releaseItems(itemsRef.current), []);

  // Signing out (or into another account) must not leave a "saved" mark or
  // a link to the previous account's album.
  useEffect(() => {
    setSavedTo(null);
    setItems((current) => (current.some((item) => item.saved) ? current.map((item) => ({ ...item, saved: false })) : current));
  }, [user?.id]);

  // Previews one at a time: each decodes a full original, which a phone
  // cannot do for a whole set at once. None while a video is open: a second
  // decoder beside it slows its start.
  const videoOpen = isViewing && isVideoFile(itemById.get(sorted[index].id)!.file);
  const nextWithoutThumb = items.find((item) => !item.thumbSrc && !item.thumbFailed)?.id;
  useEffect(() => {
    if (!nextWithoutThumb || videoOpen) return;
    const item = itemsRef.current.find((candidate) => candidate.id === nextWithoutThumb);
    if (!item) return;
    void (isVideoFile(item.file) ? makeSbsVideoThumbnail(item.file, { detectFlat: true }) : makeSbsThumbnail(item.file)).then(
      (thumb) => {
        // Cleared while it was being made.
        if (!itemsRef.current.some((candidate) => candidate.id === item.id)) return;
        const thumbSrc = URL.createObjectURL(thumb.blob);
        setItems((current) => current.map((c) => (c.id === item.id ? { ...c, thumbSrc } : c)));
      },
      (error) => {
        console.warn('QuickView preview failed', item.alt, error);
        setItems((current) => current.map((c) => (c.id === item.id ? { ...c, thumbFailed: true } : c)));
      },
    );
  }, [nextWithoutThumb, videoOpen]);

  // The page behind must not scroll, and Escape closes the grid.
  const gridActive = isOpen && !isViewing && !saveOpen;
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isOpen]);
  useEffect(() => {
    if (!gridActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setIsOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [gridActive]);

  const openFiles = async (files: FileList | null) => {
    const picked = Array.from(files ?? []);
    if (inputRef.current) inputRef.current.value = '';
    const accepted = picked.filter(isAcceptedFile);
    if (accepted.length === 0) {
      if (picked.length > 0) {
        toast({ title: 'Nothing to show', description: 'Choose side-by-side photos, spatial HEICs or videos (MP4/MOV).' });
      }
      return;
    }

    setPreparing(true);
    const seen = new Set(itemsRef.current.map((item) => item.key));
    const next: LocalItem[] = [];
    let failed = 0;
    for (const original of accepted) {
      const key = fileKey(original);
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        // A spatial HEIC becomes a side-by-side JPEG on the device, as at upload.
        const file = isHeifFile(original) ? (await convertSpatialToSbs(original)).file : original;
        const name = isHeifFile(original) ? original.name.replace(/\.hei[cf]$/i, '.jpg') : original.name;
        const id = `quickview:${crypto.randomUUID()}`;
        next.push({
          id,
          key,
          file,
          src: URL.createObjectURL(file),
          thumbSrc: null,
          thumbFailed: false,
          alt: original.name,
          created_at: new Date(original.lastModified).toISOString(),
          storagePath: `${id}/${name}`,
          saved: false,
        });
      } catch (error) {
        failed += 1;
        console.warn('QuickView could not open', original.name, error);
      }
    }
    setPreparing(false);

    if (failed > 0) {
      toast({
        title: `${failed} ${failed === 1 ? 'file' : 'files'} could not be opened`,
        description: 'Spatial HEICs need the original file (choose it through Files on iPhone).',
      });
    }
    if (next.length === 0) return;
    // One photo to show someone: straight into the viewer. A set: the grid.
    const onlyOne = itemsRef.current.length === 0 && next.length === 1;
    setItems((current) => [...current, ...next]);
    setIsOpen(true);
    if (onlyOne) setViewingId(next[0].id);
  };

  const pick = useCallback(() => inputRef.current?.click(), []);

  // With nothing chosen yet, the file picker opens over the (empty) grid,
  // so there is no extra step, and cancelling it shows which files work.
  const open = useCallback(() => {
    setIsOpen(true);
    if (itemsRef.current.length === 0) pick();
  }, [pick]);

  const clear = () => {
    releaseItems(itemsRef.current);
    setItems([]);
    setSavedTo(null);
  };

  const toggleFlip = () => {
    setFlipped((current) => {
      writeFlip(!current);
      return !current;
    });
  };

  // Photos only: videos are far too large to keep in a temporary album.
  const savable = items.filter((item) => !isVideoFile(item.file));
  // In the order on screen, so a name prefix numbers them the same way.
  const unsaved = sorted
    .map((photo) => itemById.get(photo.id))
    .filter((item): item is LocalItem => !!item && !item.saved && !isVideoFile(item.file));
  const api = useMemo(() => ({ open, preparing }), [open, preparing]);

  return (
    <QuickViewContext.Provider value={api}>
      {children}
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_TYPES}
        multiple
        className="hidden"
        aria-label="QuickView files"
        onChange={(event) => void openFiles(event.target.files)}
      />

      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="QuickView"
          className="fixed inset-0 z-40 overflow-y-auto overscroll-contain bg-background px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))]"
        >
          <div className="mx-auto max-w-6xl space-y-4">
            <header className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-2xl font-light tracking-wide">QuickView</h2>
                <p className="text-sm text-muted-foreground">
                  {items.length > 0 ? `${items.length} ${items.length === 1 ? 'file' : 'files'} from this device` : 'Photos and videos from this device'}
                </p>
              </div>
              <Button ref={closeRef} className="gap-2" onClick={() => setIsOpen(false)}>
                <X className="h-4 w-4" />
                Close
              </Button>
            </header>

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" className="gap-2" onClick={pick} disabled={preparing}>
                {preparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                {preparing ? 'Opening...' : items.length > 0 ? 'Add files' : 'Choose files'}
              </Button>
              {user && savable.length > 0 && (
                <Button variant="secondary" className="gap-2" onClick={() => setSaveOpen(true)} disabled={preparing || unsaved.length === 0}>
                  {unsaved.length === 0 ? <Check className="h-4 w-4" /> : <FolderPlus className="h-4 w-4" />}
                  {unsaved.length === 0 ? 'Saved' : savable.length < items.length ? 'Save photos to temporary album' : 'Save to temporary album'}
                </Button>
              )}
              {items.length > 0 && (
                <Button variant="ghost" className="gap-2" onClick={clear} disabled={preparing}>
                  <Trash2 className="h-4 w-4" />
                  Clear
                </Button>
              )}
            </div>

            {savedTo && items.some((item) => item.saved) && (
              <p className="text-sm text-muted-foreground">
                Saved to {TEMPORARY_EVENT_TITLE} / {savedTo.title}.{' '}
                <Link
                  // The album itself, as visitors see it; Manage is one click from there.
                  to={
                    profile?.slug
                      ? `/${profile.slug}/${savedTo.eventSlug}/${savedTo.albumSlug}`
                      : `/manage/events/${savedTo.eventId}/albums/${savedTo.albumId}`
                  }
                  onClick={() => setIsOpen(false)}
                  className="text-foreground underline underline-offset-2"
                >
                  Open album
                </Link>
              </p>
            )}

            {items.length === 0 ? (
              <div className="rounded-md border border-border p-6 text-sm text-muted-foreground">
                <FileNotes />
                <p className="mt-3">Nothing is uploaded.</p>
              </div>
            ) : (
              <>
                {items.length > 1 && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">Sort by</span>
                    <Select value={sort} onValueChange={setSort}>
                      <SelectTrigger className="w-[180px]" aria-label="Sort by">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="alt_asc">Name A-Z</SelectItem>
                        <SelectItem value="alt_desc">Name Z-A</SelectItem>
                        <SelectItem value="created_at_desc">Date New-Old</SelectItem>
                        <SelectItem value="created_at_asc">Date Old-New</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                  {sorted.map((photo) => {
                    const item = itemById.get(photo.id);
                    const pending = !item?.thumbSrc && !item?.thumbFailed;
                    return (
                      <button
                        key={photo.id}
                        type="button"
                        onClick={() => setViewingId(photo.id)}
                        className="group overflow-hidden rounded-lg bg-secondary text-left focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-background"
                      >
                        <span className="block aspect-square overflow-hidden">
                          {/* No original in the tile while its preview is on the way: dozens of them would swamp a phone. */}
                          <StereoThumbnail photo={pending ? { ...photo, src: '', thumbPending: true } : photo} />
                        </span>
                        <span className="flex items-center gap-1 p-1.5 text-[10px] leading-tight">
                          <span className="min-w-0 flex-1 truncate font-medium">{photo.alt}</span>
                          {item?.saved && <Check className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Saved to temporary album" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {user && (
        <AlbumUploadDialog
          open={saveOpen}
          onOpenChange={setSaveOpen}
          albumTitle={`${TEMPORARY_EVENT_TITLE} / ${temporaryAlbumTitle()}`}
          ownerId={user.id}
          initialFiles={unsaved.map((item) => item.file)}
          prepareDestination={async () => {
            const album = await ensureTemporaryAlbum(user.id);
            setSavedTo(album);
            return album;
          }}
          onUploaded={(uploaded) => {
            const done = new Set(uploaded);
            setItems((current) => current.map((item) => (done.has(item.file) ? { ...item, saved: true } : item)));
          }}
        />
      )}

      <div ref={containerRef} className={isViewing ? 'fixed inset-0 z-50 bg-black' : 'hidden'}>
        {isViewing && (
          <SmartViewer
            photo={sorted[index]}
            photos={sorted}
            photoIndex={index}
            album={null}
            onClose={closeViewer}
            onPrevious={() => index > 0 && setViewingId(sorted[index - 1].id)}
            onNext={() => index < sorted.length - 1 && setViewingId(sorted[index + 1].id)}
            hasPrevious={index > 0}
            hasNext={index < sorted.length - 1}
            local
            onFlipEyes={toggleFlip}
            eyesFlipped={flipped}
          />
        )}
      </div>
    </QuickViewContext.Provider>
  );
}
