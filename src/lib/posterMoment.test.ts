import { describe, expect, it } from 'vitest';
import { pickPosterMoment, posterMoments } from './makeThumbnail';

describe('posterMoments', () => {
  it('tries 1, 3, 5 and 10 seconds in a long video', () => {
    expect(posterMoments(548.7)).toEqual([1, 3, 5, 10]);
  });
  it('keeps only the moments inside a short video', () => {
    expect(posterMoments(4)).toEqual([1, 3]);
  });
  it('takes the middle of a video shorter than a second', () => {
    expect(posterMoments(0.8)).toEqual([0.4]);
  });
});

describe('pickPosterMoment', () => {
  it('skips a fade from black (Robert Plant: 13 at 1 s, 77 at 3 s)', () => {
    expect(pickPosterMoment([{ at: 1, brightness: 13.5 }, { at: 3, brightness: 77.5 }])).toBe(3);
  });
  it('falls back to the brightest moment when all are dark', () => {
    expect(
      pickPosterMoment([
        { at: 1, brightness: 5 },
        { at: 3, brightness: 22 },
        { at: 5, brightness: 12 },
      ]),
    ).toBe(3);
  });
  it('takes a frame it cannot judge as it is', () => {
    expect(pickPosterMoment([{ at: 1, brightness: null }])).toBe(1);
  });
});
