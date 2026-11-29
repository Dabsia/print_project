import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { afterAll, describe, expect, it } from 'vitest';
import { FileNotFoundError, localFileStore } from '../src/lib/fileStore.js';

const dirs: string[] = [];
async function tempStore() {
  const dir = await mkdtemp(path.join(tmpdir(), 'ysp-store-'));
  dirs.push(dir);
  return { dir, store: localFileStore(dir) };
}
afterAll(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

describe('local file store', () => {
  it('stores, reads back and deletes a file', async () => {
    const { dir, store } = await tempStore();
    await store.put('documents/user-1/file-1', Buffer.from('hello'), 'application/pdf');

    expect(await text(await store.get('documents/user-1/file-1'))).toBe('hello');
    // Only the owner of the server process can read uploaded files.
    expect((await stat(path.join(dir, 'documents/user-1/file-1'))).mode & 0o777).toBe(0o600);
    // No half-written temporary files left behind.
    expect(await readdir(path.join(dir, 'documents/user-1'))).toEqual(['file-1']);

    await store.delete('documents/user-1/file-1');
    await expect(store.get('documents/user-1/file-1')).rejects.toBeInstanceOf(FileNotFoundError);
    // Deleting again is fine.
    await store.delete('documents/user-1/file-1');
  });

  it('refuses keys that could reach outside its folder', async () => {
    const { store } = await tempStore();
    for (const key of ['../escape', 'documents/../../etc/passwd', '/etc/passwd', 'Documents/X', 'a//b', '']) {
      await expect(store.put(key, Buffer.from('x'), 'text/plain')).rejects.toThrow(/unsafe storage key/);
      await expect(store.get(key)).rejects.toThrow(/unsafe storage key/);
    }
  });

  it('passes its readiness check when the folder is writable', async () => {
    const { store } = await tempStore();
    await expect(store.check()).resolves.toBeUndefined();
  });
});
