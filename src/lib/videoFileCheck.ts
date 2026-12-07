/**
 * Reads an MP4/MOV's box headers - a few kilobytes, never the video - to say
 * whether it will start quickly when streamed:
 *
 * - Fast start: the index (`moov`) must come before the picture data
 *   (`mdat`). When it sits at the end, a browser has to fetch the end of a
 *   several-hundred-megabyte file before showing the first frame.
 * - Bitrate: above about 12 Mbit/s a phone on an ordinary connection stalls.
 */

export type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

export interface VideoFileFacts {
  /** null when the file's boxes could not be read (not an MP4/MOV). */
  fastStart: boolean | null;
  durationSeconds: number | null;
  /** Average bits per second over the whole file. */
  bitrate: number | null;
}

/** Above this a web export is suggested. */
export const HIGH_BITRATE = 12_000_000;
/** Stop walking a damaged file after this many boxes. */
const MAX_BOXES = 64;

const typeAt = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

function readUint64(view: DataView, at: number): number {
  return view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);
}

/** Duration from the movie header (`mvhd`), the first box inside `moov`. */
async function readDuration(read: ReadRange, moovStart: number, moovEnd: number): Promise<number | null> {
  let at = moovStart + 8;
  for (let i = 0; i < MAX_BOXES && at + 8 <= moovEnd; i++) {
    const head = await read(at, 8);
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const size = view.getUint32(0);
    if (typeAt(head, 4) === 'mvhd') {
      const body = await read(at + 8, 32);
      const b = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const version = body[0];
      const timescale = version === 1 ? b.getUint32(20) : b.getUint32(12);
      const duration = version === 1 ? readUint64(b, 24) : b.getUint32(16);
      return timescale > 0 && duration > 0 ? duration / timescale : null;
    }
    if (size < 8) return null;
    at += size;
  }
  return null;
}

export async function inspectVideoFile(read: ReadRange, fileSize: number): Promise<VideoFileFacts> {
  const facts: VideoFileFacts = { fastStart: null, durationSeconds: null, bitrate: null };
  let at = 0;
  let moov: { start: number; end: number } | null = null;
  let sawMdat = false;
  try {
    for (let i = 0; i < MAX_BOXES && at + 8 <= fileSize; i++) {
      const head = await read(at, 16);
      if (head.length < 8) break;
      const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
      let size = view.getUint32(0);
      const type = typeAt(head, 4);
      if (i === 0 && type !== 'ftyp' && type !== 'wide' && type !== 'free' && type !== 'mdat' && type !== 'moov') {
        return facts; // not an MP4/MOV
      }
      if (size === 1) size = head.length >= 16 ? readUint64(view, 8) : 0;
      else if (size === 0) size = fileSize - at;
      if (size < 8) break;
      if (type === 'moov') {
        moov = { start: at, end: at + size };
        facts.fastStart = !sawMdat;
        break;
      }
      if (type === 'mdat') sawMdat = true;
      at += size;
    }
    if (moov) {
      facts.durationSeconds = await readDuration(read, moov.start, moov.end);
      if (facts.durationSeconds) facts.bitrate = (fileSize * 8) / facts.durationSeconds;
    }
  } catch {
    // A truncated or odd file: report what is known.
  }
  return facts;
}

export function readFileRange(file: Blob): ReadRange {
  return async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
}

/** Advice for the photographer, or null when the file is fine for streaming. */
export function videoFileAdvice(facts: VideoFileFacts): string | null {
  const problems: string[] = [];
  if (facts.fastStart === false) {
    problems.push('not saved for web streaming, so it waits for the end of the file before playing');
  }
  if (facts.bitrate !== null && facts.bitrate > HIGH_BITRATE) {
    problems.push(`very high quality (${Math.round(facts.bitrate / 1_000_000)} Mbit/s), so it may stutter on phones`);
  }
  if (problems.length === 0) return null;
  return `This video is ${problems.join(', and ')}. For smooth viewing, export it with "Optimize for web" (Fast Start) on, H.264 or HEVC at 6-8 Mbit/s, same size. It can still be uploaded as it is.`;
}
