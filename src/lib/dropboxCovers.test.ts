import { describe, expect, it, vi } from 'vitest';
import type { AlbumRecord } from '@/types/database';

vi.mock('@/services/galleryService', () => ({ fetchDropboxFolderCover: vi.fn() }));
vi.mock('@/lib/dropboxVideoPoster', () => ({ dropboxCoverBlob: vi.fn() }));

import { eventCoverSources, loadDropboxCovers, type DropboxCoverSource } from './dropboxCovers';

const job = (key: string, ...folders: string[]) => ({ key, sources: (folders.length ? folders : [key]).map((folderUrl) => ({ folderUrl })) });
const picture = (name: string) => ({ blob: new Blob([name]), name });

describe('loadDropboxCovers', () => {
  it('shows each cover as it arrives, not when the slowest is done', async () => {
    let finishSlow = () => {};
    const load = ({ folderUrl }: DropboxCoverSource) =>
      folderUrl === 'slow'
        ? new Promise<ReturnType<typeof picture>>((resolve) => { finishSlow = () => resolve(picture('slow')); })
        : Promise.resolve(picture(folderUrl));
    const shown: string[] = [];
    const done = loadDropboxCovers([job('slow'), job('quick')], (key) => shown.push(key), { load });
    await vi.waitFor(() => expect(shown).toEqual(['quick']));
    finishSlow();
    await done;
    expect(shown).toEqual(['quick', 'slow']);
  });

  it('tries a failed cover again, and gives up after the last try', async () => {
    const tries: Record<string, number> = {};
    const load = vi.fn(async ({ folderUrl }: DropboxCoverSource) => {
      tries[folderUrl] = (tries[folderUrl] ?? 0) + 1;
      if (folderUrl === 'dead' || (folderUrl === 'busy' && tries.busy < 2)) throw new Error('429');
      return picture(folderUrl);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const shown: string[] = [];
    await loadDropboxCovers([job('busy'), job('dead'), job('fine')], (key) => shown.push(key), { load, retryDelays: [0, 0] });
    expect(shown.sort()).toEqual(['busy', 'fine']);
    expect(tries).toEqual({ busy: 2, dead: 3, fine: 1 });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('falls back to the next album when one is empty or its link is dead', async () => {
    const load = async ({ folderUrl }: DropboxCoverSource) => {
      if (folderUrl === 'dead') throw new Error('gone');
      return folderUrl === 'empty' ? null : picture(folderUrl);
    };
    const shown: string[] = [];
    await loadDropboxCovers([job('event', 'dead', 'empty', 'good')], (_, cover) => shown.push(cover.name), { load, retryDelays: [] });
    expect(shown).toEqual(['good']);
  });

  it('hands over nothing once the page has been left', async () => {
    const onCover = vi.fn();
    await loadDropboxCovers([job('a')], onCover, { load: async () => picture('a'), isCancelled: () => true });
    expect(onCover).not.toHaveBeenCalled();
  });
});

describe('eventCoverSources', () => {
  it('uses the Live Dropbox albums of the event, by their chosen cover', () => {
    const album = (over: Partial<AlbumRecord>) =>
      ({ event_id: 'e1', source_type: 'dropbox', import_state: 'live', dropbox_folder_url: 'f', dropbox_cover_image_name: null, ...over }) as AlbumRecord;
    expect(
      eventCoverSources('e1', [
        album({ source_type: 'upload', dropbox_folder_url: null }),
        album({ import_state: 'imported' }),
        album({ event_id: 'other' }),
        album({ dropbox_folder_url: 'wedding', dropbox_cover_image_name: 'DSC_0001.jpg' }),
      ]),
    ).toEqual([{ folderUrl: 'wedding', fileName: 'DSC_0001.jpg' }]);
  });
});
