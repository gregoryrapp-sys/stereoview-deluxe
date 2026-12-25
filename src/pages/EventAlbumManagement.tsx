import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Check,
  AlertCircle,
  Copy,
  FolderInput,
  ArrowLeft,
  FolderOpen,
  ImagePlus,
  Link2,
  Pause,
  Images,
  Loader2,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { SectionPanel, SECTION_SAVE_BUTTON_CLASS } from '@/components/SectionPanel';
import { AlbumSourceLabel } from '@/components/AlbumSourceLabel';
import { useAuth } from '@/contexts/AuthContext';
import {
  createAlbum,
  createEvent,
  fetchDropboxThumbnailBlob,
  deleteAlbumWithPhotos,
  deleteEventWithPhotos,
  deletePhoto,
  fetchSoftDeletedPhotos,
  restorePhoto,
  type SoftDeletedPhoto,
  fetchGalleryData,
  copyPhotos,
  movePhotos,
  copyAlbum,
  moveAlbum,
  albumPlacementAllowed,
  GalleryData,
  GalleryPhoto,
  makeSlug,
  updateAlbum,
  updateEvent,
  updateProfilePresentation,
  getFileExtension,
} from '@/services/galleryService';
import type { AlbumRecord, EventRecord } from '@/types/database';
import StereoThumbnail from '@/components/StereoThumbnail';
import ThumbnailGrid from '@/components/ThumbnailGrid';
import { usePhotoSort } from '@/hooks/usePhotoSort';
import AlbumUploadDialog from '@/components/AlbumUploadDialog';
import AddVideoLinksDialog from '@/components/AddVideoLinksDialog';
import DropboxSyncDialog from '@/components/DropboxSyncDialog';
import { usePhotoPreparation } from '@/hooks/usePhotoPreparation';
import { albumHasUnsavedChanges, eventHasUnsavedChanges, profileHasUnsavedChanges, type ProfileSaved } from '@/lib/unsavedChanges';
import { dropboxFolderLinkProblem, isLiveDropboxAlbum } from '@/lib/albumSource';
import { isUnnamedNewAlbum, NEW_ALBUM_TITLE } from '@/lib/newAlbum';
import { albumCountsByFile } from '@/lib/photoFiles';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/hooks/use-toast';
import { ObjectCoverPickerDialog } from '@/components/ObjectCoverPickerDialog';

import { isPrivacyValid, type PendingPinChange, PrivacySettings } from '@/components/PrivacySettings';
import { readLastPlacement, writeLastPlacement } from '@/lib/lastPlacement';
import { byTitle, COLLECTION_SORT_OPTIONS, getCoverPhoto, resolveAlbumCover, resolveEventCover } from '@/lib/galleryUtils';
import { useDropboxCovers } from '@/hooks/useDropboxCovers';
import { useDropboxThumbnails } from '@/hooks/useDropboxThumbnails';
import { isVideoPath, isVideoPhoto } from '@/lib/media';
import { useDropboxListing } from '@/hooks/useDropboxListing';
import { PhotoCount, PhotoGridSkeleton } from '@/components/PhotoGridStatus';
import { reportDropboxRefresh } from '@/lib/dropboxRefresh';
import { albumAlignment } from '@/lib/stereoAlign/types';
import { AccountButton } from '@/components/AccountButton';

function CoverPreview({
  photo,
  icon,
  className,
}: {
  photo: GalleryPhoto | null;
  icon: React.ReactNode;
  className: string;
}) {
  return (
    <div className={`shrink-0 overflow-hidden rounded-md bg-secondary ${className}`}>
      {photo ? <StereoThumbnail photo={photo} /> : (
        <div className="flex h-full w-full items-center justify-center text-muted-foreground">{icon}</div>
      )}
    </div>
  );
}

function buildPublicUrl(profileSlug: string, eventSlug?: string, albumSlug?: string) {
  const parts = [window.location.origin, profileSlug, eventSlug, albumSlug].filter(Boolean);
  return parts.join('/');
}

/** In-app route for the public page of the same object; the home page until the profile has a slug. */
function buildPublicPath(profileSlug: string, eventSlug?: string, albumSlug?: string) {
  const parts = [profileSlug, eventSlug, albumSlug].filter(Boolean);
  return parts.length ? `/${parts.join('/')}` : '/';
}

