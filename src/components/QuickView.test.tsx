import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const auth = { user: null as { id: string } | null };
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/lib/makeThumbnail', () => ({
  makeSbsThumbnail: vi.fn(async () => ({ blob: new Blob(['t']) })),
  makeSbsVideoThumbnail: vi.fn(async () => ({ blob: new Blob(['t']) })),
}));
vi.mock('@/lib/spatial/convertSpatial', () => ({ convertSpatialToSbs: vi.fn() }));
const uploadSbsPhoto = vi.fn(async (_: { file: File; albumId: string }) => {});
vi.mock('@/services/galleryService', () => ({
  uploadSbsPhoto: (args: { file: File; albumId: string }) => uploadSbsPhoto(args),
  uploadSbsVideo: vi.fn(),
}));
const ensureTemporaryAlbum = vi.fn(async () => ({ eventId: 'e1', albumId: 'a1', title: '2027-12-14' }));
vi.mock('@/services/temporaryAlbum', () => ({
  ensureTemporaryAlbum: () => ensureTemporaryAlbum(),
  temporaryAlbumTitle: () => '2027-12-14',
  TEMPORARY_EVENT_TITLE: 'TEMPORARY',
}));
vi.mock('@/components/SmartViewer', () => ({
  default: ({ photo, onClose, onNext }: { photo: { alt: string }; onClose: () => void; onNext: () => void }) => (
    <div data-testid="viewer">
      {photo.alt}
      <button onClick={onNext}>next</button>
      <button onClick={onClose}>close viewer</button>
    </div>
  ),
}));

import { makeSbsVideoThumbnail } from '@/lib/makeThumbnail';
import QuickViewProvider, { QuickViewButton } from './QuickView';

const file = (name: string, lastModified = 1) => new File([name], name, { type: 'image/jpeg', lastModified });
const choose = (...files: File[]) => fireEvent.change(screen.getByLabelText('QuickView files'), { target: { files } });
const grid = () => screen.getByRole('dialog', { name: 'QuickView' });
const tiles = () => within(grid()).queryAllByRole('button').map((b) => b.textContent).filter((t) => /\.jpg$/.test(t ?? ''));

function setup() {
  render(
    <MemoryRouter>
      <QuickViewProvider>
        <QuickViewButton />
      </QuickViewProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'QuickView' }));
}

describe('QuickView', () => {
  beforeEach(() => {
    auth.user = null;
    vi.clearAllMocks();
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:${n++}`);
    URL.revokeObjectURL = vi.fn();
  });

  it('shows a set as a grid sorted by file name, and pages in that order', async () => {
    setup();
    choose(file('b10.jpg'), file('b2.jpg'), file('a.jpg'));
    await waitFor(() => expect(tiles()).toEqual(['a.jpg', 'b2.jpg', 'b10.jpg']));
    expect(screen.queryByTestId('viewer')).toBeNull();

    fireEvent.click(within(grid()).getByText('a.jpg'));
    expect(screen.getByTestId('viewer')).toHaveTextContent('a.jpg');
    fireEvent.click(screen.getByText('next'));
    expect(screen.getByTestId('viewer')).toHaveTextContent('b2.jpg');
    fireEvent.click(screen.getByText('close viewer'));
    expect(screen.queryByTestId('viewer')).toBeNull();
    expect(tiles()).toHaveLength(3);
  });

  it('opens a single file straight in the viewer, with the grid behind it', async () => {
    setup();
    choose(file('one.jpg'));
    expect(await screen.findByTestId('viewer')).toHaveTextContent('one.jpg');
    fireEvent.click(screen.getByText('close viewer'));
    expect(tiles()).toEqual(['one.jpg']);
  });

  it('keeps the files after closing, until Clear, and never lists one twice', async () => {
    setup();
    choose(file('a.jpg'), file('b.jpg'));
    await waitFor(() => expect(tiles()).toHaveLength(2));
    fireEvent.click(within(grid()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'QuickView' }));
    expect(tiles()).toEqual(['a.jpg', 'b.jpg']);
    choose(file('b.jpg'), file('c.jpg'));
    await waitFor(() => expect(tiles()).toEqual(['a.jpg', 'b.jpg', 'c.jpg']));

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(tiles()).toEqual([]);
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it('offers the temporary album only when signed in', async () => {
    setup();
    choose(file('a.jpg'), file('b.jpg'));
    await waitFor(() => expect(tiles()).toHaveLength(2));
    expect(screen.queryByText('Save to temporary album')).toBeNull();
  });

  it('saves the set, and later only what is new', async () => {
    auth.user = { id: 'owner' };
    setup();
    choose(file('a.jpg'), file('b.jpg'));
    await waitFor(() => expect(tiles()).toHaveLength(2));

    fireEvent.click(screen.getByText('Save to temporary album'));
    expect(ensureTemporaryAlbum).not.toHaveBeenCalled(); // nothing made until Upload
    fireEvent.click(await screen.findByRole('button', { name: /Upload 2 files/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
    expect(uploadSbsPhoto).toHaveBeenCalledTimes(2);
    expect(uploadSbsPhoto.mock.calls[0][0].albumId).toBe('a1');
    expect(await screen.findByRole('link', { name: 'Open album' })).toHaveAttribute('href', '/manage/events/e1/albums/a1');

    choose(file('c.jpg'));
    fireEvent.click(await screen.findByText('Save to temporary album'));
    expect(await screen.findByRole('button', { name: /Upload 1 file/ })).toBeInTheDocument();
  });

  it('never offers videos for the temporary album', async () => {
    auth.user = { id: 'u1' };
    setup();
    const video = new File(['v'], 'clip.mp4', { type: 'video/mp4', lastModified: 2 });
    const second = new File(['w'], 'clip2.mp4', { type: 'video/mp4', lastModified: 3 });
    choose(video, second);
    await waitFor(() => expect(within(grid()).getByText('clip.mp4')).toBeInTheDocument());
    expect(within(grid()).queryByRole('button', { name: /temporary album/ })).toBeNull();

    choose(file('a.jpg'));
    fireEvent.click(await within(grid()).findByRole('button', { name: 'Save photos to temporary album' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Upload 1/ }));
    await waitFor(() => expect(uploadSbsPhoto).toHaveBeenCalledTimes(1));
    expect(uploadSbsPhoto.mock.calls[0][0].file.name).toBe('a.jpg');
  });

  it('makes no previews while a video is open', async () => {
    setup();
    choose(new File(['v'], 'clip.mp4', { type: 'video/mp4', lastModified: 2 }));
    await screen.findByTestId('viewer');
    expect(makeSbsVideoThumbnail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('close viewer'));
    await waitFor(() => expect(makeSbsVideoThumbnail).toHaveBeenCalledTimes(1));
  });
});
