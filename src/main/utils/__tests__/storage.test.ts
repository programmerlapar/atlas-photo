import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const { getUserDataPath, mockMkdir, writeFileCalls, actualMkdir } = vi.hoisted(
  () => ({
    getUserDataPath: vi.fn(),
    mockMkdir: vi.fn(),
    writeFileCalls: [] as unknown[][],
    actualMkdir: {
      current: undefined as typeof import('fs/promises').mkdir | undefined,
    },
  })
);

vi.mock('electron', () => ({ app: { getPath: getUserDataPath } }));
vi.mock('fs/promises', async () => {
  const actual =
    await vi.importActual<typeof import('fs/promises')>('fs/promises');
  actualMkdir.current = actual.mkdir;

  return {
    ...actual,
    mkdir: mockMkdir,
    writeFile: (...args: Parameters<typeof actual.writeFile>) => {
      writeFileCalls.push(args);
      return actual.writeFile(...args);
    },
  };
});

import { Storage } from '../storage';

let workspace: string;
let releaseMkdir: (() => void) | undefined;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'atlas-storage-'));
  getUserDataPath.mockReturnValue(join(workspace, 'user-data'));
  writeFileCalls.length = 0;
  mockMkdir.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      releaseMkdir = resolve;
    });
    return actualMkdir.current!(join(workspace, 'user-data', 'storage'), {
      recursive: true,
    });
  });
});

afterEach(() => {
  mockMkdir.mockReset();
  rmSync(workspace, { recursive: true, force: true });
});

describe('Storage', () => {
  it('waits for the storage directory before its first persistence write', async () => {
    const storage = new Storage();

    const setPromise = storage.set('albums', ['summer']);

    expect(writeFileCalls).toHaveLength(0);
    expect(releaseMkdir).toBeDefined();
    releaseMkdir!();

    await setPromise;

    expect(writeFileCalls).toHaveLength(1);
    await expect(storage.get<string[]>('albums')).resolves.toEqual(['summer']);
  });
});
