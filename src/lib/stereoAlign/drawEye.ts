import type { SourceRect } from './geometry';

/** A rectangle in the eye viewport's CSS pixels. */
export interface ViewRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  width: number;
  height: number;
}

/**
 * Where one eye lands in its viewport at a given zoom and pan.
 *
 * The same placement the viewer's CSS transform used to give the stage: the
 * fitted stage centred in the viewport, then `translate(tx, ty) scale(s)`
 * about its centre. The gesture hook's pan clamping is written against that,
 * so it carries over unchanged.
 */
export function eyeDrawRect(viewport: Size, stage: Size, scale: number, tx: number, ty: number): ViewRect {
  const w = stage.width * scale;
  const h = stage.height * scale;
  return { x: viewport.width / 2 + tx - w / 2, y: viewport.height / 2 + ty - h / 2, w, h };
}

/**
 * The part of `src` that is actually on screen, and where it goes.
 *
 * Zoomed in, most of the eye is outside the viewport. Asking drawImage for
 * only the visible part keeps each frame's resampling proportional to the
 * screen, not to the 30+ MP original. Null when nothing is visible.
 */
export function visiblePart(
  src: SourceRect,
  dest: ViewRect,
  viewport: Size,
): { src: SourceRect; dest: ViewRect } | null {
  if (!(dest.w > 0 && dest.h > 0)) return null;
  const x0 = Math.max(0, dest.x);
  const y0 = Math.max(0, dest.y);
  const x1 = Math.min(viewport.width, dest.x + dest.w);
  const y1 = Math.min(viewport.height, dest.y + dest.h);
  if (x1 <= x0 || y1 <= y0) return null;
  const kx = src.sw / dest.w;
  const ky = src.sh / dest.h;
  return {
    src: { sx: src.sx + (x0 - dest.x) * kx, sy: src.sy + (y0 - dest.y) * ky, sw: (x1 - x0) * kx, sh: (y1 - y0) * ky },
    dest: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
  };
}

export interface DrawEyeOptions {
  /** Canvas backing pixels per CSS pixel. */
  dpr: number;
  /** Right-eye rotation (degrees, CCW) and scale about the eye centre; see stereoAlign/geometry. */
  rotation?: number;
  scale?: number;
  /** 'low' while a gesture runs (smooth on phones), 'high' once it settles. */
  quality: ImageSmoothingQuality;
}

/**
 * Draws one eye straight from the original into a viewport-sized canvas, so
 * every zoom level is resampled from camera pixels to screen pixels with no
 * intermediate copy (the reason zoom used to go soft).
 */
export function drawEye(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  src: SourceRect,
  dest: ViewRect,
  viewport: Size,
  options: DrawEyeOptions,
): void {
  const { dpr, rotation = 0, scale = 1, quality } = options;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = true;
  // 'high' earns its cost shrinking (it filters out aliasing). Enlarging past
  // the camera's own pixels it only blurs them, so from there on the plain
  // bilinear filter shows the original's detail most crisply.
  const enlarging = (dest.w * dpr) / src.sw > 1;
  ctx.imageSmoothingQuality = enlarging ? 'low' : quality;

  if (rotation !== 0 || scale !== 1) {
    // Rotated or scaled right eye (rare): the model's s·R(θ) about the eye
    // centre, set up as its inverse exactly as the split does. The visible
    // crop would not be a rectangle in source space, so draw it whole.
    const cx = dest.x + dest.w / 2;
    const cy = dest.y + dest.h / 2;
    ctx.translate(cx, cy);
    ctx.rotate((-rotation * Math.PI) / 180);
    ctx.scale(1 / scale, 1 / scale);
    ctx.translate(-cx, -cy);
    ctx.drawImage(image, src.sx, src.sy, src.sw, src.sh, dest.x, dest.y, dest.w, dest.h);
    return;
  }

  const part = visiblePart(src, dest, viewport);
  if (!part) return;
  ctx.drawImage(image, part.src.sx, part.src.sy, part.src.sw, part.src.sh, part.dest.x, part.dest.y, part.dest.w, part.dest.h);
}
