import type { ServerHostnameStore } from '@/services/connection/server-hostname-store';
import { createMockSshBridge } from '@/services/terminal/mock-ssh-bridge';
import type { MockConnectFailure, MockSshBridge } from '@/services/terminal/mock-ssh-bridge';
import { TerminalSessionRegistry } from '@/services/terminal/terminal-session-registry';
import type { SshConnectOptions, SshExecResult } from '@/services/terminal/ssh-terminal-types';
import { tmuxCheckUtil } from '@/services/terminal/tmux-check';

jest.mock('react-native', () => {
  return { Platform: { OS: 'android' } };
});

const toOptions = (host: string): SshConnectOptions => {
  return {
    acceptedHostKeys: [],
    auth: { kind: 'password', password: 'secret' },
    cols: 80,
    host,
    port: 22,
    rows: 24,
    username: 'user',
  };
};

type RegistryHarness = {
  bridges: MockSshBridge[];
  registry: TerminalSessionRegistry;
};

const createHostnameStore = () => {
  const hostnamesById = new Map<string, string>();
  const store: ServerHostnameStore = {
    async clear({ id }) {
      hostnamesById.delete(id);
    },
    async find({ id }) {
      return hostnamesById.get(id) ?? null;
    },
    async save({ hostname, id }) {
      hostnamesById.set(id, hostname);
    },
  };

  return { hostnamesById, store };
};

const createRegistryHarness = (): RegistryHarness => {
  const bridges: MockSshBridge[] = [];
  const registry = new TerminalSessionRegistry({
    hostnameStore: createHostnameStore().store,
    portFactory: () => {
      const bridge = createMockSshBridge();
      bridges.push(bridge);
      return bridge;
    },
  });
  return { bridges, registry };
};

