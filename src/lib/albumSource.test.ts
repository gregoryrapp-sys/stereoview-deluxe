import { describe, expect, it } from 'vitest';
import { albumSourceKind, dropboxFolderLinkProblem } from './albumSource';

describe('dropboxFolderLinkProblem', () => {
  it('accepts shared folder links', () => {
    expect(dropboxFolderLinkProblem('https://www.dropbox.com/scl/fo/yqaacw6o680r8w4za4bzi/AEdcdEj?rlkey=abc&dl=0')).toBeNull();
    expect(dropboxFolderLinkProblem('  https://dropbox.com/sh/abc123/XYZ?dl=0 ')).toBeNull();
  });

  it('rejects a folder name typed instead of a link', () => {
    expect(dropboxFolderLinkProblem('9-Brunch')).toMatch(/not a link/);
  });

  it('rejects empty input, other hosts and http', () => {
    expect(dropboxFolderLinkProblem('   ')).toMatch(/Paste/);
    expect(dropboxFolderLinkProblem('https://drive.google.com/drive/folders/x')).toMatch(/not a Dropbox link/);
    expect(dropboxFolderLinkProblem('http://www.dropbox.com/scl/fo/a/b')).toMatch(/not a Dropbox link/);
  });

  it('explains a single-file link', () => {
    expect(dropboxFolderLinkProblem('https://www.dropbox.com/scl/fi/a3453y95d4iofm37n23sg/Robert-Plant-Spatial.mp4?rlkey=x&dl=0')).toMatch(/single file/);
    expect(dropboxFolderLinkProblem('https://www.dropbox.com/s/abc/photo.jpg?dl=0')).toMatch(/single file/);
  });

  it('rejects other Dropbox pages', () => {
    expect(dropboxFolderLinkProblem('https://www.dropbox.com/home/Photos/9-Brunch')).toMatch(/not a shared folder link/);
  });
});

describe('albumSourceKind', () => {
  it('names uploaded, live and imported albums', () => {
    expect(albumSourceKind({ source_type: 'upload', import_state: null })).toBe('upload');
    expect(albumSourceKind({ source_type: 'dropbox', import_state: 'live' })).toBe('dropbox-live');
    expect(albumSourceKind({ source_type: 'dropbox', import_state: null })).toBe('dropbox-live');
    expect(albumSourceKind({ source_type: 'dropbox', import_state: 'imported' })).toBe('dropbox-sync');
  });

  it('keeps an album live until its import succeeds', () => {
    expect(albumSourceKind({ source_type: 'dropbox', import_state: 'importing' })).toBe('dropbox-live');
    expect(albumSourceKind({ source_type: 'dropbox', import_state: 'failed' })).toBe('dropbox-live');
  });
});