export default function EventAlbumManagement() {
  const { eventId, albumId } = useParams();
  const { isAuthenticated, isAdmin, isLoading: isAuthLoading, profile, user, refreshProfile } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [galleryData, setGalleryData] = useState<GalleryData>({ events: [], albums: [], photos: [] });
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  /** Where the owner was heading when the unsaved-changes prompt opened. */
  const [pendingLeave, setPendingLeave] = useState<string | null>(null);
  const [isEventDialogOpen, setIsEventDialogOpen] = useState(false);
  // A just-created event: once opened, offer its first album.
  const [firstAlbumPromptEventId, setFirstAlbumPromptEventId] = useState<string | null>(null);
  const [coverPicker, setCoverPicker] = useState<'profile' | EventRecord | AlbumRecord | null>(null);
  const [deletingEvent, setDeletingEvent] = useState<EventRecord | null>(null);
  const [deletingAlbum, setDeletingAlbum] = useState<AlbumRecord | null>(null);
  // Copying or moving a whole album to another event.
  const [albumPlacement, setAlbumPlacement] = useState<{ album: AlbumRecord; mode: 'copy' | 'move' } | null>(null);
  const [albumPlacementEventId, setAlbumPlacementEventId] = useState('');
  const [deletingPhoto, setDeletingPhoto] = useState<(GalleryPhoto & { isDropbox?: boolean }) | null>(null);
  const [profileDisplayName, setProfileDisplayName] = useState('');
  const [profileSlug, setProfileSlug] = useState('');
  const [profileCoverPhotoId, setProfileCoverPhotoId] = useState<string | null>(null);
  const [profileDropboxCoverAlbumId, setProfileDropboxCoverAlbumId] = useState<string | null>(null);
  const [profileDropboxCoverImageName, setProfileDropboxCoverImageName] = useState<string | null>(null);
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventDescription, setNewEventDescription] = useState('');
  const [newEventSlug, setNewEventSlug] = useState('');
  // Tracks whether the user has edited the slug by hand. The previous code keyed
  // auto-population off the slug being empty, which stopped working after the very
  // first keystroke of the title - the slug was left stuck on a single letter.
  const [newEventSlugTouched, setNewEventSlugTouched] = useState(false);
  const [eventTitle, setEventTitle] = useState('');
  const [eventDescription, setEventDescription] = useState('');
  const [eventSlug, setEventSlug] = useState('');
  const [eventCoverPhotoId, setEventCoverPhotoId] = useState<string | null>(null);
  const [eventDropboxCoverAlbumId, setEventDropboxCoverAlbumId] = useState<string | null>(null);
  const [eventDropboxCoverImageName, setEventDropboxCoverImageName] = useState<string | null>(null);
  // Add Album creates the album at once and opens its settings with Name and
  // slug blank (see isUnnamedNewAlbum). Until it is saved with a name, the
  // slug follows the name unless edited by hand; an existing album's URL never
  // moves on rename.
  const [slugEditedFor, setSlugEditedFor] = useState<string | null>(null);
  const [albumSourceType, setAlbumSourceType] = useState<'upload' | 'dropbox'>('upload');
  const [albumTitle, setAlbumTitle] = useState('');
  const [albumDescription, setAlbumDescription] = useState('');
  const [albumSlug, setAlbumSlug] = useState('');
  const [albumCoverPhotoId, setAlbumCoverPhotoId] = useState<string | null>(null);
  const [albumDropboxCoverImageName, setAlbumDropboxCoverImageName] = useState<string | null>(null);
  const [albumDropboxUrl, setAlbumDropboxUrl] = useState('');
  const [isUploadDialogOpen, setIsUploadDialogOpen] = useState(false);
  const [isVideoLinksDialogOpen, setIsVideoLinksDialogOpen] = useState(false);
  // Thumbnail backfill for photos uploaded before thumbnails existed; scoped
  // to one album or to every upload album of an event.
  const [isSyncDialogOpen, setIsSyncDialogOpen] = useState(false);
  // The camera behind this album writes right-eye-first; photos without their
  // own setting are displayed with the halves exchanged.
  const [albumLrSwappedDefault, setAlbumLrSwappedDefault] = useState(false);
  // "Dropbox - LIVE" vs "Dropbox - Import" in Image Source. Both are a
  // Dropbox album; the choice only decides whether the Import button is
  // offered, so it is not saved and not part of the unsaved-changes check.
  const [dropboxModeChoice, setDropboxModeChoice] = useState<{ albumId: string; mode: 'live' | 'import' } | null>(null);
  // Photos a Dropbox sync removed; restorable from the album page.
  const [removedPhotos, setRemovedPhotos] = useState<SoftDeletedPhoto[]>([]);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<string[]>([]);
  const [managePhotoSort, setManagePhotoSort] = useState('alt_asc');
  const [isMovePhotosDialogOpen, setIsMovePhotosDialogOpen] = useState(false);
  /** The selection dialog either moves photos or also shows them in another album. */
  const [placementMode, setPlacementMode] = useState<'move' | 'copy'>('move');
  const [moveDestinationEventId, setMoveDestinationEventId] = useState<string | null>(null);
  const [moveDestinationAlbumId, setMoveDestinationAlbumId] = useState<string | null>(null);
  const shouldShowUploadRedirectNotice = searchParams.get('reason') === 'missing-destination';

  // Block browser refresh/close while an upload/save is in progress.
  // Internal React Router navigation is not blocked here because App uses
  // BrowserRouter (useBlocker requires a data router and would crash).
  // We keep page navigation enabled but disable action buttons via isSaving.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isSaving) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isSaving]);

  // Public / Share state declarations
  const [profileIsPublic, setProfileIsPublic] = useState(true);
  const [profilePassword, setProfilePassword] = useState('');
  const [eventIsPublic, setEventIsPublic] = useState(true);
  const [eventPassword, setEventPassword] = useState('');
  const [albumIsPublic, setAlbumIsPublic] = useState(true);
  const [albumPassword, setAlbumPassword] = useState('');
  const [profilePasswordDirty, setProfilePasswordDirty] = useState(false);
  const [eventPasswordDirty, setEventPasswordDirty] = useState(false);
  const [albumPasswordDirty, setAlbumPasswordDirty] = useState(false);
  // Listing is independent of access: an unlisted page is reachable only by its
  // link, whether or not it also asks for a PIN.
  const [profileIsListed, setProfileIsListed] = useState(true);
  const [eventIsListed, setEventIsListed] = useState(true);
  const [albumIsListed, setAlbumIsListed] = useState(true);

  const loadData = useCallback(() => {
    let cancelled = false;

    async function run() {
      setIsLoading(true);
      try {
        // Scoped to the signed-in photographer: RLS returns every public row to
        // any caller, so an unscoped read listed other photographers' public
        // events here as if they were editable. Admins keep the unscoped read.
        const data = await fetchGalleryData(isAdmin ? undefined : profile?.id);
        if (!cancelled) {
          setGalleryData(data);
        }
      } catch (error) {
        toast({
          title: 'Could not load gallery data',
          description: error instanceof Error ? error.message : 'Supabase data failed to load',
          variant: 'destructive',
        });
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    run();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, profile?.id]);

  useEffect(() => {
    if (!isAuthenticated || !profile) return;
    return loadData();
  }, [isAuthenticated, profile, loadData]);

  // Background preparation: a thumbnail for every photo that lacks one,
  // while the owner is here. Patches rows in place as they finish; one
  // refresh at the end picks up the signed thumbnail URLs the patch cannot mint.
  const preparation = usePhotoPreparation(galleryData.photos, galleryData.albums, {
    enabled: isAuthenticated && !!profile && !isLoading,
    onPrepared: (photoId, patch) =>
      setGalleryData((current) => ({
        ...current,
        photos: current.photos.map((p) => (p.id === photoId ? { ...p, ...patch } : p)),
      })),
  });
  const preparationWasActive = useRef(false);
  useEffect(() => {
    if (preparationWasActive.current && !preparation.active) loadData();
    preparationWasActive.current = preparation.active;
  }, [preparation.active, loadData]);

  useEffect(() => {
    if (!profile) return;
    setProfileDisplayName(profile.display_name ?? '');
    setProfileSlug(profile.slug ?? '');
    setProfileCoverPhotoId(profile.cover_photo_id ?? null);
    setProfileDropboxCoverAlbumId((profile as any).dropbox_cover_album_id ?? null);
    setProfileDropboxCoverImageName((profile as any).dropbox_cover_image_name ?? null);
    setProfileIsPublic(profile.is_public ?? true);
    setProfileIsListed(profile.is_listed ?? true);
    setProfilePasswordDirty(false);
  }, [profile]);

  const handleProfilePasswordChange = (password: string | null) => {
    setProfilePasswordDirty(true);
    setProfilePassword(password ?? '');
  };

  const handleEventPasswordChange = (password: string | null) => {
    setEventPasswordDirty(true);
    setEventPassword(password ?? '');
  };

  const handleAlbumPasswordChange = (password: string | null) => {
    setAlbumPasswordDirty(true);
    setAlbumPassword(password ?? '');
  };
  
  const handleCoverSelect = (photo: (GalleryPhoto & { isDropbox?: boolean }) | null) => {
    if (!coverPicker) return;

    if (coverPicker === 'profile') {
      if (photo === null) {
        setProfileCoverPhotoId(null);
        setProfileDropboxCoverAlbumId(null);
        setProfileDropboxCoverImageName(null);
      } else if (photo.isDropbox && photo.albumId) {
        setProfileDropboxCoverImageName(photo.alt); // photo.alt is the filename
        setProfileDropboxCoverAlbumId(photo.albumId);
        setProfileCoverPhotoId(null);
      } else {
        setProfileCoverPhotoId(photo.id);
        setProfileDropboxCoverAlbumId(null);
        setProfileDropboxCoverImageName(null);
      }
      toast({ title: 'Cover photo selected.', description: 'Remember to save the photographer page to apply the change.' });
    } else if ('owner_id' in coverPicker) {
      // Event
      if (photo === null) {
        setEventCoverPhotoId(null);
        setEventDropboxCoverAlbumId(null);
        setEventDropboxCoverImageName(null);
      } else if (photo.isDropbox && photo.albumId) {
        setEventDropboxCoverImageName(photo.alt); // photo.alt is the filename
        setEventDropboxCoverAlbumId(photo.albumId);
        setEventCoverPhotoId(null);
      } else {
        setEventCoverPhotoId(photo.id);
        setEventDropboxCoverAlbumId(null);
        setEventDropboxCoverImageName(null);
      }
      toast({ title: 'Cover photo selected.', description: 'Remember to save the event to apply the change.' });
    } else {
      // Album
      if (photo === null) {
        setAlbumCoverPhotoId(null);
        setAlbumDropboxCoverImageName(null);
      } else {
        handleSetAlbumCover(photo);
      }
    }
    setCoverPicker(null);
  };

  const { currentCoverPhotoId, currentDropboxCoverName } = useMemo(() => {
    if (!coverPicker) return { currentCoverPhotoId: null, currentDropboxCoverName: null };
    if (coverPicker === 'profile') {
      return { currentCoverPhotoId: profileCoverPhotoId, currentDropboxCoverName: profileDropboxCoverImageName };
    }
    if ('owner_id' in coverPicker) {
      // Event
      return { currentCoverPhotoId: eventCoverPhotoId, currentDropboxCoverName: eventDropboxCoverImageName };
    }
    // Album
    return { currentCoverPhotoId: albumCoverPhotoId, currentDropboxCoverName: albumDropboxCoverImageName };
  }, [
    coverPicker,
    profileCoverPhotoId,
    profileDropboxCoverImageName, eventCoverPhotoId, eventDropboxCoverImageName,
    albumCoverPhotoId, albumDropboxCoverImageName,
  ]);

  const selectedEvent = useMemo(
    () => galleryData.events.find((event) => event.id === eventId) ?? null,
    [eventId, galleryData.events],
  );

  const eventAlbums = useMemo(
    () => galleryData.albums.filter((album) => album.event_id === eventId),
    [eventId, galleryData.albums],
  );

  const { dropboxCoverUrls, setDropboxCoverUrls, trackObjectUrl } = useDropboxCovers(galleryData.events, galleryData.albums, eventAlbums);

  useEffect(() => {
    if (!eventDropboxCoverAlbumId || !eventDropboxCoverImageName) return;
    const album = galleryData.albums.find((a) => a.id === eventDropboxCoverAlbumId);
    if (!album || !album.dropbox_folder_url) return;

    const coverKey = `event-cover:${eventDropboxCoverAlbumId}:${eventDropboxCoverImageName}`;
    if (dropboxCoverUrls[coverKey]) return;

    const fetchCover = async () => {
      try {
        const blob = await fetchDropboxThumbnailBlob({ folderUrl: album.dropbox_folder_url!, fileName: eventDropboxCoverImageName });
        const src = trackObjectUrl(URL.createObjectURL(blob));
        setDropboxCoverUrls((prev) => ({ ...prev, [coverKey]: { src, name: eventDropboxCoverImageName } }));
      } catch (error) {
        console.error("Failed to fetch event's dropbox cover", error);
      }
    };
    fetchCover();
  }, [eventDropboxCoverAlbumId, eventDropboxCoverImageName, galleryData.albums, dropboxCoverUrls, setDropboxCoverUrls]);

  useEffect(() => {
    if (!profileDropboxCoverAlbumId || !profileDropboxCoverImageName) return;
    const album = galleryData.albums.find((a) => a.id === profileDropboxCoverAlbumId);
    if (!album || !album.dropbox_folder_url) return;

    const coverKey = `profile-cover:${profileDropboxCoverAlbumId}:${profileDropboxCoverImageName}`;
    if (dropboxCoverUrls[coverKey]) return;

    const fetchCover = async () => {
      try {
        const blob = await fetchDropboxThumbnailBlob({ folderUrl: album.dropbox_folder_url!, fileName: profileDropboxCoverImageName });
        const src = trackObjectUrl(URL.createObjectURL(blob));
        setDropboxCoverUrls((prev) => ({ ...prev, [coverKey]: { src, name: profileDropboxCoverImageName } }));
      } catch (error) {
        console.error("Failed to fetch profile's dropbox cover", error);
      }
    };
    fetchCover();
  }, [profileDropboxCoverAlbumId, profileDropboxCoverImageName, galleryData.albums, dropboxCoverUrls, setDropboxCoverUrls]);

  const selectedAlbum = useMemo(
    () => galleryData.albums.find((album) => album.id === albumId) ?? null,
    [albumId, galleryData.albums],
  );

  const selectedAlbumEvent = useMemo(
    () => galleryData.events.find((event) => event.id === selectedAlbum?.event_id) ?? selectedEvent,
    [galleryData.events, selectedAlbum?.event_id, selectedEvent],
  );

  const photosByAlbum = useMemo(() => {
    return galleryData.photos.reduce<Record<string, GalleryPhoto[]>>((groups, photo) => {
      if (!photo.albumId) return groups;
      groups[photo.albumId] = [...(groups[photo.albumId] ?? []), photo];
      return groups;
    }, {});
  }, [galleryData.photos]);

  const photosByEvent = useMemo(() => {
    return galleryData.photos.reduce<Record<string, GalleryPhoto[]>>((groups, photo) => {
      if (!photo.eventId) return groups;
      groups[photo.eventId] = [...(groups[photo.eventId] ?? []), photo];
      return groups;
    }, {});
  }, [galleryData.photos]);

  const albumPhotos = selectedAlbum ? photosByAlbum[selectedAlbum.id] ?? [] : [];
  // One file can be shown in several albums (one row each); deleting a row
  // keeps the file while another album still shows it.
  const albumsPerFile = useMemo(() => albumCountsByFile(galleryData.photos), [galleryData.photos]);
  const albumUnnamed = !!selectedAlbum && isUnnamedNewAlbum(selectedAlbum);
  const slugFollowsTitle = albumUnnamed && slugEditedFor !== selectedAlbum?.id;
  // Photo source is chosen while the album is still empty: no uploaded photos,
  // and not a Dropbox folder that is linked or imported (a live Dropbox album
  // has no photo rows, so "no rows" alone would not mean empty).
  const canChangeAlbumSource =
    !!selectedAlbum &&
    albumPhotos.length === 0 &&
    (selectedAlbum.source_type !== 'dropbox' ||
      (!selectedAlbum.dropbox_folder_url && (selectedAlbum.import_state ?? 'live') === 'live'));
  // Live semantics: photos of an IMPORTED Dropbox album come from rows like
  // any upload album. The folder URL field and the Sync button key on
  // source_type instead.
  const isDropboxAlbum = isLiveDropboxAlbum(selectedAlbum);
  const albumImportState = selectedAlbum?.import_state ?? 'live';
  const dropboxMode: 'live' | 'import' =
    albumImportState !== 'live'
      ? 'import'
      : dropboxModeChoice && dropboxModeChoice.albumId === selectedAlbum?.id
        ? dropboxModeChoice.mode
        : 'live';
  const imageSource = albumSourceType === 'upload' ? 'upload' : dropboxMode === 'import' ? 'dropbox-import' : 'dropbox-live';
  // Once photos exist the source is fixed, except that a live Dropbox album
  // can still be imported (and an imported one can't go back to live).
  const linkedDropbox = selectedAlbum?.source_type === 'dropbox';
  const imageSourceDisabled = {
    upload: !canChangeAlbumSource,
    'dropbox-live': !canChangeAlbumSource && !(linkedDropbox && albumImportState === 'live'),
    'dropbox-import': !canChangeAlbumSource && !linkedDropbox,
  };
  const handleImageSourceChange = (value: string) => {
    if (value === 'upload') {
      setAlbumSourceType('upload');
      return;
    }
    setAlbumSourceType('dropbox');
    if (selectedAlbum) setDropboxModeChoice({ albumId: selectedAlbum.id, mode: value === 'dropbox-import' ? 'import' : 'live' });
  };
  const { files: dropboxPhotos, status: dropboxStatus, refresh: refreshDropbox, refreshing: isRefreshingDropbox } = useDropboxListing(
    isDropboxAlbum ? selectedAlbum?.dropbox_folder_url : null,
    (error) =>
      toast({ title: 'Could not load Dropbox photos', description: error.message, variant: 'destructive' }),
  );
  const isDropboxLoading = dropboxStatus === 'loading';
  const { urls: dropboxThumbs, failed: dropboxThumbsFailed, settled: dropboxThumbsSettled } = useDropboxThumbnails(
    isDropboxAlbum ? selectedAlbum?.dropbox_folder_url : null,
    dropboxPhotos,
    { posterAlbumId: selectedAlbum?.id },
  );

  const displayPhotos = useMemo(() => {
    if (isDropboxAlbum) {
      return dropboxPhotos.map((file) => ({
        id: file.id,
        // Cached thumbnail for the tile; the viewer loads the original by name.
        src: dropboxThumbs[file.id] ?? '',
        thumbSrc: dropboxThumbs[file.id],
        alt: file.name,
        isDropbox: true,
        albumId: selectedAlbum?.id,
        eventId: selectedAlbum?.event_id,
        storagePath: undefined,
        rightSrc: undefined,
        created_at: file.client_modified,
        extension: getFileExtension(file.name),
        thumbPending: !dropboxThumbs[file.id] && !dropboxThumbsFailed[file.id],
        // Videos stream from Dropbox in the viewer; the tile shows their poster.
        dropboxVideo: isVideoPath(file.name) ? { folderUrl: selectedAlbum!.dropbox_folder_url!, fileName: file.name } : undefined,
        // The album's saved "camera writes right-eye first" setting, as for stored photos.
        alignment: albumAlignment(!!selectedAlbum?.lr_swapped_default),
      }));
    }
    // Explicitly map properties to ensure type consistency and add isDropbox flag
    return albumPhotos.map((p) => ({
      ...p,
      isDropbox: false,
    }));
  }, [isDropboxAlbum, dropboxPhotos, dropboxThumbs, dropboxThumbsFailed, albumPhotos, selectedAlbum]);

  const sortedDisplayPhotos = usePhotoSort(displayPhotos as GalleryPhoto[], managePhotoSort);

  const profileCover = useMemo(() => {
    if (!profile) return null;

    if (profileDropboxCoverAlbumId && profileDropboxCoverImageName) {
      const coverKey = `profile-cover:${profileDropboxCoverAlbumId}:${profileDropboxCoverImageName}`;
      const coverInfo = dropboxCoverUrls[coverKey];
      if (coverInfo) {
        return {
          id: coverKey,
          src: coverInfo.src,
          alt: coverInfo.name,
          albumId: profileDropboxCoverAlbumId,
        } as GalleryPhoto;
      }
      // A dropbox cover is selected, but the URL is not yet fetched.
      // Return null to avoid showing the wrong (fallback) image.
      return null;
    }

    // If no dropbox cover is selected, check for an uploaded one.
    // This handles both an explicit selection (ID is set) and "automatic" (ID is null),
    // where getCoverPhoto will fall back to the first photo in the list.
    // The initial state from the DB is loaded into these state variables, so this is safe.
    return getCoverPhoto(galleryData.photos, profileCoverPhotoId);
  }, [profile, profileCoverPhotoId, profileDropboxCoverAlbumId, profileDropboxCoverImageName, galleryData.photos, dropboxCoverUrls]);

  const profileCoverAlbum = useMemo(() => profileCover?.albumId ? galleryData.albums.find((a) => a.id === profileCover.albumId) ?? null : null, [profileCover, galleryData.albums]);
  const eventCover = useMemo(() => {
    if (!selectedEvent) return null;

    if (eventDropboxCoverAlbumId && eventDropboxCoverImageName) {
      const coverKey = `event-cover:${eventDropboxCoverAlbumId}:${eventDropboxCoverImageName}`;
      const coverInfo = dropboxCoverUrls[coverKey];
      if (coverInfo) {
        return {
          id: coverKey,
          src: coverInfo.src,
          alt: coverInfo.name,
          eventId: selectedEvent.id,
          albumId: eventDropboxCoverAlbumId,
        } as GalleryPhoto;
      }
      // A dropbox cover is selected, but the URL is not yet fetched.
      // Return null to avoid showing the wrong (fallback) image.
      return null;
    }

    // If no dropbox cover is selected, check for an uploaded one, or "automatic".
    const eventPhotos = photosByEvent[selectedEvent.id] ?? [];
    // Use the state variable, which could be an explicit ID or null for "automatic".
    const uploadedCover = getCoverPhoto(eventPhotos, eventCoverPhotoId);
    if (uploadedCover) return uploadedCover;

    // If no uploaded photo is available or selected, check for a default cover from a linked Dropbox album.
    const coverInfo = dropboxCoverUrls[`event:${selectedEvent.id}`];
    if (coverInfo) {
      return {
        id: `event-cover-${selectedEvent.id}`,
        src: coverInfo.src,
        alt: coverInfo.name,
        eventId: selectedEvent.id,
      } as GalleryPhoto;
    }

    return null; // No cover found
  }, [selectedEvent, eventCoverPhotoId, eventDropboxCoverAlbumId, eventDropboxCoverImageName, photosByEvent, dropboxCoverUrls]);
  const albumCover = useMemo(() => {
    if (!selectedAlbum) return null;
    if (albumDropboxCoverImageName) {
      return (displayPhotos.find((p) => p.isDropbox && p.alt === albumDropboxCoverImageName) as GalleryPhoto) ?? null;
    }
    return getCoverPhoto(albumPhotos, albumCoverPhotoId);
  }, [selectedAlbum, albumDropboxCoverImageName, albumCoverPhotoId, displayPhotos, albumPhotos]);
  


  const handleToggleSelectPhoto = (photoId: string) => {
    setSelectedPhotoIds((prev) =>
      prev.includes(photoId) ? prev.filter((id) => id !== photoId) : [...prev, photoId]
    );
  };

  // Every stored photo can be selected, including an album's only photo and
  // its cover. Moving a cover the photographer CHOSE puts that album (or
  // event) back on its default cover, the first photo it still holds.
  const selectablePhotoIds = useMemo(
    () => displayPhotos.filter((p) => !p.isDropbox).map((p) => p.id),
    [displayPhotos],
  );
  const chosenCoverIds = useMemo(
    () => new Set([selectedAlbum?.cover_photo_id, selectedAlbumEvent?.cover_photo_id].filter(Boolean) as string[]),
    [selectedAlbum?.cover_photo_id, selectedAlbumEvent?.cover_photo_id],
  );
  const selectedChosenCover = selectedPhotoIds.some((id) => chosenCoverIds.has(id));

  const handleSelectAllPhotos = () => {
    // Check if every selectable photo is already in the selected list
    const allSelectableAreSelected =
      selectablePhotoIds.length > 0 && 
      selectablePhotoIds.every((id) => selectedPhotoIds.includes(id));

    if (allSelectableAreSelected) {
      // If all are selected, clear the selection
      setSelectedPhotoIds([]);
    } else {
      // Otherwise, select all available IDs
      setSelectedPhotoIds(selectablePhotoIds);
    }
  };

  // Where photos can be copied or moved: every other album that takes uploads.
  const destinationAlbums = useMemo(
    () => galleryData.albums.filter((a) => a.id !== selectedAlbum?.id && a.source_type === 'upload'),
    [galleryData.albums, selectedAlbum?.id],
  );
  const moveDestinationEvents = useMemo(() => {
    const eventIds = new Set(destinationAlbums.map((a) => a.event_id));
    return byTitle(galleryData.events.filter((event) => eventIds.has(event.id)));
  }, [destinationAlbums, galleryData.events]);
  const moveDestinationAlbums = useMemo(
    () => byTitle(destinationAlbums.filter((a) => a.event_id === moveDestinationEventId)),
    [destinationAlbums, moveDestinationEventId],
  );

  const openPlacementDialog = (mode: 'move' | 'copy') => {
    setPlacementMode(mode);
    // Start from the last destination used: photos sorted one by one usually
    // go to the same album. Skipped when that album is gone, is this album, or
    // is no longer an upload album.
    const last = readLastPlacement();
    const lastAlbum = last && destinationAlbums.find((a) => a.id === last.albumId);
    if (lastAlbum) {
      setMoveDestinationEventId(lastAlbum.event_id);
      setMoveDestinationAlbumId(lastAlbum.id);
    } else {
      // Still the same event when it has another album to offer.
      setMoveDestinationEventId(moveDestinationEvents.find((e) => e.id === last?.eventId)?.id ?? null);
      setMoveDestinationAlbumId(null);
    }
    setIsMovePhotosDialogOpen(true);
  };

  const handleConfirmMovePhotos = async () => {
    if (!moveDestinationAlbumId || selectedPhotoIds.length === 0) return;
    const destinationTitle = galleryData.albums.find((album) => album.id === moveDestinationAlbumId)?.title ?? 'the album';

    setIsSaving(true);
    try {
      if (placementMode === 'copy') {
        // No file is copied: the destination gets its own entry for the same file.
        const { copied, alreadyThere } = await copyPhotos({ photoIds: selectedPhotoIds, destinationAlbumId: moveDestinationAlbumId });
        toast({
          title: `${copied} ${copied === 1 ? 'photo' : 'photos'} added to ${destinationTitle}`,
          description: alreadyThere > 0 ? `${alreadyThere} ${alreadyThere === 1 ? 'was' : 'were'} already there.` : undefined,
        });
      } else {
        await movePhotos({ photoIds: selectedPhotoIds, destinationAlbumId: moveDestinationAlbumId });
        toast({ title: `Photos moved to ${destinationTitle}` });
      }
      writeLastPlacement({ eventId: moveDestinationEventId, albumId: moveDestinationAlbumId });
      setIsMovePhotosDialogOpen(false);
      setSelectedPhotoIds([]); // Clear selection after move
      setMoveDestinationEventId(null);
      setMoveDestinationAlbumId(null);
      loadData(); // Refresh UI to reflect changes
    } catch (error) {
      toast({
        title: placementMode === 'copy' ? 'Could not add photos' : 'Could not move photos',
        description: error instanceof Error ? error.message : 'Move failed',
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Share links are the public routes themselves. Built from the SAVED slugs
  // (profile.slug, selectedEvent.slug) rather than the form fields, since the
  // link only changes once Save has run; the `stale` flags say when they differ.
  const savedProfileSlug = profile?.slug ?? '';
  const profileShareUrl = savedProfileSlug ? buildPublicUrl(savedProfileSlug) : '';

  const profilePendingPin: PendingPinChange = profilePasswordDirty ? (profilePassword ? 'set' : 'clear') : null;
  const eventPendingPin: PendingPinChange = eventPasswordDirty ? (eventPassword ? 'set' : 'clear') : null;
  const albumPendingPin: PendingPinChange = albumPasswordDirty ? (albumPassword ? 'set' : 'clear') : null;

  const profilePrivacyValid = isPrivacyValid({
    isPublic: profileIsPublic,
    passwordSet: !!profile?.password,
    pendingChange: profilePendingPin,
  });
  const eventPrivacyValid = isPrivacyValid({
    isPublic: eventIsPublic,
    passwordSet: !!selectedEvent?.password,
    pendingChange: eventPendingPin,
  });
  const albumPrivacyValid = isPrivacyValid({
    isPublic: albumIsPublic,
    passwordSet: !!selectedAlbum?.password,
    pendingChange: albumPendingPin,
  });


  // The forms are filled from the saved record when a different event or
  // album opens. The same record arriving again (background photo
  // preparation finishing reloads everything, as do Sync and Refresh) must
  // not wipe what is being typed: with unsaved edits the form is left alone.
  // Before this, a Description typed into an existing album with photos was
  // cleared a few seconds later, when preparation finished.
  const formDirtyRef = useRef(false);
  const eventFormFor = useRef<string | null>(null);
  const albumFormFor = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedEvent) return;
    if (eventFormFor.current === selectedEvent.id && formDirtyRef.current && !albumId) return;
    eventFormFor.current = selectedEvent.id;
    setEventTitle(selectedEvent.title);
    setEventDescription(selectedEvent.description ?? '');
    setEventSlug(selectedEvent.slug);
    setEventCoverPhotoId(selectedEvent.cover_photo_id);
    setEventDropboxCoverAlbumId(selectedEvent.dropbox_cover_album_id);
    setEventDropboxCoverImageName(selectedEvent.dropbox_cover_image_name);
    setEventIsPublic(selectedEvent.is_public ?? true);
    setEventIsListed(selectedEvent.is_listed ?? true);
    setEventPasswordDirty(false);
  }, [selectedEvent, albumId]);

  useEffect(() => {
    if (!selectedAlbum) return;
    if (albumFormFor.current === selectedAlbum.id && formDirtyRef.current) return;
    albumFormFor.current = selectedAlbum.id;
    const unnamed = isUnnamedNewAlbum(selectedAlbum);
    setAlbumTitle(unnamed ? '' : selectedAlbum.title);
    setAlbumDescription(selectedAlbum.description ?? '');
    setAlbumSlug(unnamed ? '' : selectedAlbum.slug);
    setAlbumCoverPhotoId(selectedAlbum.cover_photo_id);
    setAlbumDropboxCoverImageName(selectedAlbum.dropbox_cover_image_name);
    setAlbumDropboxUrl(selectedAlbum.dropbox_folder_url ?? '');
    setAlbumSourceType(selectedAlbum.source_type === 'dropbox' ? 'dropbox' : 'upload');
    setAlbumIsPublic(selectedAlbum.is_public ?? true);
    setAlbumIsListed(selectedAlbum.is_listed ?? true);
    setAlbumLrSwappedDefault(selectedAlbum.lr_swapped_default ?? false);
    setAlbumPasswordDirty(false);
  }, [selectedAlbum]);

  // Sync-removed photos of an imported Dropbox album, for the Restore list.
  useEffect(() => {
    if (!selectedAlbum || selectedAlbum.source_type !== 'dropbox' || selectedAlbum.import_state !== 'imported') {
      setRemovedPhotos([]);
      return;
    }
    let cancelled = false;
    fetchSoftDeletedPhotos(selectedAlbum.id)
      .then((rows) => {
        if (!cancelled) setRemovedPhotos(rows);
      })
      .catch(() => {
        if (!cancelled) setRemovedPhotos([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedAlbum, galleryData.photos]);

  // An album card's "Add photos" opens the album with its upload window.
  useEffect(() => {
    if (!selectedAlbum || !(location.state as { openUpload?: boolean } | null)?.openUpload) return;
    if (selectedAlbum.source_type === 'upload') setIsUploadDialogOpen(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [selectedAlbum, location.state, location.pathname, navigate]);

  // Events an album can be copied or moved to: the same photographer's, since
  // copies share files and files stay in their photographer's folder.
  const albumPlacementEvents = useMemo(() => {
    if (!albumPlacement || !selectedEvent) return [];
    return galleryData.events
      .filter((event) => event.owner_id === selectedEvent.owner_id)
      .filter((event) => albumPlacement.mode === 'copy' || event.id !== albumPlacement.album.event_id)
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  }, [albumPlacement, selectedEvent, galleryData.events]);

  if (isAuthLoading) {
    return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Loading...</div>;
  }

  if (!isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  const saveProfile = async (): Promise<boolean> => {
    if (!profile) return false;
    setIsSaving(true);
    try {
      await updateProfilePresentation({
        profileId: profile.id,
        displayName: profileDisplayName,
        slug: profileSlug,
        coverPhotoId: profileCoverPhotoId,
        dropboxCoverAlbumId: profileDropboxCoverAlbumId,
        dropboxCoverImageName: profileDropboxCoverImageName,
        isPublic: profileIsPublic,
        isListed: profileIsListed,
        password: profilePasswordDirty ? profilePassword || null : undefined,
      });
      // Refresh before the success toast: updateProfilePresentation now throws
      // if RLS discarded the write, so reaching here means the row really changed.
      await refreshProfile();
      toast({ title: 'Photographer page saved' });
      return true;
    } catch (error) {
      toast({
        title: 'Could not save photographer page',
        description: error instanceof Error ? error.message : 'Save failed',
        variant: 'destructive',
      });
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handleCreateEvent = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!user) return;
    setIsSaving(true);
    try {
      const created = await createEvent({
        ownerId: user.id,
        title: newEventTitle,
        description: newEventDescription,
        slug: newEventSlug || undefined,
      });
      setNewEventTitle('');
      setNewEventDescription('');
      setNewEventSlug('');
      setNewEventSlugTouched(false);
      setIsEventDialogOpen(false);
      toast({ title: 'Event created' });
      // Open the new event; an album is the likely next step.
      setGalleryData((prevData) => ({ ...prevData, events: [...prevData.events, created] }));
      setFirstAlbumPromptEventId(created.id);
      const to = `/manage/events/${created.id}`;
      if (hasUnsavedChanges) setPendingLeave(to);
      else navigate(to);
    } catch (error) {
      toast({
        title: 'Could not create event',
        description: error instanceof Error ? error.message : 'Create failed',
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const saveEvent = async (): Promise<boolean> => {
    if (!selectedEvent) return false;
    setIsSaving(true);
    try {
      await updateEvent({
        eventId: selectedEvent.id,
        title: eventTitle,
        description: eventDescription,
        slug: eventSlug,
        coverPhotoId: eventCoverPhotoId,
        dropboxCoverAlbumId: eventDropboxCoverAlbumId,
        dropboxCoverImageName: eventDropboxCoverImageName,
        isPublic: eventIsPublic,
        isListed: eventIsListed,
        password: eventPasswordDirty ? eventPassword || null : undefined,
      });
      toast(
        eventIsPublic
          ? { title: 'Event saved' }
          : { title: 'Event saved', description: 'Visitors will be asked for the PIN. You see it without one while signed in.' },
      );
      setGalleryData((prevData) => {
        const newEvents = prevData.events.map((event) =>
          event.id === selectedEvent.id
            ? {
                ...event,
                title: eventTitle,
                description: eventDescription,
                slug: eventSlug,
                cover_photo_id: eventCoverPhotoId,
                dropbox_cover_album_id: eventDropboxCoverAlbumId,
                dropbox_cover_image_name: eventDropboxCoverImageName,
                is_public: eventIsPublic,
                is_listed: eventIsListed,
                password: eventPasswordDirty ? eventPassword || null : selectedEvent.password,
              }
            : event,
        );
        return { ...prevData, events: newEvents };
      });
      return true;
    } catch (error) {
      toast({
        title: 'Could not save event',
        description: error instanceof Error ? error.message : 'Save failed',
        variant: 'destructive',
      });
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const openAlbumPlacement = (album: AlbumRecord, mode: 'copy' | 'move') => {
    // The event form keeps unsaved edits across a reload, and a move can
    // change this event's cover underneath them.
    if (hasUnsavedChanges) {
      toast({ title: 'Save the event first', description: `Then ${mode} the album.` });
      return;
    }
    setAlbumPlacementEventId(mode === 'copy' ? album.event_id : '');
    setAlbumPlacement({ album, mode });
  };

  const handleAlbumPlacement = async () => {
    if (!albumPlacement || !albumPlacementEventId) return;
    const { album, mode } = albumPlacement;
    const destination = galleryData.events.find((event) => event.id === albumPlacementEventId);
    setIsSaving(true);
    try {
      const placed = await (mode === 'copy' ? copyAlbum : moveAlbum)({ albumId: album.id, destinationEventId: albumPlacementEventId });
      setAlbumPlacement(null);
      toast({
        title: mode === 'copy' ? 'Album copied' : 'Album moved',
        description: `"${placed.title}" is now in ${destination?.title ?? 'the event you chose'}.`,
      });
      loadData();
    } catch (error) {
      toast({
        title: `Could not ${mode} the album`,
        description: error instanceof Error ? error.message : `${mode} failed`,
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddAlbum = async () => {
    if (!selectedEvent) return;
    setIsSaving(true);
    try {
      const album = await createAlbum({ eventId: selectedEvent.id, title: NEW_ALBUM_TITLE });
      setGalleryData((prevData) => ({ ...prevData, albums: [...prevData.albums, album] }));
      const to = `/manage/events/${selectedEvent.id}/albums/${album.id}`;
      // The event form may hold edits; the album exists either way.
      if (hasUnsavedChanges) setPendingLeave(to);
      else navigate(to);
    } catch (error) {
      console.error('Album creation failed:', error);
      toast({
        title: 'Could not create album',
        description: error instanceof Error ? error.message : 'Create failed',
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const saveAlbum = async (): Promise<boolean> => {
    if (!selectedAlbum) return false;
    const savedSourceType = canChangeAlbumSource ? albumSourceType : selectedAlbum.source_type;
    setIsSaving(true);
    try {
      await updateAlbum({
        albumId: selectedAlbum.id,
        title: albumTitle,
        description: albumDescription,
        slug: albumSlug,
        sourceType: canChangeAlbumSource ? albumSourceType : undefined,
        coverPhotoId: albumCoverPhotoId,
        dropboxCoverImageName: albumDropboxCoverImageName,
        dropbox_folder_url: savedSourceType === 'dropbox' ? albumDropboxUrl : null,
        isPublic: albumIsPublic,
        isListed: albumIsListed,
        lrSwappedDefault: albumLrSwappedDefault,
        password: albumPasswordDirty ? albumPassword || null : undefined,
      });
      toast(
        albumIsPublic
          ? { title: 'Album saved' }
          : { title: 'Album saved', description: 'Visitors will be asked for the PIN. You see it without one while signed in.' },
      );
      setGalleryData((prevData) => {
        const newAlbums = prevData.albums.map((album) =>
          album.id === selectedAlbum.id
            ? {
                ...album,
                title: albumTitle,
                description: albumDescription,
                slug: albumSlug,
                source_type: savedSourceType,
                cover_photo_id: albumCoverPhotoId,
                dropbox_cover_image_name: albumDropboxCoverImageName,
                dropbox_folder_url: savedSourceType === 'dropbox' ? albumDropboxUrl : null,
                is_public: albumIsPublic,
                is_listed: albumIsListed,
                lr_swapped_default: albumLrSwappedDefault,
                password: albumPasswordDirty ? albumPassword || null : selectedAlbum.password,
              }
            : album,
        );
        return { ...prevData, albums: newAlbums };
      });
      return true;
    } catch (error) {
      toast({
        title: 'Could not save album',
        description: error instanceof Error ? error.message : 'Save failed',
        variant: 'destructive',
      });
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handleSetAlbumCover = (photo: (typeof displayPhotos)[0]) => {
    if (photo.isDropbox) {
      setAlbumDropboxCoverImageName(photo.alt); // photo.alt is the filename
      setAlbumCoverPhotoId(null);
    } else {
      setAlbumCoverPhotoId(photo.id);
      setAlbumDropboxCoverImageName(null);
    }
    toast({ title: 'Cover photo selected.', description: 'Remember to save the album to apply the change.' });
  };



  const deleteTarget = deletingEvent ?? deletingAlbum ?? deletingPhoto;
  const deleteTargetName = deleteTarget?.title ?? (deleteTarget as any)?.alt ?? '';

  // Shown in other albums too? Then deleting only takes it out of this one.
  const deletingPhotoOtherAlbums =
    deletingPhoto && !deletingPhoto.isDropbox && deletingPhoto.storagePath
      ? (albumsPerFile.get(deletingPhoto.storagePath) ?? 1) - 1
      : 0;
  // Photos in the album or event being deleted that other albums also show; they stay there.
  const photosStayingElsewhere = (() => {
    const inTarget = deletingAlbum
      ? photosByAlbum[deletingAlbum.id] ?? []
      : deletingEvent
        ? photosByEvent[deletingEvent.id] ?? []
        : [];
    const withinTarget = albumCountsByFile(inTarget);
    return [...withinTarget].filter(([file, count]) => (albumsPerFile.get(file) ?? 0) > count).length;
  })();

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setIsSaving(true);
    try {
      if (deletingEvent) {
        await deleteEventWithPhotos(deletingEvent.id);
        toast({ title: 'Event deleted' });
      } else if (deletingAlbum) {
        await deleteAlbumWithPhotos(deletingAlbum.id);
        toast({ title: 'Album deleted' });
      } else if (deletingPhoto && deletingPhoto.storagePath && !deletingPhoto.isDropbox) {
        const outcome = await deletePhoto(deletingPhoto.id, deletingPhoto.storagePath, deletingPhoto.thumbPath);
        toast({ title: outcome === 'removed' ? 'Removed from album' : 'Photo deleted' });
      } else if (deletingPhoto?.isDropbox) {
        throw new Error("Dropbox photos cannot be deleted from this interface.");
      }
      setDeletingEvent(null);
      setDeletingAlbum(null);
      setDeletingPhoto(null);
      loadData();
    } catch (error) {
      toast({
        title: 'Could not delete',
        description: error instanceof Error ? error.message : 'Delete failed',
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Where "Close" lands: the public page of the object being managed, from
  // the SAVED slugs like the share links, so it always resolves.
  const closeTo = selectedAlbum && selectedAlbumEvent
    ? buildPublicPath(savedProfileSlug, selectedAlbumEvent.slug, selectedAlbum.slug)
    : selectedEvent
      ? buildPublicPath(savedProfileSlug, selectedEvent.slug)
      : buildPublicPath(savedProfileSlug);

  // Unsaved edits on the level being managed: the form compared with the
  // saved record. Uploads, deletes and moves save immediately and are not
  // edits here; only the Save button's fields are.
  const hasUnsavedChanges =
    albumId && selectedAlbum
      ? albumHasUnsavedChanges(
          {
            title: albumTitle, description: albumDescription, slug: albumSlug,
            coverPhotoId: albumCoverPhotoId, dropboxCoverImageName: albumDropboxCoverImageName, dropboxUrl: albumDropboxUrl,
            sourceType: albumSourceType,
            isPublic: albumIsPublic, isListed: albumIsListed, lrSwappedDefault: albumLrSwappedDefault, passwordDirty: albumPasswordDirty,
          },
          // An unnamed new album's form is blank by design; that is not an edit.
          isUnnamedNewAlbum(selectedAlbum) ? { ...selectedAlbum, title: '', slug: '' } : selectedAlbum,
        )
      : eventId && selectedEvent
        ? eventHasUnsavedChanges(
            {
              title: eventTitle, description: eventDescription, slug: eventSlug,
              coverPhotoId: eventCoverPhotoId, dropboxCoverAlbumId: eventDropboxCoverAlbumId, dropboxCoverImageName: eventDropboxCoverImageName,
              isPublic: eventIsPublic, isListed: eventIsListed, passwordDirty: eventPasswordDirty,
            },
            selectedEvent,
          )
        : !eventId && !albumId && profile
          ? profileHasUnsavedChanges(
              {
                displayName: profileDisplayName, slug: profileSlug,
                coverPhotoId: profileCoverPhotoId, dropboxCoverAlbumId: profileDropboxCoverAlbumId, dropboxCoverImageName: profileDropboxCoverImageName,
                isPublic: profileIsPublic, isListed: profileIsListed, passwordDirty: profilePasswordDirty,
              },
              profile as ProfileSaved,
            )
          : false;
  formDirtyRef.current = hasUnsavedChanges;

  // Up / Close (and, on the photographer page, Private Gallery / Public Site):
  // with unsaved edits, ask first.
  const guardLeave = (to: string) => (event: React.MouseEvent) => {
    if (!hasUnsavedChanges) return;
    event.preventDefault();
    setPendingLeave(to);
  };
  const saveCurrentLevel = (): Promise<boolean> =>
    albumId ? saveAlbum() : eventId ? saveEvent() : saveProfile();
  const albumDropboxLinkProblem = albumSourceType === 'dropbox' ? dropboxFolderLinkProblem(albumDropboxUrl) : null;
  const canSaveAlbum = !!albumTitle && !!albumSlug && !albumDropboxLinkProblem;
  const canSaveCurrentLevel = albumId
    ? canSaveAlbum
    : eventId
      ? !!eventTitle && !!eventSlug && eventPrivacyValid
      : !!profileSlug && profilePrivacyValid;
  // The Save buttons are grayed out while there is nothing to save.
  const saveAlbumButton = (
    <Button className={SECTION_SAVE_BUTTON_CLASS} onClick={saveAlbum} disabled={!canSaveAlbum || isSaving || !hasUnsavedChanges}>
      Save Album
    </Button>
  );
  const leaveTo = (to: string) => {
    setPendingLeave(null);
    navigate(to);
  };


  const renderHeader = (title: string, subtitle: string, backTo?: string) => (
    <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-light tracking-wide">{title}</h1>
        <p className="text-sm text-muted-foreground">{subtitle}</p>
        {(preparation.total > preparation.done + preparation.failed || preparation.failed > 0) && (
          <p className="mt-1 inline-flex items-center gap-2 rounded-full bg-secondary px-3 py-1 text-xs text-muted-foreground">
            {preparation.paused ? (
              <Pause className="h-3 w-3" />
            ) : (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            Preparing photos {preparation.done + preparation.failed} / {preparation.total}
            {preparation.failed > 0 && ` · ${preparation.failed} failed`}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={preparation.paused ? preparation.resume : preparation.pause}
            >
              {preparation.paused ? 'Resume' : 'Pause'}
            </button>
            {preparation.failed > 0 && (
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={preparation.retryFailed}>
                Retry failed
              </button>
            )}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {backTo && (
          <Button asChild variant="secondary" className="gap-2">
            <Link to={backTo} onClick={guardLeave(backTo)}>
              <ArrowLeft className="h-4 w-4" />
              Up
            </Link>
          </Button>
        )}
        {/* Event and album pages keep only Up / Close: the page reloads by
            itself, and the gallery and public site are a Close away. */}
        {!backTo && (
          <>
            <Button asChild variant="secondary" className="gap-2">
              <Link to="/gallery" onClick={guardLeave('/gallery')}>
                <Images className="h-4 w-4" />
                Private Gallery
              </Link>
            </Button>
            <Button asChild variant="secondary" className="gap-2">
              <Link to="/" onClick={guardLeave('/')}>
                <User className="h-4 w-4" />
                Public Site
              </Link>
            </Button>
            <Button variant="secondary" onClick={loadData} disabled={isLoading || isSaving} className="gap-2">
              <RefreshCw className="h-4 w-4" />
              Refresh
            </Button>
          </>
        )}
        <AccountButton
          beforeSignOut={() => {
            if (!hasUnsavedChanges) return true;
            toast({ title: 'Save your changes first', description: 'Or undo them, then sign out.' });
            return false;
          }}
        />
        <Button asChild className="gap-2" title="Leave management and open this page as visitors see it">
          <Link to={closeTo} onClick={guardLeave(closeTo)}>
            <X className="h-4 w-4" />
            Close
          </Link>
        </Button>
      </div>
    </header>
  );

  if (eventId && !selectedEvent && !albumId) {
    return <div className="p-6 text-muted-foreground">Event not found.</div>;
  }

  if (albumId && (!selectedAlbum || !selectedAlbumEvent)) {
    return <div className="p-6 text-muted-foreground">Album not found.</div>;
  }

  const isProfileLevel = !eventId && !albumId;
  const isEventLevel = !!eventId && !albumId;
  const isAlbumLevel = !!albumId;

  return (
    <div className="min-h-screen px-4 py-6">
      {isProfileLevel && renderHeader('Photographer Page', 'Add events and configure your public photographer page')}
      {isEventLevel && selectedEvent && renderHeader(selectedEvent.title, 'Add albums and configure this event', '/manage')}
      {isAlbumLevel &&
        selectedAlbum &&
        selectedAlbumEvent &&
        renderHeader(selectedAlbum.title, 'Upload SBS stereo photos and configure this album', `/manage/events/${selectedAlbumEvent.id}`)}

      {shouldShowUploadRedirectNotice && (
        <div className="mb-5 flex items-start gap-2 rounded-md border border-primary/40 bg-secondary p-3 text-sm text-muted-foreground">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
          <span>Create an event and album before uploading photos.</span>
        </div>
      )}

      <main className="mx-auto max-w-6xl space-y-4">
        {isProfileLevel && (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <User className="h-5 w-5" />
                  Public Photographer Page
                </CardTitle>
                <CardDescription>Visitors see this page at /{profileSlug || profile?.slug || 'name'}.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-[104px_1fr_1fr]">
                <button type="button" onClick={() => setCoverPicker('profile')} className="text-left">
                  <Label>Cover</Label>
                  <CoverPreview
                    photo={profileCover}
                    icon={<User className="h-6 w-6" />}
                    className="mt-1 aspect-square w-full"
                  />
                </button>
                <div className="space-y-2">
                  <Label htmlFor="profile-display-name">Display name</Label>
                  <Input id="profile-display-name" value={profileDisplayName} onChange={(event) => setProfileDisplayName(event.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="profile-slug">Public URL slug</Label>
                  <Input id="profile-slug" value={profileSlug} onChange={(event) => setProfileSlug(makeSlug(event.target.value))} />
                </div>
                <div className="md:col-span-3">
                  <PrivacySettings
                    level="profile"
                    isPublic={profileIsPublic}
                    onIsPublicChange={setProfileIsPublic}
                    isListed={profileIsListed}
                    onIsListedChange={setProfileIsListed}
                    passwordSet={!!profile?.password}
                    onPasswordChange={handleProfilePasswordChange}
                    pendingChange={profilePendingPin}
                    shareUrl={profileShareUrl}
                    shareUrlStale={profileSlug !== savedProfileSlug}
                  />
                </div>
                <div className="flex flex-wrap gap-2 md:col-span-3">
                  <Button variant="secondary" onClick={saveProfile} disabled={!profileSlug || isSaving || !profilePrivacyValid || !hasUnsavedChanges}>
                    Save Photographer Page
                  </Button>
                </div>
              </CardContent>
            </Card>

            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl font-light">Events</h2>
              <Button onClick={() => setIsEventDialogOpen(true)} variant="secondary" className="gap-2">
                <Plus className="h-4 w-4" />
                Add Event
              </Button>
            </div>

            <ThumbnailGrid
              items={galleryData.events}
              sortOptions={COLLECTION_SORT_OPTIONS}
              emptyMessage="No events yet. Click 'Add Event' to create one."
              renderItem={(eventRecord) => {
                  const eventPhotos = photosByEvent[eventRecord.id] ?? [];
                  const cover = resolveEventCover(eventRecord, eventPhotos, dropboxCoverUrls);
                  const albums = galleryData.albums.filter((album) => album.event_id === eventRecord.id);
  
                  return (
                    <Card key={eventRecord.id} className="overflow-hidden">
                      <div className="aspect-square bg-secondary">
                        {cover ? <StereoThumbnail photo={cover} /> : (
                          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                            <FolderOpen className="h-6 w-6" />
                          </div>
                        )}
                      </div>
                      <CardContent className="space-y-2 p-3">
                        <div>
                          <h3 className="truncate text-sm font-medium">{eventRecord.title}</h3>
                          <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>{albums.length} {albums.length === 1 ? 'album' : 'albums'}</span>
                            <span className="font-mono">{new Date(eventRecord.created_at).toLocaleDateString()}</span>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button asChild variant="secondary" size="icon" className="h-9 w-9" title="Manage Event">
                            <Link to={`/manage/events/${eventRecord.id}`}><Settings className="h-4 w-4" /></Link>
                          </Button>
                          <Button variant="secondary" size="icon" className="h-9 w-9" onClick={() => setDeletingEvent(eventRecord)} title="Delete Event">
                            <Trash2 className="h-4 w-4"  />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                }}
            />
          </>
        )}

        {isEventLevel && selectedEvent && (
          <>
            <SectionPanel title="Event Settings" size="large" bodyClassName="space-y-4">
              <div className="grid grid-cols-[80px_1fr] gap-x-4 gap-y-3 sm:grid-cols-[104px_1fr_1fr]">
                <button type="button" onClick={() => selectedEvent && setCoverPicker(selectedEvent)} className="row-span-2 self-start text-left">
                  <Label>Cover</Label>
                  <div className="mt-1 aspect-square w-full shrink-0 overflow-hidden rounded-md bg-secondary">
                    {eventCover ? (
                      <StereoThumbnail photo={eventCover} />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                        <FolderOpen className="h-6 w-6" />
                      </div>
                    )}
                  </div>
                </button>
                <div className="space-y-1.5">
                  <Label htmlFor="event-title">Name</Label>
                  <Input id="event-title" value={eventTitle} onChange={(event) => setEventTitle(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="event-slug">Public URL slug</Label>
                  <Input id="event-slug" value={eventSlug} onChange={(event) => setEventSlug(makeSlug(event.target.value))} />
                </div>
                <div className="col-span-2 space-y-1.5 sm:col-span-1 sm:col-start-2">
                  <Label htmlFor="event-description">Description</Label>
                  <Textarea id="event-description" rows={2} value={eventDescription} onChange={(event) => setEventDescription(event.target.value)} />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {/* No link here: the share button in the viewer gives it. */}
                <PrivacySettings
                  level="event"
                  isPublic={eventIsPublic}
                  onIsPublicChange={setEventIsPublic}
                  isListed={eventIsListed}
                  onIsListedChange={setEventIsListed}
                  passwordSet={!!selectedEvent?.password}
                  onPasswordChange={handleEventPasswordChange}
                  pendingChange={eventPendingPin}
                />
              </div>
              <Button className={SECTION_SAVE_BUTTON_CLASS} onClick={saveEvent} disabled={!eventTitle || !eventSlug || isSaving || !eventPrivacyValid || !hasUnsavedChanges}>
                Save Event
              </Button>
            </SectionPanel>

            <div className="flex items-center gap-4">
              <h2 className="text-xl font-light">Albums</h2>
              <Button onClick={handleAddAlbum} variant="secondary" size="sm" className="gap-2" disabled={isSaving}>
                <Plus className="h-4 w-4" />
                Add Album
              </Button>
            </div>

            <ThumbnailGrid
              items={eventAlbums}
              sortOptions={COLLECTION_SORT_OPTIONS}
              emptyMessage="This event has no albums yet. Click 'Add Album' to create one."
              renderItem={(album) => {
                  const photos = photosByAlbum[album.id] ?? [];
                  const cover = resolveAlbumCover(album, photos, dropboxCoverUrls);
  
                  return (
                    <Card key={album.id} className="overflow-hidden">
                      <div className="aspect-square bg-secondary">
                        {cover ? <StereoThumbnail photo={cover} /> : (
                          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                            <Images className="h-6 w-6" />
                          </div>
                        )}
                      </div>
                      <CardContent className="space-y-2 p-3">
                        <div>
                          <h3 className="truncate text-sm font-medium">{album.title}</h3>
                          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <AlbumSourceLabel album={album} />
                            <span className="font-mono">{new Date(album.created_at).toLocaleDateString()}</span>
                          </div>
                          {/* A live album has no photo rows to count. */}
                          {!isLiveDropboxAlbum(album) && (
                            <p className="text-xs text-muted-foreground">
                              {photos.length} {photos.length === 1 ? 'photo' : 'photos'}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button asChild variant="secondary" size="icon" className="h-9 w-9" title="Manage Album">
                            <Link to={`/manage/events/${selectedEvent.id}/albums/${album.id}`}><Settings className="h-4 w-4" /></Link>
                          </Button>
                          {album.source_type === 'upload' && (
                            <Button
                              variant="secondary"
                              size="icon"
                              className="h-9 w-9"
                              title="Add photos"
                              onClick={() =>
                                navigate(`/manage/events/${selectedEvent.id}/albums/${album.id}`, { state: { openUpload: true } })
                              }
                            >
                              <ImagePlus className="h-4 w-4" />
                            </Button>
                          )}
                          {albumPlacementAllowed(album) && (
                            <>
                              <Button variant="secondary" size="icon" className="h-9 w-9" title="Copy album to an event" onClick={() => openAlbumPlacement(album, 'copy')}>
                                <Copy className="h-4 w-4" />
                              </Button>
                              <Button variant="secondary" size="icon" className="h-9 w-9" title="Move album to another event" onClick={() => openAlbumPlacement(album, 'move')}>
                                <FolderInput className="h-4 w-4" />
                              </Button>
                            </>
                          )}
                          <Button variant="secondary" size="icon" className="h-9 w-9" onClick={() => setDeletingAlbum(album)} title="Delete Album">
                            <Trash2 className="h-4 w-4"  />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                }}
            />
          </>
        )}

        {isAlbumLevel && selectedAlbum && selectedAlbumEvent && (
          <>
            <SectionPanel title="Album Settings" size="large" bodyClassName="space-y-4">
              <div className="grid grid-cols-[80px_1fr] gap-x-4 gap-y-3 sm:grid-cols-[104px_1fr_1fr]">
                <button type="button" onClick={() => selectedAlbum && setCoverPicker(selectedAlbum)} className="row-span-2 self-start text-left">
                  <Label>Cover</Label>
                  <CoverPreview
                    photo={albumCover}
                    icon={<Images className="h-6 w-6" />}
                    className="mt-1 aspect-square w-full"
                  />
                </button>
                <div className="space-y-1.5">
                  <Label htmlFor="album-title">Name</Label>
                  <Input
                    id="album-title"
                    value={albumTitle}
                    onChange={(event) => {
                      setAlbumTitle(event.target.value);
                      if (slugFollowsTitle) setAlbumSlug(makeSlug(event.target.value));
                    }}
                    placeholder="Album name"
                    autoFocus={albumUnnamed}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="album-slug">Public URL slug</Label>
                  <Input
                    id="album-slug"
                    value={albumSlug}
                    onChange={(event) => {
                      setSlugEditedFor(selectedAlbum.id);
                      setAlbumSlug(makeSlug(event.target.value));
                    }}
                    placeholder={albumUnnamed ? 'Filled in from the name' : undefined}
                  />
                </div>
                <div className="col-span-2 space-y-1.5 sm:col-span-1 sm:col-start-2">
                  <Label htmlFor="album-description">Description</Label>
                  <Textarea id="album-description" rows={2} value={albumDescription} onChange={(event) => setAlbumDescription(event.target.value)} />
                </div>
              </div>
              {/* The album-wide L/R swap checkbox is gone from this page; an
                  album that already has it keeps it (it is saved unchanged),
                  and the viewer's own flip button still works per photo. */}

              {/* Side by side from sm up, Save under Accessibility. On a phone
                  the boxes stack and Save comes last, since it saves both. */}
              <div className="grid items-start gap-3 sm:grid-cols-2">
                <div className="space-y-3">
                  {/* No link here: the share button in the viewer gives it. */}
                  <PrivacySettings
                    level="album"
                    isPublic={albumIsPublic}
                    onIsPublicChange={setAlbumIsPublic}
                    isListed={albumIsListed}
                    onIsListedChange={setAlbumIsListed}
                    passwordSet={!!selectedAlbum?.password}
                    onPasswordChange={handleAlbumPasswordChange}
                    pendingChange={albumPendingPin}
                  />
                  <div className="hidden sm:block">{saveAlbumButton}</div>
                </div>

                <SectionPanel title="Image Source" bodyClassName="space-y-3">
                  <RadioGroup value={imageSource} onValueChange={handleImageSourceChange} className="gap-1.5">
                    {([
                      ['upload', 'Manual Upload'],
                      ['dropbox-live', 'Dropbox - LIVE'],
                      ['dropbox-import', 'Dropbox - Import'],
                    ] as const).map(([value, label]) => (
                      <div key={value} className="flex items-center space-x-2">
                        <RadioGroupItem value={value} id={`album-source-${value}`} disabled={imageSourceDisabled[value]} />
                        <Label
                          htmlFor={`album-source-${value}`}
                          className={cn('font-semibold', imageSourceDisabled[value] && 'text-muted-foreground')}
                        >
                          {label}
                        </Label>
                      </div>
                    ))}
                  </RadioGroup>

                  {imageSource === 'upload' &&
                    (selectedAlbum.source_type === 'upload' ? (
                      <div className="space-y-2 pl-6">
                        <div>
                          <div className="flex items-center gap-2 text-sm font-medium">
                            <Upload className="h-4 w-4" />
                            Upload SBS Stereo Photos and Videos
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Upload side-by-side photos and videos, or add links to video files stored elsewhere
                            (Dropbox, any website). Photos and videos can be mixed in one album.
                          </p>
                        </div>
                        {/* The upload flow owns its own pending files. Previously the
                            file input lived here beside "Save Album", and selecting
                            files then clicking Save discarded them silently. */}
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="secondary"
                            className="gap-2"
                            onClick={() => setIsUploadDialogOpen(true)}
                            disabled={isSaving}
                          >
                            <ImagePlus className="h-4 w-4" />
                            Select and upload photos
                          </Button>
                          <Button
                            variant="secondary"
                            className="gap-2"
                            onClick={() => setIsVideoLinksDialogOpen(true)}
                            disabled={isSaving}
                          >
                            <Link2 className="h-4 w-4" />
                            Add video links
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <p className="pl-6 text-xs text-muted-foreground">Save Album to start uploading.</p>
                    ))}

                  {/* The Import / Sync button reads the SAVED folder URL; an
                      edited-but-unsaved URL is not what gets imported. */}
                  {imageSource !== 'upload' && (
                    <div className="space-y-1.5 pl-6">
                      <Label htmlFor="album-dropbox-url">Dropbox Folder URL</Label>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          id="album-dropbox-url"
                          className="min-w-[12rem] flex-1"
                          value={albumDropboxUrl}
                          onChange={(event) => setAlbumDropboxUrl(event.target.value.trim())}
                          placeholder="Paste a public Dropbox folder link"
                          aria-invalid={!!albumDropboxUrl.trim() && !!albumDropboxLinkProblem}
                          aria-describedby={albumDropboxUrl.trim() && albumDropboxLinkProblem ? 'album-dropbox-url-problem' : undefined}
                        />
                        {/* Shown for LIVE too (grayed), as in the layout: picking
                            "Dropbox - Import" turns it on. */}
                        <Button
                          type="button"
                          variant="secondary"
                          className="shrink-0 gap-2"
                          onClick={() => setIsSyncDialogOpen(true)}
                          disabled={
                            imageSource !== 'dropbox-import' ||
                            isSaving ||
                            selectedAlbum.source_type !== 'dropbox' ||
                            !selectedAlbum.dropbox_folder_url
                          }
                        >
                          <RefreshCw className="h-4 w-4" />
                          {selectedAlbum.import_state === 'imported' ? 'Sync with Dropbox' : 'Import from Dropbox'}
                        </Button>
                      </div>
                      {albumDropboxUrl.trim() && albumDropboxLinkProblem && (
                        <p id="album-dropbox-url-problem" className="text-xs text-destructive">
                          {albumDropboxLinkProblem}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {selectedAlbum.import_state === 'imported' && selectedAlbum.dropbox_last_synced_at
                          ? `Serving from the app · last synced ${new Date(selectedAlbum.dropbox_last_synced_at).toLocaleString()}`
                          : selectedAlbum.import_state === 'failed'
                            ? `Last import failed: ${selectedAlbum.dropbox_last_sync_error ?? 'unknown error'}`
                            : selectedAlbum.import_state === 'importing'
                              ? 'Import in progress'
                              : imageSource === 'dropbox-import'
                                ? 'Copies the photos into the app; Sync later picks up changes in the folder'
                                : 'Streaming live from Dropbox - import to serve photos from the app'}
                        {albumDropboxUrl !== (selectedAlbum.dropbox_folder_url ?? '') && ' · Save Album to use the new link'}
                      </p>
                        {selectedAlbum.import_state === 'imported' && removedPhotos.length > 0 && (
                          <div className="space-y-1.5 rounded-md border border-dashed p-2">
                            <p className="text-xs font-medium text-muted-foreground">
                              Removed by sync ({removedPhotos.length}) - no longer in the Dropbox folder
                            </p>
                            <ul className="max-h-32 space-y-1 overflow-y-auto text-xs">
                              {removedPhotos.map((photo) => (
                                <li key={photo.id} className="flex items-center justify-between gap-2">
                                  <span className="truncate">{photo.dropbox_name ?? photo.alt}</span>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-xs"
                                    onClick={async () => {
                                      try {
                                        await restorePhoto(photo.id);
                                        setRemovedPhotos((list) => list.filter((p) => p.id !== photo.id));
                                        loadData();
                                      } catch (error) {
                                        toast({
                                          title: 'Could not restore photo',
                                          description: error instanceof Error ? error.message : 'Restore failed',
                                          variant: 'destructive',
                                        });
                                      }
                                    }}
                                  >
                                    Restore
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                    </div>
                  )}
                </SectionPanel>

                <div className="sm:hidden">{saveAlbumButton}</div>
              </div>
            </SectionPanel>

            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-light">Photos in this album</h2>
                <PhotoCount
                  total={displayPhotos.length}
                  videos={displayPhotos.filter(isVideoPhoto).length}
                  status={isDropboxAlbum ? dropboxStatus : undefined}
                  previewsSettled={isDropboxAlbum ? dropboxThumbsSettled : undefined}
                  dropboxLive={isDropboxAlbum}
                  onRefresh={() => void refreshDropbox().then(reportDropboxRefresh)}
                  refreshing={isRefreshingDropbox}
                />
              </div>
              {albumPhotos.length > 0 && (selectedAlbum.source_type === 'upload' || selectedAlbum.import_state === 'imported') && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={handleSelectAllPhotos} disabled={isSaving || selectablePhotoIds.length === 0}>
                    {selectedPhotoIds.length === selectablePhotoIds.length && selectablePhotoIds.length > 0
                      ? 'Deselect All'
                      : 'Select All'}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => openPlacementDialog('copy')}
                    disabled={selectedPhotoIds.length === 0 || isSaving}
                    title="Also show the selected photos in another album. No file is copied."
                  >
                    Copy Selected ({selectedPhotoIds.length})
                  </Button>
                  {/* A Dropbox-synced album gets its photos back on the next sync, so it only copies out. */}
                  {selectedAlbum.source_type === 'upload' && (
                    <Button
                      variant="secondary"
                      onClick={() => openPlacementDialog('move')}
                      disabled={selectedPhotoIds.length === 0 || isSaving}
                    >
                      Move Selected ({selectedPhotoIds.length})
                    </Button>
                  )}
                  {selectedAlbum.source_type === 'upload' && selectedChosenCover && (
                    <p className="basis-full text-xs text-muted-foreground">
                      The selection includes the cover chosen for this album or event. If you move it, the album or event shows its first remaining photo as cover until you choose another.
                    </p>
                  )}
                </div>
              )}
            </div>

            {displayPhotos.length > 1 && !isDropboxLoading && (
              <div className="flex items-center justify-start gap-2">
                <span className="text-xs font-medium text-muted-foreground">Sort by</span>
                <Select value={managePhotoSort} onValueChange={setManagePhotoSort}>
                  <SelectTrigger className="w-[180px]">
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

            {isDropboxLoading ? (
              <PhotoGridSkeleton />
            ) : (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                {sortedDisplayPhotos.map((photo) => {
                  const isSelectedCover = photo.isDropbox
                    ? photo.alt === albumDropboxCoverImageName
                    : photo.id === albumCoverPhotoId;
                  const isSelectedForMove = selectedPhotoIds.includes(photo.id);
                  return (
                    <div key={photo.id} className="relative">
                      <Card
                        className={`overflow-hidden transition-all ${
                          isSelectedCover ? 'ring-2 ring-emerald-500' : ''
                        } ${isSelectedForMove ? 'ring-2 ring-blue-500' : ''}`}
                      >
                        <div className="aspect-square bg-secondary">
                          <StereoThumbnail photo={photo as GalleryPhoto} />
                        </div>
                        <CardContent className="flex items-center justify-between gap-2 p-2">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[10px] font-medium leading-tight text-foreground">
                              {photo.alt || 'Untitled photo'}
                              {(photo as GalleryPhoto).extension && !(photo.alt || '').toLowerCase().endsWith(`.${(photo as GalleryPhoto).extension}`) && (
                                <span className="text-muted-foreground">.{(photo as GalleryPhoto).extension}</span>
                              )}
                            </p>
                            {(photo as GalleryPhoto).created_at && (
                              <p className="truncate text-[10px] leading-tight text-muted-foreground">
                                {new Date((photo as GalleryPhoto).created_at!).toLocaleDateString()}
                              </p>
                            )}
                            {/* Live Dropbox photos have no stored file, so they never match. */}
                            {(albumsPerFile.get((photo as GalleryPhoto).storagePath ?? '') ?? 1) > 1 && (
                              <p className="truncate text-[10px] leading-tight text-sky-600 dark:text-sky-400">
                                In {albumsPerFile.get((photo as GalleryPhoto).storagePath ?? '')} albums
                              </p>
                            )}
                          </div>
                          {!photo.isDropbox && (
                            <div className="flex shrink-0 items-center gap-1">
                              <Button
                                variant="secondary"
                                size="icon"
                                className="h-9 w-9"
                                onClick={() => setDeletingPhoto(photo)}
                                disabled={isSaving}
                                title="Delete Photo"
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </CardContent>
                      </Card>
                      {!photo.isDropbox && (
                        <div className="absolute left-2 top-2">
                          <Checkbox
                            id={`select-${photo.id}`}
                            checked={isSelectedForMove}
                            onCheckedChange={() => handleToggleSelectPhoto(photo.id)}
                            className="h-5 w-5 rounded-full border-white bg-black/30 data-[state=checked]:bg-blue-600 data-[state=checked]:text-white"
                            title="Select photo"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      {coverPicker && (
        <ObjectCoverPickerDialog
          open={!!coverPicker}
          onClose={() => setCoverPicker(null)}
          object={coverPicker}
          galleryData={galleryData}
          onSelect={handleCoverSelect}
          currentCoverPhotoId={currentCoverPhotoId}
          currentDropboxCoverName={currentDropboxCoverName}
          dropboxCoverUrls={dropboxCoverUrls}
        />
      )}

      {selectedAlbum && selectedAlbumEvent && (
        <AlbumUploadDialog
          open={isUploadDialogOpen}
          onOpenChange={setIsUploadDialogOpen}
          albumId={selectedAlbum.id}
          albumTitle={selectedAlbum.title}
          eventId={selectedAlbumEvent.id}
          ownerId={selectedAlbumEvent.owner_id}
          onUploaded={loadData}
        />
      )}

      {selectedAlbum && selectedAlbumEvent && (
        <AddVideoLinksDialog
          open={isVideoLinksDialogOpen}
          onOpenChange={setIsVideoLinksDialogOpen}
          albumId={selectedAlbum.id}
          eventId={selectedAlbumEvent.id}
          ownerId={selectedAlbumEvent.owner_id}
          onAdded={loadData}
        />
      )}

      {selectedAlbum && selectedAlbum.source_type === 'dropbox' && (
        <DropboxSyncDialog
          open={isSyncDialogOpen}
          onOpenChange={setIsSyncDialogOpen}
          albumId={selectedAlbum.id}
          albumTitle={selectedAlbum.title}
          onSynced={loadData}
        />
      )}

      <AlertDialog
        open={!!selectedEvent && !albumId && firstAlbumPromptEventId === selectedEvent.id && eventAlbums.length === 0}
        onOpenChange={(open) => !open && setFirstAlbumPromptEventId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Add an album?</AlertDialogTitle>
            <AlertDialogDescription>
              Photos go in albums. Add the first album to {selectedEvent?.title || 'this event'} now?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel>Later</AlertDialogCancel>
            <Button
              disabled={isSaving}
              onClick={() => {
                setFirstAlbumPromptEventId(null);
                handleAddAlbum();
              }}
            >
              <Plus className="h-4 w-4" />
              Add Album
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pendingLeave !== null} onOpenChange={(open) => !open && setPendingLeave(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save your changes?</AlertDialogTitle>
            <AlertDialogDescription>
              {albumId ? 'This album' : eventId ? 'This event' : 'Your photographer page'} has changes that are not saved yet.
              {!canSaveCurrentLevel && ' They cannot be saved as they are: fill in the missing details first, or leave without saving.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel disabled={isSaving}>Stay</AlertDialogCancel>
            <Button variant="outline" disabled={isSaving} onClick={() => pendingLeave && leaveTo(pendingLeave)}>
              Leave without saving
            </Button>
            <Button
              disabled={isSaving || !canSaveCurrentLevel}
              onClick={async () => {
                const to = pendingLeave;
                if (to && (await saveCurrentLevel())) leaveTo(to);
              }}
            >
              {isSaving ? 'Saving...' : 'Save and leave'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={albumPlacement !== null} onOpenChange={(open) => !open && setAlbumPlacement(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {albumPlacement?.mode === 'copy' ? 'Copy' : 'Move'} album "{albumPlacement?.album.title}"
            </DialogTitle>
            <DialogDescription>
              {albumPlacement?.mode === 'copy'
                ? isLiveDropboxAlbum(albumPlacement.album)
                  ? 'The copy shows the same Dropbox folder.'
                  : albumPlacement.album.source_type === 'dropbox'
                    ? 'The copy shows the same photos as an upload album; it does not sync with Dropbox. No file is copied, so no extra storage is used.'
                    : 'The copy shows the same photos. No file is copied, so no extra storage is used.'
                : 'The album moves with its photos and settings. Links and QR codes to its old address stop working.'}
            </DialogDescription>
          </DialogHeader>
          {albumPlacementEvents.length === 0 ? (
            <p className="text-sm text-muted-foreground">There is no other event yet. Create one first.</p>
          ) : (
            <div className="space-y-2">
              <Label>Destination Event</Label>
              <Select value={albumPlacementEventId} onValueChange={setAlbumPlacementEventId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose an event" />
                </SelectTrigger>
                <SelectContent>
                  {albumPlacementEvents.map((event) => (
                    <SelectItem key={event.id} value={event.id}>
                      {event.title}
                      {event.id === albumPlacement?.album.event_id ? ' (this event)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setAlbumPlacement(null)} disabled={isSaving}>
              Cancel
            </Button>
            <Button onClick={handleAlbumPlacement} disabled={isSaving || !albumPlacementEventId}>
              {isSaving ? 'Working...' : albumPlacement?.mode === 'copy' ? 'Copy album' : 'Move album'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isMovePhotosDialogOpen} onOpenChange={setIsMovePhotosDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {placementMode === 'copy' ? 'Copy' : 'Move'} {selectedPhotoIds.length} {selectedPhotoIds.length === 1 ? 'photo' : 'photos'}
            </DialogTitle>
            <DialogDescription>
              {placementMode === 'copy'
                ? 'The photos will also appear in the album you choose. No file is copied, so no extra storage is used.'
                : 'The photos leave this album and appear in the album you choose.'}{' '}
              Only events and albums you upload to are listed (not Dropbox albums).
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="dest-event">Destination Event</Label>
              <Select
                value={moveDestinationEventId ?? ''}
                disabled={moveDestinationEvents.length === 0}
                onValueChange={(value) => {
                  setMoveDestinationEventId(value);
                  setMoveDestinationAlbumId(null);
                }}
              >
                <SelectTrigger id="dest-event">
                  <SelectValue placeholder="Select an event" />
                </SelectTrigger>
                <SelectContent>
                  {moveDestinationEvents.map((event) => (
                    <SelectItem key={event.id} value={event.id}>
                      {event.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="dest-album">Destination Album</Label>
              <Select
                value={moveDestinationAlbumId ?? ''}
                onValueChange={(value) => setMoveDestinationAlbumId(value)}
                disabled={!moveDestinationEventId || moveDestinationAlbums.length === 0}
              >
                <SelectTrigger id="dest-album">
                  <SelectValue placeholder="Select an album" />
                </SelectTrigger>
                <SelectContent>
                  {moveDestinationAlbums.map((album) => (
                    <SelectItem key={album.id} value={album.id}>
                      {album.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {moveDestinationEvents.length === 0 && (
                <p className="text-xs text-muted-foreground">There is no other upload album yet. Add one first.</p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsMovePhotosDialogOpen(false)}>
              Cancel
            </Button>
            <Button variant="secondary" disabled={isSaving || !moveDestinationAlbumId} onClick={handleConfirmMovePhotos}>
              {placementMode === 'copy' ? (isSaving ? 'Copying...' : 'Copy') : isSaving ? 'Moving...' : 'Move'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingEvent(null);
            setDeletingAlbum(null);
            setDeletingPhoto(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            {deletingPhotoOtherAlbums > 0 ? (
              <>
                <DialogTitle>Remove image from album?</DialogTitle>
                <DialogDescription>
                  "{deleteTargetName}" will be removed from this album. (Original will not be deleted.) It stays in
                  the other {deletingPhotoOtherAlbums === 1 ? 'album' : `${deletingPhotoOtherAlbums} albums`} that show it.
                </DialogDescription>
              </>
            ) : (
              <>
                <DialogTitle>Delete {deletingEvent ? 'event' : deletingAlbum ? 'album' : 'photo'}</DialogTitle>
                <DialogDescription>
                  Are you sure you want to delete "{deleteTargetName}"?
                  {deletingEvent && ' This will delete the entire event, including all albums and photos inside it.'}
                  {deletingAlbum && ' This will delete the entire album and all photos inside it.'}
                  {deletingPhoto && ' This will permanently delete the photo.'}
                  {' '}This action cannot be undone.
                  {photosStayingElsewhere > 0 &&
                    ` ${photosStayingElsewhere} ${photosStayingElsewhere === 1 ? 'photo is' : 'photos are'} also in other albums and will stay there.`}
                </DialogDescription>
              </>
            )}
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setDeletingEvent(null);
              setDeletingAlbum(null);
              setDeletingPhoto(null);
            }}>
              Cancel
            </Button>
            <Button variant="secondary" disabled={isSaving} onClick={confirmDelete}>
              {deletingPhotoOtherAlbums > 0 ? 'Remove' : 'Yes, delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isEventDialogOpen} onOpenChange={setIsEventDialogOpen}>
        <DialogContent>
          <form onSubmit={handleCreateEvent} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Add Event</DialogTitle>
              <DialogDescription>Create a new event on your photographer page.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="new-event-title">Name</Label>
              <Input
                id="new-event-title"
                value={newEventTitle}
                onChange={(event) => {
                  setNewEventTitle(event.target.value);
                  if (!newEventSlugTouched) setNewEventSlug(makeSlug(event.target.value));
                }}
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-event-slug">Public URL slug</Label>
              <Input
                id="new-event-slug"
                value={newEventSlug}
                onChange={(event) => {
                  setNewEventSlugTouched(true);
                  setNewEventSlug(makeSlug(event.target.value));
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-event-description">Description</Label>
              <Textarea id="new-event-description" value={newEventDescription} onChange={(event) => setNewEventDescription(event.target.value)} />
            </div>
            <DialogFooter>
              <Button type="submit" variant="secondary" disabled={!newEventTitle || isSaving}>
                Create Event
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

    </div>
  );
}
