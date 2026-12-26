import type { AsyncStorageLike } from '@/services/connection/server-profile-store';
import { AsyncStorageServerHostnameStore } from '@/services/connection/server-hostname-store';

type MemoryStorage = AsyncStorageLike & {
  dump(): Record<string, string>;
};

const createMemoryStorage = (initial: Record<string, string> = {}): MemoryStorage => {
  const data = new Map(Object.entries(initial));

  return {
    dump: () => {
      return Object.fromEntries(data.entries());
    },
    async getItem(key) {
      return data.get(key) ?? null;
    },
    async removeItem(key) {
      data.delete(key);
    },
    async setItem(key, value) {
      data.set(key, value);
    },
  };
};

describe('AsyncStorageServerHostnameStore', () => {
  it('returns null when no hostname is remembered for the profile', async () => {
    const store = new AsyncStorageServerHostnameStore({ storage: createMemoryStorage() });

    await expect(store.find({ id: 'server-1' })).resolves.toBeNull();
  });

  it('round-trips the remembered hostname per profile', async () => {
    const storage = createMemoryStorage();
    const store = new AsyncStorageServerHostnameStore({ storage });

    await store.save({ hostname: 'workstation-42', id: 'server-1' });
    await store.save({ hostname: 'build-box', id: 'server-2' });

    await expect(store.find({ id: 'server-1' })).resolves.toBe('workstation-42');
    await expect(store.find({ id: 'server-2' })).resolves.toBe('build-box');
    expect(storage.dump()['server-hostnames']).toBe(
      JSON.stringify({ 'server-1': 'workstation-42', 'server-2': 'build-box' })
    );
  });

  it('overwrites the remembered hostname for the same profile', async () => {
    const store = new AsyncStorageServerHostnameStore({ storage: createMemoryStorage() });

    await store.save({ hostname: 'old-name', id: 'server-1' });
    await store.save({ hostname: 'new-name', id: 'server-1' });

    await expect(store.find({ id: 'server-1' })).resolves.toBe('new-name');
  });

  it('skips the write when the remembered hostname is unchanged', async () => {
    const initial = JSON.stringify({ 'server-1': 'workstation-42' });
    const storage = createMemoryStorage({ 'server-hostnames': initial });
    const store = new AsyncStorageServerHostnameStore({ storage });

    await store.save({ hostname: 'workstation-42', id: 'server-1' });

    expect(storage.dump()['server-hostnames']).toBe(initial);
  });

  it('clears only the target profile entry', async () => {
    const storage = createMemoryStorage({
      'server-hostnames': JSON.stringify({ 'server-1': 'workstation-42', 'server-2': 'build-box' }),
    });
    const store = new AsyncStorageServerHostnameStore({ storage });

    await store.clear({ id: 'server-1' });

    await expect(store.find({ id: 'server-1' })).resolves.toBeNull();
    await expect(store.find({ id: 'server-2' })).resolves.toBe('build-box');
  });

  it('keeps the storage untouched when clearing an unknown profile', async () => {
    const initial = JSON.stringify({ 'server-2': 'build-box' });
    const storage = createMemoryStorage({ 'server-hostnames': initial });
    const store = new AsyncStorageServerHostnameStore({ storage });

    await store.clear({ id: 'server-1' });

    expect(storage.dump()['server-hostnames']).toBe(initial);
  });

  it('ignores corrupt storage content', async () => {
    const storage = createMemoryStorage({ 'server-hostnames': 'not-json' });
    const store = new AsyncStorageServerHostnameStore({ storage });

    await expect(store.find({ id: 'server-1' })).resolves.toBeNull();
  });

  it('ignores non-string hostname entries', async () => {
    const storage = createMemoryStorage({
      'server-hostnames': JSON.stringify({ 'server-1': 7, 'server-2': 'build-box' }),
    });
    const store = new AsyncStorageServerHostnameStore({ storage });

    await expect(store.find({ id: 'server-1' })).resolves.toBeNull();
    await expect(store.find({ id: 'server-2' })).resolves.toBe('build-box');
  });
});