describe('TerminalSessionRegistry.ensureStarted', () => {
  it('starts a new session on its own port', async () => {
    const { bridges, registry } = createRegistryHarness();
    const entry = await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    expect(entry.profileId).toBe('a');
    expect(entry.session.status).toBe('connected');
    expect(bridges).toHaveLength(1);
    expect(bridges[0].connectCalls).toHaveLength(1);
    expect(registry.list().map((entry) => { return entry.profileId; })).toEqual(['a']);
  });

  it('reuses the running session without reconnecting', async () => {
    const { bridges, registry } = createRegistryHarness();
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    const again = await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    expect(bridges).toHaveLength(1);
    expect(bridges[0].connectCalls).toHaveLength(1);
    expect(again.session).toBe(registry.find('a')?.session);
  });

  it('restarts the session when the profile is no longer active for it', async () => {
    const { bridges, registry } = createRegistryHarness();
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    bridges[0].emitError({ code: 'network', message: 'dropped' });
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    expect(bridges[0].connectCalls).toHaveLength(2);
  });

  it('passes the tmux auto-attach choice through to the session start', async () => {
    const bridges: MockSshBridge[] = [];
    const registry = new TerminalSessionRegistry({
      portFactory: () => {
        const bridge = createMockSshBridge();
        bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
        bridges.push(bridge);
        return bridge;
      },
    });
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com'), shouldAttachTmux: false });
    await registry.ensureStarted({ profileId: 'b', connectOptions: toOptions('b.example.com') });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(bridges[0].written).toEqual([]);
    expect(bridges[1].written.join('')).toContain('attach-session');
  });

  it('keeps servers on separate ports', async () => {
    const { bridges, registry } = createRegistryHarness();
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await registry.ensureStarted({ profileId: 'b', connectOptions: toOptions('b.example.com') });
    expect(bridges).toHaveLength(2);
    expect(bridges[0].written).toHaveLength(0);
    expect(registry.list().map((entry) => { return entry.profileId; })).toEqual(['a', 'b']);
  });

  it('notifies subscribers when a session is added', async () => {
    const { registry } = createRegistryHarness();
    const listener = jest.fn();
    registry.subscribe(listener);
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('TerminalSessionRegistry.disconnect', () => {
  it('ends the session, drops the entry, and notifies', async () => {
    const { bridges, registry } = createRegistryHarness();
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    const listener = jest.fn();
    registry.subscribe(listener);
    registry.disconnect('a');
    expect(bridges[0].disconnectCount).toBe(1);
    expect(registry.find('a')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('ignores unknown profile ids', () => {
    const { registry } = createRegistryHarness();
    expect(() => {
      registry.disconnect('missing');
    }).not.toThrow();
  });

  it('keeps other servers connected', async () => {
    const { bridges, registry } = createRegistryHarness();
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await registry.ensureStarted({ profileId: 'b', connectOptions: toOptions('b.example.com') });
    registry.disconnect('a');
    expect(bridges[0].disconnectCount).toBe(1);
    expect(bridges[1].disconnectCount).toBe(0);
    expect(registry.list().map((entry) => { return entry.profileId; })).toEqual(['b']);
  });
});

describe('TerminalSessionRegistry close handling', () => {
  it('removes the entry when the server closes the connection', async () => {
    const { bridges, registry } = createRegistryHarness();
    const listener = jest.fn();
    registry.subscribe(listener);
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    listener.mockClear();
    bridges[0].emitClosed('bye');
    expect(registry.find('a')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the entry when the session errors so it can be reconnected', async () => {
    const { bridges, registry } = createRegistryHarness();
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    bridges[0].emitError({ code: 'auth', message: 'boom' });
    expect(registry.find('a')).not.toBeNull();
  });
});

describe('TerminalSessionRegistry hostname', () => {
  const TMUX_PRESENT_RESULT: SshExecResult = { exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' };
  const TMUX_MISSING_RESULT: SshExecResult = {
    exitCode: 0,
    stderr: '',
    stdout: 'tmux=missing\npm=apt-get\nuid=1000\n',
  };

  type HostnameHarness = {
    bridges: MockSshBridge[];
    hostnameStore: ReturnType<typeof createHostnameStore>;
    registry: TerminalSessionRegistry;
  };

  // Every bridge the registry creates answers its execs from the same FIFO
  // queue, so the results are lined up before the connect that issues them.
  const createHostnameHarness = (
    params: { connectFailure?: MockConnectFailure; execResults?: (SshExecResult | Error)[] } = {}
  ): HostnameHarness => {
    const hostnameStore = createHostnameStore();
    const bridges: MockSshBridge[] = [];
    const registry = new TerminalSessionRegistry({
      hostnameStore: hostnameStore.store,
      portFactory: () => {
        const bridge = createMockSshBridge();
        if (params.connectFailure !== undefined) {
          bridge.failNextConnect(params.connectFailure);
        }
        params.execResults?.forEach((result) => {
          bridge.queueExecResult(result);
        });
        bridges.push(bridge);
        return bridge;
      },
    });

    return { bridges, hostnameStore, registry };
  };

  const toHostnameResult = (hostname: string): SshExecResult => {
    return { exitCode: 0, stderr: '', stdout: `${hostname}\n` };
  };

  const countHostnameExecs = (bridge: MockSshBridge): number => {
    return bridge.execCalls.filter((command) => {
      return command === 'hostname';
    }).length;
  };

  // The hostname is learned in the background after the connect, so the
  // assertions wait for it rather than for a fixed number of ticks.
  const waitFor = async (condition: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt < 50 && !condition(); attempt += 1) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  };

  const tick = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  };

  it('remembers the machine hostname under the profile id once connected', async () => {
    const { bridges, hostnameStore, registry } = createHostnameHarness({
      execResults: [TMUX_PRESENT_RESULT, toHostnameResult('workstation-42')],
    });

    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await waitFor(() => {
      return hostnameStore.hostnamesById.has('a');
    });

    expect(hostnameStore.hostnamesById.get('a')).toBe('workstation-42');
    expect(bridges[0].execCalls).toEqual([tmuxCheckUtil.probeScript, 'hostname']);
  });

  it('reads it once per connection, not on every update that stays connected', async () => {
    const { bridges, hostnameStore, registry } = createHostnameHarness({
      execResults: [TMUX_MISSING_RESULT, toHostnameResult('workstation-42')],
    });
    const entry = await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await waitFor(() => {
      return hostnameStore.hostnamesById.has('a');
    });

    // Dismissing the tmux prompt announces the still-connected state again.
    expect(entry.session.currentState.tmuxPrompt).toBeDefined();
    entry.session.dismissTmuxPrompt();
    await tick();

    expect(entry.session.currentState.tmuxPrompt).toBeUndefined();
    expect(countHostnameExecs(bridges[0])).toBe(1);
  });

  it('reads it again for every new connection', async () => {
    const { bridges, hostnameStore, registry } = createHostnameHarness({
      execResults: [TMUX_PRESENT_RESULT, toHostnameResult('old-name')],
    });
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await waitFor(() => {
      return hostnameStore.hostnamesById.get('a') === 'old-name';
    });

    // A dropped connection leaves the entry in place for a reconnect.
    bridges[0].emitError({ code: 'network', message: 'dropped' });
    bridges[0].queueExecResult(TMUX_PRESENT_RESULT);
    bridges[0].queueExecResult(toHostnameResult('new-name'));
    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await waitFor(() => {
      return hostnameStore.hostnamesById.get('a') === 'new-name';
    });

    expect(countHostnameExecs(bridges[0])).toBe(2);
  });

  it('learns it when a pending host key is accepted', async () => {
    const { hostnameStore, registry } = createHostnameHarness({
      connectFailure: {
        code: 'host-key-unknown',
        message: 'unknown host key',
        fingerprint: 'SHA256:abc',
        hostKeyLine: 'a.example.com ssh-ed25519 AAAA',
      },
      execResults: [TMUX_PRESENT_RESULT, toHostnameResult('workstation-42')],
    });

    const entry = await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });

    expect(entry.session.status).toBe('host-key-unknown');
    expect(hostnameStore.hostnamesById.size).toBe(0);

    entry.session.acceptHostKey();
    await waitFor(() => {
      return hostnameStore.hostnamesById.has('a');
    });

    expect(hostnameStore.hostnamesById.get('a')).toBe('workstation-42');
  });

  it('learns nothing from a session that fails to connect', async () => {
    const { bridges, hostnameStore, registry } = createHostnameHarness({
      connectFailure: { code: 'auth', message: 'bad credentials' },
    });

    const entry = await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });

    expect(entry.session.status).toBe('error');
    expect(bridges[0].execCalls).toEqual([]);
    expect(hostnameStore.hostnamesById.size).toBe(0);
  });

  it('keeps what was remembered when the exec channel fails', async () => {
    const { bridges, hostnameStore, registry } = createHostnameHarness({
      execResults: [TMUX_PRESENT_RESULT, new Error('exec channel refused')],
    });
    await hostnameStore.store.save({ hostname: 'old-name', id: 'a' });

    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await waitFor(() => {
      return countHostnameExecs(bridges[0]) === 1;
    });
    await tick();

    expect(countHostnameExecs(bridges[0])).toBe(1);
    expect(hostnameStore.hostnamesById.get('a')).toBe('old-name');
  });

  it('keeps what was remembered when the hostname output is empty', async () => {
    const { bridges, hostnameStore, registry } = createHostnameHarness({
      execResults: [TMUX_PRESENT_RESULT, { exitCode: 0, stderr: '', stdout: '\n' }],
    });
    await hostnameStore.store.save({ hostname: 'old-name', id: 'a' });

    await registry.ensureStarted({ profileId: 'a', connectOptions: toOptions('a.example.com') });
    await waitFor(() => {
      return countHostnameExecs(bridges[0]) === 1;
    });
    await tick();

    expect(countHostnameExecs(bridges[0])).toBe(1);
    expect(hostnameStore.hostnamesById.get('a')).toBe('old-name');
  });
});
