import { describe, expect, it } from 'vitest';
import { crc32, zipBytes } from './zip';

describe('zip', () => {
  it('computes CRC-32', () => {
    expect(crc32(new TextEncoder().encode('hello'))).toBe(0x3610a686);
  });

  it('writes stored entries with a central directory', () => {
    const bytes = zipBytes([
      { path: 'a.txt', text: 'hello' },
      { path: 'dir/ü.js', text: 'x' }
    ]);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const end = bytes.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const cdOffset = view.getUint32(end + 16, true);
    expect(view.getUint32(cdOffset, true)).toBe(0x02014b50);
    expect(view.getUint32(14, true)).toBe(0x3610a686);
  });
});
