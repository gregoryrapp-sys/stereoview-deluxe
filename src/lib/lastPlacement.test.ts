import { describe, expect, it } from 'vitest';
import { readLastPlacement, writeLastPlacement } from './lastPlacement';

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

describe('last Copy/Move destination', () => {
  it('reads back what was written', () => {
    const storage = memoryStorage();
    writeLastPlacement({ eventId: 'e1', albumId: 'a1' }, storage);
    expect(readLastPlacement(storage)).toEqual({ eventId: 'e1', albumId: 'a1' });
  });

  it('is null when nothing or rubbish is stored', () => {
    const storage = memoryStorage();
    expect(readLastPlacement(storage)).toBeNull();
    storage.setItem('svd:last-placement', '{oops');
    expect(readLastPlacement(storage)).toBeNull();
  });
});
