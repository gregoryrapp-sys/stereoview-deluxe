import { describe, expect, it } from 'vitest';
import { displayUrl, inviteSteps, wrapText } from './inviteSheet';

describe('invite sheet', () => {
  it('shows the address without the protocol or www', () => {
    expect(displayUrl('https://www.3dviewster.com/gregoryrapp/trip/')).toBe('3dviewster.com/gregoryrapp/trip');
  });

  it('tells people what to click on the page the code opens', () => {
    expect(inviteSteps('album')[2]).toBe('Click on a picture to see the stereo pair');
    expect(inviteSteps('event')[2]).toContain('Click on an album, then picture');
    expect(inviteSteps('gallery')[2]).toContain('Click on an event');
  });

  it('wraps at the width and never drops a word', () => {
    const measure = (text: string) => text.length;
    expect(wrapText('one two three four', 9, measure)).toEqual(['one two', 'three', 'four']);
    expect(wrapText('unbreakablelongword ok', 5, measure)).toEqual(['unbreakablelongword', 'ok']);
    expect(wrapText('  ', 5, measure)).toEqual([]);
  });
});
