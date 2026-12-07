import { useLayoutEffect, useRef } from 'react';
import type { SourceRect } from '@/lib/stereoAlign/geometry';
import { drawEye, eyeDrawRect, type Size } from '@/lib/stereoAlign/drawEye';
import { cn } from '@/lib/utils';

interface EyeCanvasProps {
  /** The decoded full-resolution side-by-side original. */
  image: HTMLImageElement;
  /** This eye's rectangle in the original (computeEyeRects). */
  src: SourceRect;
  /** Right-eye rotation / scale from the alignment; 0 and 1 for the left. */
  rotation?: number;
  alignScale?: number;
  /** The eye's viewport (half the screen side by side, all of it in 2D), CSS px. */
  viewport: Size;
  /** The eye fitted into the viewport at 1x, CSS px. */
  stage: Size;
  /** Zoom and pan from the gesture hook. */
  scale: number;
  translateX: number;
  translateY: number;
  /** True while a pinch or pan is in flight. */
  moving: boolean;
  className?: string;
  label?: string;
}

/**
 * One eye, drawn from the original on every zoom and pan.
 *
 * The canvas is the size of the eye's viewport in device pixels, and each
 * frame resamples the visible part of the original straight onto it. Zoom
 * therefore shows real camera detail at any level, instead of enlarging a
 * screen-sized copy (how sbs-iphone-viewer stays sharp past 500%).
 */
export function EyeCanvas({
  image,
  src,
  rotation = 0,
  alignScale = 1,
  viewport,
  stage,
  scale,
  translateX,
  translateY,
  moving,
  className,
  label,
}: EyeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Drawn in a layout effect, so a gesture frame and its pixels land in the
  // same paint.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !(viewport.width > 0 && viewport.height > 0)) return;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
    const width = Math.round(viewport.width * dpr);
    const height = Math.round(viewport.height * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawEye(ctx, image, src, eyeDrawRect(viewport, stage, scale, translateX, translateY), viewport, {
      dpr,
      rotation,
      scale: alignScale,
      quality: moving ? 'low' : 'high',
    });
  }, [image, src, rotation, alignScale, viewport, stage, scale, translateX, translateY, moving]);

  // Free the backing store when the eye goes (iOS counts canvas memory).
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={label}
      className={cn('pointer-events-none', className)}
      style={{ width: viewport.width, height: viewport.height }}
    />
  );
}
