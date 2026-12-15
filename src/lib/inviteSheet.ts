/**
 * The QR invite: one landscape picture with the page's title, its QR code,
 * how to view it and the address, after the photographer's own printed
 * sheet. Drawn as an image so it can be sent, saved or printed alike.
 */

export type InviteLevel = 'album' | 'event' | 'gallery';

export const INVITE_WIDTH = 2400;
export const INVITE_HEIGHT = 1800;

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

/** The photographer's own wording; only the third step depends on the page. */
export function inviteSteps(level: InviteLevel): string[] {
  const open = {
    album: 'Click on a picture to see the stereo pair',
    event: 'Click on an album, then picture to see the stereo pair',
    gallery: 'Click on an event, then album, then picture to see the stereo pair',
  }[level];
  return [
    'Scan QR Code',
    'Hold phone horizontally',
    open,
    'Place 3D viewer over phone, centered and squared on the pair',
    'Pinch zoom and pan as desired',
    'Swipe, or click arrows, to see the next or previous picture',
    'The more time you spend on a single picture, the more your brain “sees” the space',
    'If you are seeing double, there is an adjustment at the bottom left to move the pictures closer together or farther apart',
    '2D pictures can be viewed by holding phone vertically',
    'They can be saved or shared by clicking the share icon',
  ];
}

/** The address as people read it: no https:// or www. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}

/** Breaks text into lines no wider than `maxWidth`; a single long word keeps its own line. */
export function wrapText(text: string, maxWidth: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const longer = line ? `${line} ${word}` : word;
    if (line && measure(longer) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = longer;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** The largest size, from `max` down to `min`, at which the text takes at most `maxLines` lines. */
function fitText(ctx: CanvasRenderingContext2D, text: string, weight: number, max: number, min: number, width: number, maxLines: number) {
  for (let size = max; ; size -= 4) {
    ctx.font = `${weight} ${size}px ${FONT}`;
    const lines = wrapText(text, width, (t) => ctx.measureText(t).width);
    const fits = lines.length <= maxLines && lines.every((line) => ctx.measureText(line).width <= width);
    if (fits || size <= min) return { size, lines: lines.slice(0, maxLines) };
  }
}

/** A phone on its side showing a pair, with a two-lens viewer in front of it. */
function drawViewer(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = '#111';
  ctx.fillStyle = '#fff';
  ctx.lineWidth = 7;
  ctx.lineJoin = 'round';
  const box = (bx: number, by: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h, r);
    ctx.fill();
    ctx.stroke();
  };
  box(0, 0, 560, 270, 34);
  box(34, 40, 240, 190, 6);
  box(286, 40, 240, 190, 6);
  // The same hill in both pictures, slightly shifted: a stereo pair.
  for (const [px, shift] of [[34, 0], [286, -12]]) {
    ctx.beginPath();
    ctx.moveTo(px + 20, 210);
    ctx.lineTo(px + 110 + shift, 100);
    ctx.lineTo(px + 160 + shift, 160);
    ctx.lineTo(px + 185 + shift, 135);
    ctx.lineTo(px + 222, 210);
    ctx.stroke();
  }
  // Viewer: two lenses in a frame with a dip for the nose.
  ctx.beginPath();
  ctx.roundRect(90, 190, 380, 170, 60);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(250, 360);
  ctx.quadraticCurveTo(280, 290, 310, 360);
  ctx.fill();
  ctx.stroke();
  for (const cx of [180, 380]) {
    ctx.beginPath();
    ctx.arc(cx, 272, 56, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawInviteSheet(
  ctx: CanvasRenderingContext2D,
  { title, url, level, qr }: { title: string; url: string; level: InviteLevel; qr: CanvasImageSource },
) {
  const W = INVITE_WIDTH;
  const H = INVITE_HEIGHT;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 8;
  ctx.strokeRect(40, 40, W - 80, H - 80);

  ctx.fillStyle = '#111';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'center';
  const heading = fitText(ctx, title, 900, 150, 72, W - 280, 2);
  ctx.font = `900 ${heading.size}px ${FONT}`;
  const headingTop = heading.lines.length > 1 ? 170 : 220;
  heading.lines.forEach((line, i) => ctx.fillText(line, W / 2, headingTop + i * heading.size * 1.1));

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(qr, 120, 350, 800, 800);
  ctx.imageSmoothingEnabled = true;
  drawViewer(ctx, 240, 1225);

  // Instructions: as large as lets all of them fit beside the code.
  ctx.textAlign = 'left';
  const left = 1010;
  const width = W - left - 130;
  const top = 350;
  const bottom = 1560;
  const steps = inviteSteps(level);
  let size = 60;
  let wrapped: string[][] = [];
  for (; size > 34; size -= 2) {
    ctx.font = `400 ${size}px ${FONT}`;
    wrapped = steps.map((step) => wrapText(step, width - size, (t) => ctx.measureText(t).width));
    const height = wrapped.reduce((sum, lines) => sum + lines.length * size * 1.2 + size * 0.45, 0);
    if (height <= bottom - top) break;
  }
  let y = top + size * 0.8;
  for (const lines of wrapped) {
    ctx.fillText('•', left, y);
    for (const line of lines) {
      ctx.fillText(line, left + size * 0.7, y);
      y += size * 1.2;
    }
    y += size * 0.45;
  }

  ctx.textAlign = 'center';
  const address = displayUrl(url);
  let addressSize = 60;
  ctx.font = `600 ${addressSize}px ${FONT}`;
  while (addressSize > 28 && ctx.measureText(address).width > W - 240) {
    addressSize -= 2;
    ctx.font = `600 ${addressSize}px ${FONT}`;
  }
  ctx.fillText(address, W / 2, 1700);
}
