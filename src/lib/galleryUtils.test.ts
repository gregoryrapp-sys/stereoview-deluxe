import { describe, expect, it } from 'vitest';
import { byTitle } from './galleryUtils';

describe('byTitle', () => {
  it('sorts alphabetically, ignoring case, with numbers in natural order', () => {
    const titles = ['storm King', 'Album 10', 'misc', 'Album 2', 'Dead show'].map((title) => ({ title }));
    expect(byTitle(titles).map((t) => t.title)).toEqual(['Album 2', 'Album 10', 'Dead show', 'misc', 'storm King']);
  });

  it('leaves the original list as it was', () => {
    const titles = [{ title: 'b' }, { title: 'a' }];
    byTitle(titles);
    expect(titles[0].title).toBe('b');
  });
});
