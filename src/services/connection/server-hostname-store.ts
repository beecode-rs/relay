import AsyncStorage from '@react-native-async-storage/async-storage';

import type { AsyncStorageLike } from '@/services/connection/server-profile-store';

export type ServerHostnameStore = {
  find(params: { id: string }): Promise<string | null>;
  save(params: { hostname: string; id: string }): Promise<void>;
  clear(params: { id: string }): Promise<void>;
};

const HOSTNAME_STORAGE_KEY = 'server-hostnames';

/**
 * The OS hostname of each instance's machine, by profile id, learned once the
 * instance has connected. Kept apart from the profile on purpose: its `host`
 * is the SSH address the user typed, which says nothing about the machine's
 * own hostname, and the profile stays exactly what the user entered.
 */
export class AsyncStorageServerHostnameStore implements ServerHostnameStore {
  private readonly storage: AsyncStorageLike;

  constructor(params: { storage?: AsyncStorageLike } = {}) {
    this.storage = params.storage ?? AsyncStorage;
  }

  async find(params: { id: string }): Promise<string | null> {
    const entries = await this._readEntries();

    return entries[params.id] ?? null;
  }

  async save(params: { hostname: string; id: string }): Promise<void> {
    const entries = await this._readEntries();
    if (entries[params.id] === params.hostname) {
      return;
    }
    await this.storage.setItem(
      HOSTNAME_STORAGE_KEY,
      JSON.stringify({ ...entries, [params.id]: params.hostname })
    );
  }

  async clear(params: { id: string }): Promise<void> {
    const entries = await this._readEntries();
    if (!(params.id in entries)) {
      return;
    }
    const remaining = Object.fromEntries(
      Object.entries(entries).filter(([id]) => {
        return id !== params.id;
      })
    );
    await this.storage.setItem(HOSTNAME_STORAGE_KEY, JSON.stringify(remaining));
  }

  protected async _readEntries(): Promise<Record<string, string>> {
    const serialized = await this.storage.getItem(HOSTNAME_STORAGE_KEY);
    if (serialized === null) {
      return {};
    }
    try {
      return this._toHostnameEntries(JSON.parse(serialized) as unknown);
    } catch {
      return {};
    }
  }

  protected _toHostnameEntries(value: unknown): Record<string, string> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(value).filter(([, hostname]) => {
        return typeof hostname === 'string';
      })
    );
  }
}

export const serverHostnameStore: ServerHostnameStore = new AsyncStorageServerHostnameStore();
