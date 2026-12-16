import { describe, expect, it } from 'vitest';
import { halvesSimilarity, isFlatFrame } from './flatVideo';

/** A fixed random scene, 3x3-smoothed, so it has edges like a picture. */
function scene(seed: number) {
  let state = seed;
  const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648) * 255;
  const raw = Array.from({ length: 40 * 40 }, random);
  return (x: number, y: number) => {
    let sum = 0;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) sum += raw[((y + j) % 40) * 40 + ((x + i) % 40)];
    return sum / 9;
  };
}
const frame = (left: (x: number, y: number) => number, right: (x: number, y: number) => number) => {
  const luma = new Float32Array(64 * 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) luma[y * 64 + x] = x < 32 ? left(x, y) : right(x - 32, y);
  return luma;
};

describe('telling 2D from side by side', () => {
  it('recognises a pair whose eyes are shifted sideways', () => {
    const a = scene(1);
    expect(halvesSimilarity(frame(a, (x, y) => a(x + 3, y)))).toBeGreaterThan(0.9);
  });

  it('finds no likeness between two different pictures', () => {
    expect(halvesSimilarity(frame(scene(1), scene(99)))).toBeLessThan(0.25);
  });

  it('needs no picture for shapes that can only be one or the other', () => {
    const none = null as unknown as CanvasImageSource;
    expect(isFlatFrame(none, 3840, 1080)).toBe(false); // two 16:9 eyes
    expect(isFlatFrame(none, 1080, 1920)).toBe(true); // an upright phone video
    expect(isFlatFrame(none, 0, 0)).toBeNull();
  });
});
