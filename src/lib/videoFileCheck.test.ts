import { describe, expect, it } from 'vitest';
import { inspectVideoFile, videoFileAdvice, type ReadRange } from './videoFileCheck';

function box(type: string, body: Uint8Array | number): Uint8Array {
  const content = typeof body === 'number' ? new Uint8Array(body) : body;
  const out = new Uint8Array(8 + content.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  out.set(content, 8);
  return out;
}

function mvhd(timescale: number, duration: number): Uint8Array {
  const body = new Uint8Array(100);
  const view = new DataView(body.buffer);
  view.setUint32(12, timescale);
  view.setUint32(16, duration);
  return box('mvhd', body);
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const reader = (bytes: Uint8Array): ReadRange => async (offset, length) => bytes.slice(offset, offset + length);

describe('inspectVideoFile', () => {
  it('sees a fast-start file and its bitrate', async () => {
    const file = concat(box('ftyp', 16), box('moov', mvhd(1000, 2000)), box('mdat', 1000));
    const facts = await inspectVideoFile(reader(file), file.length);
    expect(facts.fastStart).toBe(true);
    expect(facts.durationSeconds).toBe(2);
    expect(facts.bitrate).toBe((file.length * 8) / 2);
  });

  it('sees an index at the end', async () => {
    const file = concat(box('ftyp', 16), box('mdat', 1000), box('moov', mvhd(600, 600)));
    const facts = await inspectVideoFile(reader(file), file.length);
    expect(facts.fastStart).toBe(false);
    expect(facts.durationSeconds).toBe(1);
  });

  it('gives up quietly on something that is not an MP4', async () => {
    const file = new TextEncoder().encode('this is not a video at all');
    expect(await inspectVideoFile(reader(file), file.length)).toEqual({ fastStart: null, durationSeconds: null, bitrate: null });
  });
});

describe('videoFileAdvice', () => {
  it('stays quiet for a file that streams well', () => {
    expect(videoFileAdvice({ fastStart: true, durationSeconds: 60, bitrate: 8_000_000 })).toBeNull();
    expect(videoFileAdvice({ fastStart: null, durationSeconds: null, bitrate: null })).toBeNull();
  });

  it('names both problems', () => {
    const advice = videoFileAdvice({ fastStart: false, durationSeconds: 60, bitrate: 15_400_000 });
    expect(advice).toMatch(/not saved for web streaming/);
    expect(advice).toMatch(/15 Mbit\/s/);
    expect(advice).toMatch(/Optimize for web/);
  });
});
