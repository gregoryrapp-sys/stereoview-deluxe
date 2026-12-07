import { describe, expect, it } from 'vitest';
import { eyeDrawRect, visiblePart } from './drawEye';

const viewport = { width: 400, height: 300 };
const stage = { width: 300, height: 300 };

/** Where the old CSS `translate(tx,ty) scale(s)` (origin: stage centre) put a stage point. */
function cssTransform(px: number, py: number, s: number, tx: number, ty: number) {
  const cx = viewport.width / 2;
  const cy = viewport.height / 2;
  const left = cx - stage.width / 2;
  const top = cy - stage.height / 2;
  return { x: cx + tx + s * (left + px - cx), y: cy + ty + s * (top + py - cy) };
}

describe('eyeDrawRect', () => {
  it('centres the fitted stage at 1x', () => {
    expect(eyeDrawRect(viewport, stage, 1, 0, 0)).toEqual({ x: 50, y: 0, w: 300, h: 300 });
  });

  it.each([
    [2.5, 0, 0],
    [5, 120, -80],
    [10, -600, 900],
  ])('matches the old CSS transform at scale %s, pan (%s, %s)', (s, tx, ty) => {
    const rect = eyeDrawRect(viewport, stage, s, tx, ty);
    const topLeft = cssTransform(0, 0, s, tx, ty);
    const bottomRight = cssTransform(stage.width, stage.height, s, tx, ty);
    expect(rect.x).toBeCloseTo(topLeft.x);
    expect(rect.y).toBeCloseTo(topLeft.y);
    expect(rect.x + rect.w).toBeCloseTo(bottomRight.x);
    expect(rect.y + rect.h).toBeCloseTo(bottomRight.y);
  });
});

describe('visiblePart', () => {
  // One eye of an 8376x4112 SBS: the right half.
  const src = { sx: 4188, sy: 0, sw: 4188, sh: 4112 };

  it('uses the whole eye when it all fits', () => {
    const dest = eyeDrawRect(viewport, { width: 300, height: 294.5 }, 1, 0, 0);
    const part = visiblePart(src, dest, viewport)!;
    expect(part.src.sx).toBeCloseTo(src.sx);
    expect(part.src.sw).toBeCloseTo(src.sw);
    expect(part.dest.w).toBeCloseTo(dest.w);
  });

  it('reads only the on-screen part when zoomed, at the same mapping', () => {
    const dest = eyeDrawRect(viewport, { width: 300, height: 294.5 }, 10, 0, 0);
    const part = visiblePart(src, dest, viewport)!;
    expect(part.dest).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    // 10x on a 300 px stage: 400 screen px cover 4188 * 400 / 3000 source px, centred.
    expect(part.src.sw).toBeCloseTo((4188 * 400) / 3000);
    expect(part.src.sx + part.src.sw / 2).toBeCloseTo(src.sx + src.sw / 2);
    // Never outside the eye's own half.
    expect(part.src.sx).toBeGreaterThanOrEqual(src.sx);
    expect(part.src.sx + part.src.sw).toBeLessThanOrEqual(src.sx + src.sw);
  });

  it('is null when the eye is panned entirely off screen', () => {
    expect(visiblePart(src, { x: 500, y: 0, w: 300, h: 300 }, viewport)).toBeNull();
  });
});
