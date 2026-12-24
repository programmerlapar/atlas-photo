import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import sharp from 'sharp';

const { getUserDataPath } = vi.hoisted(() => ({ getUserDataPath: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: getUserDataPath } }));

import { generateFaceCrop, generateThumbnail } from '../thumbnailGenerator';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'atlas-thumbnail-'));
  getUserDataPath.mockReturnValue(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('generateThumbnail', () => {
  it('creates and reuses a valid preview for a long photo path', async () => {
    const photo = join(root, `${'a'.repeat(180)}.png`);
    await sharp({
      create: { width: 10, height: 10, channels: 3, background: '#ff0000' },
    })
      .png()
      .toFile(photo);
    const thumbnail = await generateThumbnail(photo);
    expect(thumbnail).not.toBeNull();
    expect(Buffer.byteLength(basename(thumbnail!))).toBeLessThanOrEqual(255);
    expect((await sharp(thumbnail!).metadata()).format).toBe('jpeg');
    expect(await generateThumbnail(photo)).toBe(thumbnail);
  });

  it('keeps short-path cache names compatible and separates different long paths', async () => {
    const image = sharp({
      create: { width: 10, height: 10, channels: 3, background: '#0000ff' },
    });
    const short = join(root, 'short.png');
    const longA = join(root, `${'a'.repeat(180)}.png`);
    const longB = join(root, `${'b'.repeat(180)}.png`);
    const bytes = await image.png().toBuffer();
    const { writeFile } = await import('fs/promises');
    await Promise.all(
      [short, longA, longB].map((path) => writeFile(path, bytes))
    );
    const shortThumbnail = await generateThumbnail(short);
    const legacyKey = Buffer.from(short)
      .toString('base64')
      .replace(/[/+=]/g, '_');
    expect(basename(shortThumbnail!)).toBe(`${legacyKey}_500_v2.jpg`);
    const thumbnailA = await generateThumbnail(longA);
    const thumbnailB = await generateThumbnail(longB);
    expect(thumbnailA).not.toBeNull();
    expect(thumbnailB).not.toBeNull();
    expect(thumbnailA).not.toBe(thumbnailB);
  });
});

describe('generateFaceCrop', () => {
  it('creates a cached crop and leaves the original photo bytes unchanged', async () => {
    const photo = join(root, 'face-source.png');
    await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#ff0000' },
    })
      .png()
      .toFile(photo);
    const originalBytes = await import('fs/promises').then(({ readFile }) =>
      readFile(photo)
    );

    const crop = await generateFaceCrop(photo, [0.25, 0.2, 0.5, 0.5]);

    expect(crop).not.toBeNull();
    expect((await sharp(crop!).metadata()).format).toBe('jpeg');
    expect(await import('fs/promises').then(({ readFile }) => readFile(photo))).toEqual(
      originalBytes
    );
    expect(await generateFaceCrop(photo, [0.25, 0.2, 0.5, 0.5])).toBe(crop);
  });
});
