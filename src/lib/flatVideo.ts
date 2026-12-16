/**
 * Is this video an ordinary 2D picture rather than a side-by-side pair?
 *
 * QuickView accepts any video on the device. Splitting a 2D one down the
 * middle shows two unrelated halves. That includes Apple spatial videos: a
 * browser decodes only one of their two eyes, as a plain 16:9 picture, and an
 * iPhone may re-encode them on the way to the page, dropping the markers that
 * said "spatial". So the picture itself is asked: the halves of a pair show
 * the same scene, shifted sideways a little; the halves of one picture do not.
 *
 * Edges are compared, not brightness (two halves of any outdoor shot share a
 * bright top and a dark bottom). Measured on 234 of the site's stereo photos
 * and as many single eyes: 464 of 468 told apart at this threshold.
 */

const SIZE = 32;
const MAX_SHIFT = 4;
const PAIR_SIMILARITY = 0.25;
/** Below this variance a frame is a fade or a blank wall: nothing to judge by. */
const MIN_VARIANCE = 20;

/** Highest correlation of the two halves' horizontal edges over small shifts. `luma` is 2*SIZE x SIZE. */
export function halvesSimilarity(luma: Float32Array): number {
  const edge = (x: number, y: number) => luma[y * 2 * SIZE + x + 1] - luma[y * 2 * SIZE + x - 1];
  let best = -1;
  for (let dx = -MAX_SHIFT; dx <= MAX_SHIFT; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      let n = 0, sa = 0, sb = 0, ab = 0, aa = 0, bb = 0;
      for (let y = 1; y < SIZE - 1; y++) {
        for (let x = Math.max(1, 1 - dx); x < Math.min(SIZE - 1, SIZE - 1 - dx); x++) {
          const a = edge(x, y);
          const b = edge(SIZE + x + dx, y + dy);
          n++; sa += a; sb += b; ab += a * b; aa += a * a; bb += b * b;
        }
      }
      const spread = Math.sqrt((aa - (sa * sa) / n) * (bb - (sb * sb) / n));
      if (spread > 0) best = Math.max(best, (ab - (sa * sb) / n) / spread);
    }
  }
  return best;
}

/** True for 2D, false for side by side, null when this frame cannot tell. */
export function isFlatFrame(frame: CanvasImageSource, width: number, height: number): boolean | null {
  if (width <= 0 || height <= 0) return null;
  const aspect = width / height;
  // Two 4:3 or 16:9 eyes make a frame wider than any ordinary video; two
  // upright phone eyes still make one wider than it is tall.
  if (aspect > 2.6) return false;
  if (aspect < 1) return true;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE * 2;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const luma = new Float32Array(SIZE * SIZE * 2);
    let sum = 0, squares = 0;
    for (let i = 0; i < luma.length; i++) {
      luma[i] = 0.2126 * data[4 * i] + 0.7152 * data[4 * i + 1] + 0.0722 * data[4 * i + 2];
      sum += luma[i];
      squares += luma[i] * luma[i];
    }
    const mean = sum / luma.length;
    if (squares / luma.length - mean * mean < MIN_VARIANCE) return null;
    return halvesSimilarity(luma) < PAIR_SIMILARITY;
  } catch {
    return null; // pixels not readable (another site's video)
  }
}
