import { serverHostnameStore } from '@/services/connection/server-hostname-store';
import type { ServerHostnameStore } from '@/services/connection/server-hostname-store';
import { createSsh2ShellClient } from '@/services/ssh/ssh2-shell-client';
import { TerminalSession } from '@/services/terminal/terminal-session';
import type { TerminalSessionStatus } from '@/services/terminal/terminal-session';
import type { SshTerminalPort } from '@/services/terminal/ssh-terminal-port';
import type { SshConnectOptions } from '@/services/terminal/ssh-terminal-types';

export type TerminalSessionEntry = {
  profileId: string;
  connectOptions: SshConnectOptions;
  session: TerminalSession;
};

export type TerminalSessionRegistryListener = () => void;

/**
 * Tracks one TerminalSession per server profile so several servers can stay
 * connected at once. Each session owns its own SSH client via portFactory -
 * a single client only carries one connection.
 */
export class TerminalSessionRegistry {
  private readonly entries = new Map<string, TerminalSessionEntry>();
  private readonly listeners = new Set<TerminalSessionRegistryListener>();
  private readonly removalSubscriptions = new Map<string, () => void>();
  private readonly lastStatusByProfileId = new Map<string, TerminalSessionStatus>();
  private readonly hostnameStore: ServerHostnameStore;
  private readonly portFactory: () => SshTerminalPort;

  constructor(params: { hostnameStore?: ServerHostnameStore; portFactory?: () => SshTerminalPort } = {}) {
    this.hostnameStore = params.hostnameStore ?? serverHostnameStore;
    this.portFactory = params.portFactory ?? createSsh2ShellClient;
  }

  subscribe(listener: TerminalSessionRegistryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  list(): TerminalSessionEntry[] {
    return [...this.entries.values()];
  }

  find(profileId: string): TerminalSessionEntry | null {
    return this.entries.get(profileId) ?? null;
  }

  async ensureStarted(params: {
    profileId: string;
    connectOptions: SshConnectOptions;
    shouldAttachTmux?: boolean;
  }): Promise<TerminalSessionEntry> {
    const startParams = { shouldAttachTmux: params.shouldAttachTmux };
    const existing = this.entries.get(params.profileId);
    if (existing !== undefined) {
      if (!existing.session.isActiveFor(params.connectOptions)) {
        await existing.session.start(params.connectOptions, startParams);
      }
      return existing;
    }

    const session = new TerminalSession({ port: this.portFactory() });
    const entry: TerminalSessionEntry = {
      profileId: params.profileId,
      connectOptions: params.connectOptions,
      session,
    };
    this.entries.set(params.profileId, entry);
    this.watchSession({ profileId: params.profileId, session });
    this.notify();
    await session.start(params.connectOptions, startParams);
    return entry;
  }

  // A closed session (user disconnect or remote drop) leaves the connected
  // set; errored/host-key sessions stay so they can be reconnected. Every
  // time the session comes out connected, from here or from an accepted
  // host key, the hostname of its machine is learned once.
  private watchSession(params: { profileId: string; session: TerminalSession }): void {
    this.removalSubscriptions.set(
      params.profileId,
      params.session.subscribe((state) => {
        const isNewlyConnected =
          state.status === 'connected' && this.lastStatusByProfileId.get(params.profileId) !== 'connected';
        this.lastStatusByProfileId.set(params.profileId, state.status);
        if (state.status === 'closed') {
          this.remove(params.profileId);
        }
        if (isNewlyConnected) {
          void this.rememberHostname({ profileId: params.profileId, session: params.session });
        }
      })
    );
  }

  // Best effort: a read that learns nothing, or a write that fails, leaves
  // whatever was remembered for the profile before.
  private async rememberHostname(params: { profileId: string; session: TerminalSession }): Promise<void> {
    try {
      const hostname = await params.session.readMachineHostname();
      if (hostname !== null) {
        await this.hostnameStore.save({ hostname, id: params.profileId });
      }
    } catch {
      return;
    }
  }

  disconnect(profileId: string): void {
    const entry = this.entries.get(profileId);
    if (entry === undefined) {
      return;
    }
    entry.session.end();
    this.remove(profileId);
  }

  remove(profileId: string): void {
    this.removalSubscriptions.get(profileId)?.();
    this.removalSubscriptions.delete(profileId);
    this.lastStatusByProfileId.delete(profileId);
    if (this.entries.delete(profileId)) {
      this.notify();
    }
  }

  private notify(): void {
    this.listeners.forEach((listener) => {
      listener();
    });
  }
}

export const terminalSessionRegistry = new TerminalSessionRegistry();
