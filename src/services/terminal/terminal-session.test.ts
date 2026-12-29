import { constant } from '@/constants/constant';
import { createMockSshBridge } from '@/services/terminal/mock-ssh-bridge';
import type { MockSshBridge } from '@/services/terminal/mock-ssh-bridge';
import { createTerminalEmulator } from '@/services/terminal/terminal-emulator';
import type { TerminalEmulator } from '@/services/terminal/terminal-emulator';
import { TerminalSession } from '@/services/terminal/terminal-session';
import type { TerminalSessionState, TerminalSessionStatus } from '@/services/terminal/terminal-session';
import { tmuxAttachUtil } from '@/services/terminal/tmux-attach';
import { tmuxCheckUtil } from '@/services/terminal/tmux-check';
import { tmuxClientUtil } from '@/services/terminal/tmux-client';
import { tmuxLocateUtil } from '@/services/terminal/tmux-locate';
import { tmuxStatusUtil } from '@/services/terminal/tmux-status';
import type { SshConnectOptions } from '@/services/terminal/ssh-terminal-types';

jest.mock('react-native', () => {
  return { Platform: { OS: 'android' } };
});

const profile: SshConnectOptions = {
  host: 'example.com',
  port: 22,
  username: 'user',
  auth: { kind: 'password', password: 'secret' },
  cols: 80,
  rows: 24,
  acceptedHostKeys: [],
};

type TestHarness = {
  bridge: MockSshBridge;
  getEmulator: () => TerminalEmulator;
  session: TerminalSession;
};

const createHarness = (): TestHarness => {
  const bridge = createMockSshBridge();
  const created = { emulator: undefined as TerminalEmulator | undefined };
  const session = new TerminalSession({
    port: bridge,
    createEmulator: (params) => {
      const emulator = createTerminalEmulator(params);
      created.emulator = emulator;
      return emulator;
    },
  });
  return {
    bridge,
    getEmulator: () => {
      return created.emulator as TerminalEmulator;
    },
    session,
  };
};

const waitForEmulatorWrites = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
};

const startWithTmuxAttached = async (harness: TestHarness): Promise<void> => {
  harness.bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
  await harness.session.start(profile);
  await waitForEmulatorWrites();
};

const TMUX_PRESENT = 'tmux=present\nuid=1000\n';

// A server whose process table names the terminal of this app's interactive
// shell (300) as pts/7: the exec that asks (510) hangs, like that shell,
// under the connection's own sshd (801). A desktop terminal (900) on pts/9
// hangs under init.
const OWN_TTY_TABLE = 'self=510\nR:510 500 ?\nR:500 801 ?\nR:300 801 pts/7\nR:900 1 pts/9\n';

const startWithOwnTty = async (harness: TestHarness): Promise<void> => {
  harness.bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE });
  await startWithTmuxAttached(harness);
};

// A harness with a hand-set clock, for what depends on time passing.
type TimedHarness = {
  bridge: MockSshBridge;
  clock: { nowMs: number };
  session: TerminalSession;
};

const createTimedHarness = (nowMs: number): TimedHarness => {
  const clock = { nowMs };
  const bridge = createMockSshBridge();
  const session = new TerminalSession({
    port: bridge,
    createEmulator: createTerminalEmulator,
    now: () => {
      return clock.nowMs;
    },
  });

  return { bridge, clock, session };
};

const startTimedWithOwnTty = async (harness: TimedHarness, shouldAttachTmux = true): Promise<void> => {
  harness.bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: TMUX_PRESENT });
  harness.bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE });
  await harness.session.start(profile, { shouldAttachTmux });
  await waitForEmulatorWrites();
};

describe('TerminalSession.start', () => {
  it('moves through connecting to connected', async () => {
    const { session } = createHarness();
    const statuses: TerminalSessionStatus[] = [];
    session.subscribe((state) => {
      statuses.push(state.status);
    });
    await session.start(profile);
    expect(statuses).toEqual(['connecting', 'connected']);
    expect(session.status).toBe('connected');
  });

  it('feeds data events into the emulator', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('hello ');
    bridge.emitData('world');
    await waitForEmulatorWrites();
    expect(session.snapshot().rows[0]?.segments[0]?.text).toBe('hello world');
    expect(session.snapshot().cursor).toEqual({ x: 11, y: 0 });
  });

  it('tracks DECCKM from the output stream', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('\x1b[?1h');
    expect(session.isApplicationCursorKeys).toBe(true);
    bridge.emitData('\x1b[?1l');
    expect(session.isApplicationCursorKeys).toBe(false);
  });

  it('surfaces typed errors for non-host-key failures', async () => {
    const { bridge, session } = createHarness();
    const states: TerminalSessionState[] = [];
    session.subscribe((state) => {
      states.push(state);
    });
    bridge.failNextConnect({ code: 'auth', message: 'bad credentials' });
    await session.start(profile);
    expect(session.status).toBe('error');
    expect(states[states.length - 1]?.error).toEqual({ code: 'auth', message: 'bad credentials' });
  });
});

describe('TerminalSession host-key handling', () => {
  it('surfaces a pending host key and reconnects after acceptHostKey', async () => {
    const { bridge, session } = createHarness();
    bridge.failNextConnect({
      code: 'host-key-unknown',
      message: 'no matching host key',
      fingerprint: 'SHA256:abc',
      hostKeyLine: 'example.com ssh-ed25519 AAAAB3NzaC1yc2E=',
    });
    await session.start(profile);
    expect(session.status).toBe('host-key-unknown');
    expect(bridge.connectCalls).toHaveLength(1);
    session.acceptHostKey();
    await waitForEmulatorWrites();
    expect(bridge.connectCalls).toHaveLength(2);
    expect(bridge.connectCalls[1]?.acceptedHostKeys).toEqual(['example.com ssh-ed25519 AAAAB3NzaC1yc2E=']);
    expect(session.status).toBe('connected');
  });

  it('replaces the stored line for the host on host-key-changed', async () => {
    const { bridge, session } = createHarness();
    const staleProfile: SshConnectOptions = {
      ...profile,
      acceptedHostKeys: ['example.com ssh-ed25519 OLDKEY', 'other.example ssh-ed25519 KEEP'],
    };
    bridge.failNextConnect({
      code: 'host-key-changed',
      message: 'host key changed',
      fingerprint: 'SHA256:def',
      hostKeyLine: 'example.com ssh-ed25519 NEWKEY',
    });
    await session.start(staleProfile);
    expect(session.status).toBe('host-key-changed');
    session.acceptHostKey();
    await waitForEmulatorWrites();
    expect(bridge.connectCalls[1]?.acceptedHostKeys).toEqual([
      'other.example ssh-ed25519 KEEP',
      'example.com ssh-ed25519 NEWKEY',
    ]);
    expect(session.status).toBe('connected');
  });

  it('moves to an error state after rejectHostKey', async () => {
    const { bridge, session } = createHarness();
    bridge.failNextConnect({
      code: 'host-key-unknown',
      message: 'no matching host key',
      fingerprint: 'SHA256:abc',
      hostKeyLine: 'example.com ssh-ed25519 AAAAB3NzaC1yc2E=',
    });
    await session.start(profile);
    session.rejectHostKey();
    expect(session.status).toBe('error');
    expect(bridge.connectCalls).toHaveLength(1);
  });
});

describe('TerminalSession.write and resize', () => {
  it('writes input through the bridge while connected', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    session.write('ls\r');
    expect(bridge.written).toEqual(['ls\r']);
  });

  it('ignores input while not connected', async () => {
    const { bridge, session } = createHarness();
    session.write('dropped');
    expect(bridge.written).toEqual([]);
    await session.start(profile);
    bridge.failNextConnect({ code: 'auth', message: 'bad credentials' });
    await session.start(profile);
    session.write('also dropped');
    expect(bridge.written).toEqual([]);
  });

  it('resizes both the emulator and the bridge while connected', async () => {
    const { bridge, getEmulator, session } = createHarness();
    await session.start(profile, { size: { cols: 80, rows: 24 } });
    session.resize({ cols: 120, rows: 40 });
    expect(getEmulator().cols).toBe(120);
    expect(getEmulator().rows).toBe(40);
    expect(bridge.resizes).toEqual([{ cols: 120, rows: 40 }]);
  });

  it('resizes only the emulator while not connected', async () => {
    const { bridge, getEmulator, session } = createHarness();
    await session.start(profile, { size: { cols: 80, rows: 24 } });
    bridge.emitClosed('eof');
    session.resize({ cols: 100, rows: 30 });
    expect(getEmulator().cols).toBe(100);
    expect(bridge.resizes).toEqual([]);
  });

  it('keeps the last size when a reconnect passes no explicit size', async () => {
    const { bridge, getEmulator, session } = createHarness();
    await session.start(profile, { size: { cols: 80, rows: 24 } });
    session.resize({ cols: 110, rows: 35 });
    bridge.emitClosed('eof');
    await session.start(profile);
    expect(getEmulator().cols).toBe(110);
    expect(getEmulator().rows).toBe(35);
    expect(bridge.connectCalls[1]?.cols).toBe(110);
    expect(bridge.connectCalls[1]?.rows).toBe(35);
  });
});

describe('TerminalSession lifecycle', () => {
  it('moves to closed on end', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    session.end();
    expect(session.status).toBe('closed');
    expect(session.isActiveFor(profile)).toBe(false);
    expect(bridge.disconnectCount).toBe(1);
  });

  it('exposes the current state to late subscribers', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    expect(session.currentState).toEqual({ status: 'connected' });
    bridge.emitError({ code: 'network', message: 'socket reset' });
    expect(session.currentState).toEqual({
      status: 'error',
      error: { code: 'network', message: 'socket reset' },
    });
  });

  it('is active for the profile it is connecting to', async () => {
    const { session } = createHarness();
    expect(session.isActiveFor(profile)).toBe(false);
    await session.start(profile);
    expect(session.isActiveFor(profile)).toBe(true);
  });

  it('is not active for a different profile identity', async () => {
    const { session } = createHarness();
    await session.start(profile);
    expect(session.isActiveFor({ ...profile, host: 'other.example.com' })).toBe(false);
    expect(session.isActiveFor({ ...profile, username: 'other-user' })).toBe(false);
  });

  it('is not active for any profile once closed', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitClosed('eof');
    expect(session.isActiveFor(profile)).toBe(false);
  });

  it('does not disconnect when no connection was attempted', () => {
    const { bridge, session } = createHarness();
    session.end();
    expect(bridge.disconnectCount).toBe(0);
  });

  it('moves to error on a runtime bridge error event', async () => {
    const { bridge, session } = createHarness();
    const states: TerminalSessionState[] = [];
    session.subscribe((state) => {
      states.push(state);
    });
    await session.start(profile);
    bridge.emitError({ code: 'network', message: 'socket reset' });
    expect(session.status).toBe('error');
    expect(states[states.length - 1]?.error).toEqual({ code: 'network', message: 'socket reset' });
  });

  it('returns an empty snapshot before the first start', () => {
    const { session } = createHarness();
    expect(session.snapshot()).toEqual({
      columnCount: 0,
      rows: [],
      cursor: { x: 0, y: 0 },
      firstLine: 0,
      isAlternateBuffer: false,
      viewportRowCount: 0,
    });
  });

  it('stops notifying after a listener unsubscribes', async () => {
    const { session } = createHarness();
    const statuses: TerminalSessionStatus[] = [];
    const unsubscribe = session.subscribe((state) => {
      statuses.push(state.status);
    });
    unsubscribe();
    await session.start(profile);
    expect(statuses).toEqual([]);
  });
});

describe('TerminalSession tmux check', () => {
  it('prompts with the sudo install command when tmux is missing', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });
    await session.start(profile);
    await waitForEmulatorWrites();
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript]);
    expect(session.currentState).toEqual({
      status: 'connected',
      tmuxPrompt: { installCommand: 'sudo apt-get update && sudo apt-get install -y tmux' },
    });
  });

  it('omits sudo when the remote user is root', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apk\nuid=0\n' });
    await session.start(profile);
    await waitForEmulatorWrites();
    expect(session.currentState.tmuxPrompt).toEqual({ installCommand: 'apk add tmux' });
  });

  it('writes the attach command when tmux is present', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({
      exitCode: 0,
      stderr: '',
      stdout: 'tmux=present\npm=apt-get\nuid=1000\nts=work\nts=other01-play\n',
    });
    await session.start(profile);
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([` ${tmuxAttachUtil.toCommand({})}\r`]);
    expect(session.currentState).toEqual({ status: 'connected' });
  });

  it('writes the same attach command when tmux is present without sessions', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\npm=apt-get\nuid=1000\n' });
    await session.start(profile);
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([` ${tmuxAttachUtil.toCommand({})}\r`]);
    expect(session.currentState).toEqual({ status: 'connected' });
  });

  it('writes the attach command with the start directory from the profile remote path', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\npm=apt-get\nuid=1000\n' });
    await session.start({ ...profile, remotePath: '/srv/app' });
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([` ${tmuxAttachUtil.toCommand({ startPath: '/srv/app' })}\r`]);
  });

  it('writes the attach command preferring the remembered session', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\npm=apt-get\nuid=1000\n' });
    await session.start({ ...profile, lastTmuxSessionName: 'work' });
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([` ${tmuxAttachUtil.toCommand({ preferredSessionName: 'work' })}\r`]);
  });

  it('types the zsh history enable line before the attach command', async () => {
    const { bridge, session } = createHarness();
    bridge.queueDetectedShell('zsh');
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\npm=apt-get\nuid=1000\n' });
    await session.start(profile);
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([' setopt HIST_IGNORE_SPACE\r', ` ${tmuxAttachUtil.toCommand({})}\r`]);
    expect(bridge.detectLoginShellCalls).toEqual(['zsh']);
  });

  it('still attaches when the session list refresh races the in-flight probe', async () => {
    const { bridge, session } = createHarness();
    const controls = bridge.deferNextExec();
    await session.start(profile);
    const listPromise = session.listTmuxSessions();
    controls.resolve({ exitCode: 0, stderr: '', stdout: 'tmux=present\npm=apt-get\nuid=1000\n' });
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'rc=0\nts=work\ncs=work\n' });
    const result = await listPromise;
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([` ${tmuxAttachUtil.toCommand({})}\r`]);
    expect(result).toEqual({ kind: 'sessions', currentSessionName: 'work', sessionNames: ['work'] });
  });

  it('leaves the shell raw when started without the tmux auto-attach', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\npm=apt-get\nuid=1000\n' });
    await session.start(profile, { shouldAttachTmux: false });
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([]);
    expect(session.isRemoteScrollEnabled).toBe(false);
  });

  it('keeps skipping the auto-attach when a host key is accepted', async () => {
    const { bridge, session } = createHarness();
    bridge.failNextConnect({
      code: 'host-key-unknown',
      message: 'unknown host key',
      fingerprint: 'SHA256:abc',
      hostKeyLine: 'example.com ssh-ed25519 AAAA',
    });
    await session.start(profile, { shouldAttachTmux: false });
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\npm=apt-get\nuid=1000\n' });

    session.acceptHostKey();
    await waitForEmulatorWrites();
    await waitForEmulatorWrites();

    expect(session.status).toBe('connected');
    expect(bridge.written).toEqual([]);
  });

  it('does not attach when the tmux status is unknown', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();
    expect(bridge.written).toEqual([]);
    expect(session.currentState).toEqual({ status: 'connected' });
  });

  it('stays silent when the probe output cannot be parsed', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'This account is restricted\n' });
    await session.start(profile);
    expect(session.currentState).toEqual({ status: 'connected' });
  });

  it('stays silent when the exec channel fails', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult(new Error('exec channel refused'));
    await session.start(profile);
    expect(session.currentState).toEqual({ status: 'connected' });
  });

  it('clears the prompt on dismissTmuxPrompt', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });
    await session.start(profile);
    session.dismissTmuxPrompt();
    expect(session.currentState).toEqual({ status: 'connected' });
  });

  it('drops the prompt when the connection closes', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });
    await session.start(profile);
    bridge.emitClosed('eof');
    expect(session.currentState).toEqual({ status: 'closed' });
  });

  it('ignores a stale probe after the connection closes', async () => {
    const { bridge, session } = createHarness();
    const controls = bridge.deferNextExec();
    await session.start(profile);
    bridge.emitClosed('eof');
    controls.resolve({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });
    await waitForEmulatorWrites();
    expect(session.currentState).toEqual({ status: 'closed' });
  });

  it('ignores a stale probe after reconnecting to another profile', async () => {
    const { bridge, session } = createHarness();
    const controls = bridge.deferNextExec();
    await session.start(profile);
    await session.start({ ...profile, host: 'other.example.com' });
    controls.resolve({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });
    await waitForEmulatorWrites();
    expect(session.currentState).toEqual({ status: 'connected' });
    expect(bridge.execCalls).toHaveLength(2);
    // The superseded connection's setup stops at its stale probe.
    expect(bridge.ownTtyCalls).toHaveLength(1);
  });

  it('looks the terminal of the own shell up once per connection, over the exec channel', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;

    await startWithOwnTty(harness);

    expect(bridge.ownTtyCalls).toEqual([tmuxClientUtil.toOwnTtyScript()]);
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript]);
    expect(bridge.loginShellCalls).toEqual([]);
    expect(session.isRemoteScrollEnabled).toBe(true);
  });

  it('looks the terminal of the own shell up on a raw shell too', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: TMUX_PRESENT });
    bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE });
    await session.start(profile, { shouldAttachTmux: false });
    await waitForEmulatorWrites();

    expect(bridge.ownTtyCalls).toEqual([tmuxClientUtil.toOwnTtyScript()]);
    expect(session.isRemoteScrollEnabled).toBe(false);
  });

  it('looks the terminal of the own shell up again on a reconnect', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithOwnTty(harness);
    bridge.emitClosed('eof');
    bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE });
    await startWithTmuxAttached(harness);

    expect(bridge.ownTtyCalls).toEqual([tmuxClientUtil.toOwnTtyScript(), tmuxClientUtil.toOwnTtyScript()]);
    expect(session.isRemoteScrollEnabled).toBe(true);
  });

  it('carries on with the newest client rule when the lookup names no terminal', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: '' });
    await startWithTmuxAttached(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-focus=switched\n' });

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toFocusScript({ sessionName: 'work' }));
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
  });

  it('probes again on reconnect', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitClosed('eof');
    await session.start(profile);
    expect(bridge.execCalls).toHaveLength(2);
  });

  it('lists every tmux session by its full name and reads them back over exec', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({
      exitCode: 0,
      stderr: '',
      stdout: 'ts=work\nts=other01-play\nts=play\nrc=0\ncs=play\n',
    });
    const result = await session.listTmuxSessions();
    expect(result).toEqual({
      kind: 'sessions',
      currentSessionName: 'play',
      sessionNames: ['work', 'other01-play', 'play'],
    });
    expect(bridge.loginShellCalls).toEqual([tmuxCheckUtil.loginListScript]);
    expect(bridge.execCalls[1]).toBe(tmuxCheckUtil.readListScript);
  });

  it("reads the current session off the client on the shell's own terminal, not the newest client", async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithOwnTty(harness);
    bridge.queueExecResult({
      exitCode: 0,
      stderr: '',
      stdout: 'ts=work\nts=side\nrc=0\ncs=work\ncs=side\nct=/dev/pts/7:work\nct=/dev/pts/9:side\n',
    });

    const result = await session.listTmuxSessions();

    expect(result).toEqual({ kind: 'sessions', currentSessionName: 'work', sessionNames: ['work', 'side'] });
  });

  it("reports no current session while no client sits on the shell's own terminal, whatever the newest shows", async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithOwnTty(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'ts=work\nrc=0\ncs=work\nct=/dev/pts/9:work\n' });

    const result = await session.listTmuxSessions();

    expect(result).toEqual({ kind: 'sessions', currentSessionName: null, sessionNames: ['work'] });
  });

  it('reports no current session while the shell is detached, whatever other clients show', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile, { shouldAttachTmux: false });
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'ts=work\nts=play\nrc=0\ncs=play\n' });

    const result = await session.listTmuxSessions();

    expect(result).toEqual({ kind: 'sessions', currentSessionName: null, sessionNames: ['work', 'play'] });
  });

  it('names the session of an attach typed a moment ago whose client is not listed yet', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile, { shouldAttachTmux: false });
    await session.listTmuxSessions();
    expect(await session.focusTmuxSession({ sessionName: 'play' })).toBe(true);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'ts=work\nts=play\nrc=0\n' });

    const result = await session.listTmuxSessions();

    expect(result).toEqual({ kind: 'sessions', currentSessionName: 'play', sessionNames: ['work', 'play'] });
  });

  it('returns an empty tmux session list while not connected', async () => {
    const { bridge, session } = createHarness();
    const result = await session.listTmuxSessions();
    expect(result).toEqual({ kind: 'sessions', currentSessionName: null, sessionNames: [] });
    expect(bridge.execCalls).toEqual([]);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('surfaces an error when the read-back exec fails', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.queueExecResult(new Error('exec channel refused'));
    const result = await session.listTmuxSessions();
    expect(result).toEqual({ kind: 'error', message: 'Could not list tmux sessions: exec channel refused' });
  });

  it('surfaces an error with env details when the login shell tmux sees no server', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.queueExecResult({
      exitCode: 0,
      stderr: '',
      stdout: 'rc=1\ntmuxenv TMPDIR=unset TMUX_TMPDIR=/run/user/1000/tmp\n',
    });
    const result = await session.listTmuxSessions();
    expect(result).toEqual({
      kind: 'error',
      message:
        'Could not list tmux sessions: tmux in a fresh login shell sees no server (TMPDIR=unset TMUX_TMPDIR=/run/user/1000/tmp)',
    });
  });

  it('surfaces an error when the login shell closed before the listing ran', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '' });
    const result = await session.listTmuxSessions();
    expect(result).toEqual({
      kind: 'error',
      message: 'Could not list tmux sessions: the login shell closed before the listing ran',
    });
  });
});

describe('TerminalSession.killTmuxSession', () => {
  it('kills the session over the exec channel', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);

    const wasKilled = await session.killTmuxSession({ sessionName: 'work' });

    expect(wasKilled).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toKillSessionScript({ sessionName: 'work' }));
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false while not connected', async () => {
    const { bridge, session } = createHarness();

    const wasKilled = await session.killTmuxSession({ sessionName: 'work' });

    expect(wasKilled).toBe(false);
    expect(bridge.execCalls).toEqual([]);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false when the exec channel fails', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult(new Error('exec channel refused'));

    const wasKilled = await session.killTmuxSession({ sessionName: 'work' });

    expect(wasKilled).toBe(false);
  });

  it('returns false when tmux rejects the kill', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult({ exitCode: 1, stderr: 'no such session', stdout: '' });

    const wasKilled = await session.killTmuxSession({ sessionName: 'work' });

    expect(wasKilled).toBe(false);
  });
});

describe('TerminalSession.renameTmuxSession', () => {
  it('renames the session over the exec channel', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);

    const wasRenamed = await session.renameTmuxSession({ nextSessionName: 'play', sessionName: 'work' });

    expect(wasRenamed).toBe(true);
    expect(bridge.execCalls).toContain(
      tmuxAttachUtil.toRenameSessionScript({ nextSessionName: 'play', sessionName: 'work' })
    );
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false while not connected', async () => {
    const { bridge, session } = createHarness();

    const wasRenamed = await session.renameTmuxSession({ nextSessionName: 'play', sessionName: 'work' });

    expect(wasRenamed).toBe(false);
    expect(bridge.execCalls).toEqual([]);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false when the exec channel fails', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult(new Error('exec channel refused'));

    const wasRenamed = await session.renameTmuxSession({ nextSessionName: 'play', sessionName: 'work' });

    expect(wasRenamed).toBe(false);
  });
});

describe('TerminalSession.createTmuxSession', () => {
  it('creates the session over the exec channel', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);

    const wasCreated = await session.createTmuxSession({ sessionName: 'work', startPath: '/srv/app' });

    expect(wasCreated).toBe(true);
    expect(bridge.execCalls).toContain(
      tmuxAttachUtil.toCreateSessionScript({ sessionName: 'work', startPath: '/srv/app' })
    );
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false while not connected', async () => {
    const { bridge, session } = createHarness();

    const wasCreated = await session.createTmuxSession({ sessionName: 'work' });

    expect(wasCreated).toBe(false);
    expect(bridge.execCalls).toEqual([]);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false when the exec channel fails', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult(new Error('exec channel refused'));

    const wasCreated = await session.createTmuxSession({ sessionName: 'work' });

    expect(wasCreated).toBe(false);
  });
});

describe('TerminalSession.readTmuxSessionPath', () => {
  it('reads the working directory of the session', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '/srv/app\n' });

    expect(await session.readTmuxSessionPath({ sessionName: 'work' })).toBe('/srv/app');
  });

  it('answers null while not connected or when the read fails', async () => {
    const { bridge, session } = createHarness();
    expect(await session.readTmuxSessionPath({ sessionName: 'work' })).toBeNull();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult(new Error('exec failed'));

    expect(await session.readTmuxSessionPath({ sessionName: 'work' })).toBeNull();
  });
});

describe('TerminalSession.cloneTmuxSession', () => {
  it('creates the clone in the given folder without reading the source path', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);

    const wasCloned = await session.cloneTmuxSession({
      nextSessionName: 'other',
      sessionName: 'work',
      startPath: '/srv/other',
    });

    expect(wasCloned).toBe(true);
    expect(bridge.execCalls).not.toContain(tmuxAttachUtil.toSessionPathScript({ sessionName: 'work' }));
    expect(bridge.execCalls).toContain(
      tmuxAttachUtil.toCreateSessionScript({ sessionName: 'other', startPath: '/srv/other' })
    );
  });

  it('creates the clone in the source session working directory', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '/srv/app\n' });

    const wasCloned = await session.cloneTmuxSession({ nextSessionName: 'work-01', sessionName: 'work' });

    expect(wasCloned).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toSessionPathScript({ sessionName: 'work' }));
    expect(bridge.execCalls).toContain(
      tmuxAttachUtil.toCreateSessionScript({ sessionName: 'work-01', startPath: '/srv/app' })
    );
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('creates the clone without a path when the source path cannot be read', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '' });

    const wasCloned = await session.cloneTmuxSession({ nextSessionName: 'work-01', sessionName: 'work' });

    expect(wasCloned).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toCreateSessionScript({ sessionName: 'work-01' }));
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false while not connected', async () => {
    const { bridge, session } = createHarness();

    const wasCloned = await session.cloneTmuxSession({ nextSessionName: 'work-01', sessionName: 'work' });

    expect(wasCloned).toBe(false);
    expect(bridge.execCalls).toEqual([]);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns false when the path read fails', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=missing\n' });
    await session.start(profile);
    bridge.queueExecResult(new Error('exec failed'));

    const wasCloned = await session.cloneTmuxSession({ nextSessionName: 'work-01', sessionName: 'work' });

    expect(wasCloned).toBe(false);
    expect(bridge.loginShellCalls).toEqual([]);
  });
});

describe('TerminalSession.focusTmuxSession', () => {
  it('switches the attached client without writing to the terminal', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-focus=switched\n' });

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toFocusScript({ sessionName: 'work' }));
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
  });

  it("switches the client on the shell's own terminal and no other, whoever attached after it", async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithOwnTty(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-focus=switched\n' });

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toFocusScript({ sessionName: 'work', tty: 'pts/7' }));
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
  });

  it("attaches in the shell when no client sits on the shell's own terminal, whatever other client does", async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithOwnTty(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-focus=detached\n' });

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toFocusScript({ sessionName: 'work', tty: 'pts/7' }));
    expect(bridge.written.slice(writtenAfterStart)).toEqual([
      ` ${tmuxAttachUtil.toAttachSessionCommand({ sessionName: 'work' })}\r`,
    ]);
  });

  it('writes an attach command into the terminal when no client is attached', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-focus=detached\n' });

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.written.slice(writtenAfterStart)).toEqual([
      ` ${tmuxAttachUtil.toAttachSessionCommand({ sessionName: 'work' })}\r`,
    ]);
  });

  it('attaches in the shell without switching another client while the shell is detached', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile, { shouldAttachTmux: false });
    await waitForEmulatorWrites();
    const execCountAfterStart = bridge.execCalls.length;

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.execCalls.slice(execCountAfterStart)).toEqual([]);
    expect(bridge.written).toEqual([` ${tmuxAttachUtil.toAttachSessionCommand({ sessionName: 'work' })}\r`]);
    expect(session.isRemoteScrollEnabled).toBe(true);
  });

  it('attaches in the shell after the shell was detached from tmux', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=detached\n' });
    await session.detachTmuxSession();
    const execCountAfterDetach = bridge.execCalls.length;
    const writtenAfterDetach = bridge.written.length;

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.execCalls.slice(execCountAfterDetach)).toEqual([]);
    expect(bridge.written.slice(writtenAfterDetach)).toEqual([
      ` ${tmuxAttachUtil.toAttachSessionCommand({ sessionName: 'work' })}\r`,
    ]);
  });

  it('sends nothing while a foreground program owns the terminal', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=detached\n' });
    await session.detachTmuxSession();
    // The detach state can go stale while a TUI (opencode, vim, another tmux
    // client) still reads the PTY; every TUI switches a terminal mode on.
    bridge.emitData('\x1b[?1h');
    await waitForEmulatorWrites();
    const writtenAfterDetach = bridge.written.length;

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(false);
    expect(bridge.written.slice(writtenAfterDetach)).toEqual([]);
    expect(session.isRemoteScrollEnabled).toBe(false);
  });

  it('attaches in the shell again once the foreground program exits', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=detached\n' });
    await session.detachTmuxSession();
    bridge.emitData('\x1b[?1h\x1b[?1l');
    await waitForEmulatorWrites();
    const writtenAfterDetach = bridge.written.length;

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(true);
    expect(bridge.written.slice(writtenAfterDetach)).toEqual([
      ` ${tmuxAttachUtil.toAttachSessionCommand({ sessionName: 'work' })}\r`,
    ]);
  });

  it('sends nothing after a detached outcome while a foreground program owns the terminal', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.emitData('\x1b[?1000h');
    await waitForEmulatorWrites();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-focus=detached\n' });

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(false);
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
  });

  it('returns false without writing when the focus outcome is unknown', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '' });

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(false);
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
  });

  it('returns false while not connected', async () => {
    const { bridge, session } = createHarness();

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(false);
    expect(bridge.execCalls).toEqual([]);
  });

  it('returns false when the exec channel fails', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult(new Error('exec failed'));

    const wasFocused = await session.focusTmuxSession({ sessionName: 'work' });

    expect(wasFocused).toBe(false);
  });
});

describe('TerminalSession.detachTmuxSession', () => {
  it('detaches the attached client over the exec channel without writing to the terminal', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=detached\n' });

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toDetachScript());
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
  });

  it("detaches the client on the shell's own terminal and no other", async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithOwnTty(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=detached\n' });

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toDetachScript({ tty: 'pts/7' }));
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
    expect(session.isRemoteScrollEnabled).toBe(false);
  });

  it("keeps the shell for attached while a just-typed attach may still be starting", async () => {
    const harness = createTimedHarness(1_700_000_000_000);
    const { bridge, session } = harness;
    await startTimedWithOwnTty(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=none\n' });

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(true);
    expect(session.isRemoteScrollEnabled).toBe(true);
  });

  it("takes the shell for detached once its terminal holds no client and no attach is starting", async () => {
    const harness = createTimedHarness(1_700_000_000_000);
    const { bridge, clock, session } = harness;
    await startTimedWithOwnTty(harness);
    clock.nowMs += constant.tmux.ownClient.attachGraceMs;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=none\n' });

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(true);
    expect(bridge.execCalls).toContain(tmuxAttachUtil.toDetachScript({ tty: 'pts/7' }));
    expect(session.isRemoteScrollEnabled).toBe(false);
  });

  it('treats a missing client as success without writing', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    const writtenAfterStart = bridge.written.length;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=none\n' });

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(true);
    expect(bridge.written.slice(writtenAfterStart)).toEqual([]);
  });

  it('returns false when the detach outcome is unknown', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '' });

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(false);
  });

  it('leaves other tmux clients alone while the shell is not attached', async () => {
    const { bridge, session } = createHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile, { shouldAttachTmux: false });
    await waitForEmulatorWrites();
    const execCountAfterStart = bridge.execCalls.length;

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(true);
    expect(bridge.execCalls.slice(execCountAfterStart)).toEqual([]);
  });

  it('returns false while not connected', async () => {
    const { bridge, session } = createHarness();

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(false);
    expect(bridge.execCalls).toEqual([]);
  });

  it('returns false when the exec channel fails', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult(new Error('exec failed'));

    const wasDetached = await session.detachTmuxSession();

    expect(wasDetached).toBe(false);
  });
});

describe('TerminalSession.listRemoteDirectories', () => {
  it('returns sorted subdirectory names over the port', async () => {
    const { bridge, session } = createHarness();
    bridge.queueReadDirEntries([
      { isDirectory: false, name: 'README.md' },
      { isDirectory: true, name: 'var' },
      { isDirectory: true, name: 'home' },
    ]);
    await session.start(profile);

    await expect(session.listRemoteDirectories({ path: '/' })).resolves.toEqual(['home', 'var']);
    expect(bridge.readDirCalls).toEqual([{ path: '/' }]);
  });

  it('rejects when the terminal is not connected', async () => {
    const { session } = createHarness();

    await expect(session.listRemoteDirectories({ path: '/' })).rejects.toThrow('not connected');
  });

  it('propagates listing failures', async () => {
    const { bridge, session } = createHarness();
    bridge.queueReadDirEntries(new Error('Permission denied'));
    await session.start(profile);

    await expect(session.listRemoteDirectories({ path: '/root' })).rejects.toThrow('Permission denied');
  });
});

describe('TerminalSession.scrollRows', () => {
  it('sends arrow-key repeats scaled to the swiped rows', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('hello ');
    await waitForEmulatorWrites();
    bridge.written.length = 0;
    session.scrollRows({ rows: 2 });
    expect(bridge.written.join('')).toBe('\x1b[B\x1b[B');
  });

  it('sends application-mode arrows when the host switched cursor key mode', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('\x1b[?1h');
    await waitForEmulatorWrites();
    bridge.written.length = 0;
    session.scrollRows({ rows: -1 });
    expect(bridge.written.join('')).toBe('\x1bOA');
  });

  it('sends SGR wheel events at the cursor cell when the host tracks the mouse', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('hi\x1b[?1000h');
    await waitForEmulatorWrites();
    bridge.written.length = 0;
    session.scrollRows({ rows: -2 });
    expect(bridge.written.join('')).toBe('\x1b[<64;3;1M\x1b[<64;3;1M');
  });

  it('sends SGR wheel events at the finger cell when the drag reports one', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('hi\x1b[?1000h');
    await waitForEmulatorWrites();
    bridge.written.length = 0;
    session.scrollRows({ rows: 3, x: 39, y: 11 });
    expect(bridge.written.join('')).toBe('\x1b[<65;40;12M\x1b[<65;40;12M\x1b[<65;40;12M');
  });

  it('writes nothing for zero rows', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.written.length = 0;
    session.scrollRows({ rows: 0 });
    expect(bridge.written).toEqual([]);
  });
});

describe('TerminalSession.clickCell', () => {
  const position = { x: 27, xPx: 275, y: 5, yPx: 94 };

  it('sends a left click at the tapped cell to a mouse-tracking host', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('\x1b[?1002h\x1b[?1006h');
    await waitForEmulatorWrites();
    bridge.written.length = 0;

    expect(session.clickCell(position)).toBe(true);
    expect(bridge.written).toEqual(['\x1b[<0;28;6M\x1b[<0;28;6m']);
  });

  it('writes nothing to a host that does not track the mouse', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.written.length = 0;

    expect(session.clickCell(position)).toBe(false);
    expect(bridge.written).toEqual([]);
  });

  it('writes nothing once the host stopped tracking the mouse', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('\x1b[?1002h\x1b[?1006h\x1b[?1002l\x1b[?1006l');
    await waitForEmulatorWrites();
    bridge.written.length = 0;

    expect(session.clickCell(position)).toBe(false);
    expect(bridge.written).toEqual([]);
  });

  it('uses the single-byte encoding for a host that tracks the mouse without SGR', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('\x1b[?1000h');
    await waitForEmulatorWrites();
    bridge.written.length = 0;

    expect(session.clickCell(position)).toBe(true);
    expect(bridge.written).toEqual(['\x1b[M <&\x1b[M#<&']);
  });

  it('writes nothing before the session started', () => {
    const { bridge, session } = createHarness();

    expect(session.clickCell(position)).toBe(false);
    expect(bridge.written).toEqual([]);
  });
});

describe('TerminalSession.scrollRows with tmux attached', () => {
  const TMUX_PROBE_STDOUT = 'tmux=present\nuid=1000';

  const createTmuxHarness = async (): Promise<TestHarness> => {
    const harness = createHarness();
    harness.bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: TMUX_PROBE_STDOUT });
    await harness.session.start(profile);
    await waitForEmulatorWrites();
    return harness;
  };

  const settleScrollFlush = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 150);
    });
  };

  it('scrolls the tmux pane history through the exec channel instead of sending keys', async () => {
    const { bridge, session } = await createTmuxHarness();
    expect(bridge.written.join('')).toContain('attach-session');
    bridge.written.length = 0;
    bridge.execCalls.length = 0;

    session.scrollRows({ rows: -3 });
    await settleScrollFlush();

    const scrollScripts = bridge.execCalls.join('\n');
    expect(scrollScripts).toContain('copy-mode -e');
    expect(scrollScripts).toContain('-X -N 3 scroll-up');
    expect(bridge.written).toEqual([]);
  });

  it('batches consecutive swipes into one exec', async () => {
    const { bridge, session } = await createTmuxHarness();
    bridge.execCalls.length = 0;

    session.scrollRows({ rows: -1 });
    session.scrollRows({ rows: -2 });
    await settleScrollFlush();

    expect(bridge.execCalls).toHaveLength(1);
    expect(bridge.execCalls[0]).toContain('-X -N 3 scroll-up');
  });

  it('keeps sending wheel events to mouse-tracking hosts even while tmux is attached', async () => {
    const { bridge, session } = await createTmuxHarness();
    bridge.emitData('\x1b[?1000h');
    await waitForEmulatorWrites();
    bridge.written.length = 0;
    bridge.execCalls.length = 0;

    session.scrollRows({ rows: 2 });

    expect(bridge.written.join('')).toBe('\x1b[<65;1;1M\x1b[<65;1;1M');
    expect(bridge.execCalls).toEqual([]);
  });

  it('sends arrow keys again after detaching from tmux', async () => {
    const { bridge, session } = await createTmuxHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=detached' });
    await session.detachTmuxSession();
    bridge.written.length = 0;

    session.scrollRows({ rows: 1 });

    expect(bridge.written.join('')).toBe('\x1b[B');
  });

  it('enables remote scrolling while tmux is attached', async () => {
    const { session } = await createTmuxHarness();
    expect(session.isRemoteScrollEnabled).toBe(true);
    expect(session.isTmuxAttached).toBe(true);
  });

  it('disables remote scrolling again after detaching from tmux', async () => {
    const { bridge, session } = await createTmuxHarness();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux-detach=detached' });
    await session.detachTmuxSession();
    expect(session.isRemoteScrollEnabled).toBe(false);
    expect(session.isTmuxAttached).toBe(false);
  });
});

describe('TerminalSession.captureTmuxPane', () => {
  const rowTexts = (rows: { segments: { text: string }[] }[]): string[] => {
    return rows.map((row) => {
      return row.segments.map((segment) => {
        return segment.text;
      }).join('');
    });
  };

  it('captures the pane with its history through the exec channel', async () => {
    const harness = createHarness();
    await startWithTmuxAttached(harness);
    harness.session.resize({ cols: 80, rows: 5 });
    harness.bridge.execCalls.length = 0;
    harness.bridge.queueExecResult({
      exitCode: 0,
      stderr: '',
      stdout: 'tmux-capture=0 0 80 4\nold-1\nold-2\n\x1b[31mlive-1\x1b[39m\nlive-2\nlive-3\nlive-4\n',
    });

    const document = await harness.session.captureTmuxPane();

    expect(harness.bridge.execCalls[0]).toContain('capture-pane -p -e');
    expect(document).not.toBeNull();
    // Two history rows above the pane, then one pad row for the status line.
    expect(rowTexts(document?.snapshot.rows ?? [])).toEqual([
      'old-1',
      'old-2',
      'live-1',
      'live-2',
      'live-3',
      'live-4',
      '',
    ]);
    expect(document?.snapshot.rows[2].segments[0].fgColor).toBeDefined();
    expect(document?.screenTopLine).toBe(2);
    expect(document?.colOffset).toBe(0);
  });

  it('skips the exec while tmux is not attached', async () => {
    const harness = createHarness();
    await harness.session.start(profile);
    harness.bridge.execCalls.length = 0;

    expect(await harness.session.captureTmuxPane()).toBeNull();
    expect(harness.bridge.execCalls).toEqual([]);
  });

  it('resolves null when the capture output is unusable', async () => {
    const harness = createHarness();
    await startWithTmuxAttached(harness);
    harness.bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '' });

    expect(await harness.session.captureTmuxPane()).toBeNull();
  });
});

describe('TerminalSession.isRemoteScrollEnabled', () => {
  it('stays off for a plain shell without mouse tracking', async () => {
    const { session } = createHarness();
    await session.start(profile);
    expect(session.isRemoteScrollEnabled).toBe(false);
    expect(session.isTmuxAttached).toBe(false);
  });

  it('turns on when the host tracks the mouse', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    bridge.emitData('\x1b[?1000h');
    await waitForEmulatorWrites();
    expect(session.isRemoteScrollEnabled).toBe(true);
  });
});

describe('TerminalSession.pollTmuxSessionStatuses', () => {
  const STATUS_STDOUT = 'S:1:work\nS:1:play\nP:1700000000:0:4101:0:zsh:work\nP:1700000000:0:4201:0:zsh:play\nC:5:/dev/pts/2:play\nC:9:/dev/pts/7:work\n';

  const createClockHarness = (startAtMs: number) => {
    const clock = { nowMs: startAtMs };
    const bridge = createMockSshBridge();
    const session = new TerminalSession({
      port: bridge,
      createEmulator: createTerminalEmulator,
      now: () => {
        return clock.nowMs;
      },
    });

    return { bridge, clock, session };
  };

  it('polls over the exec channel, never a login shell, and includes the first process sample', async () => {
    const { bridge, session } = createClockHarness(1_700_000_000_000);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile);
    await waitForEmulatorWrites();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: `${STATUS_STDOUT}R:4101\n` });

    const statuses = await session.pollTmuxSessionStatuses({ isDisplayed: true });

    expect(bridge.loginShellCalls).toEqual([]);
    expect(bridge.execCalls[1]).toBe(tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded: true }));
    expect(statuses?.map((status) => {
      return {
        isAttachedByApp: status.isAttachedByApp,
        isAttachedElsewhere: status.isAttachedElsewhere,
        isOpen: status.isOpen,
        isRunning: status.isRunning,
        name: status.name,
      };
    })).toEqual([
      { isAttachedByApp: true, isAttachedElsewhere: false, isOpen: true, isRunning: true, name: 'work' },
      { isAttachedByApp: false, isAttachedElsewhere: true, isOpen: false, isRunning: false, name: 'play' },
    ]);
  });

  it('samples the process tree at most every ten seconds and keeps the last sample between', async () => {
    const { bridge, clock, session } = createClockHarness(1_700_000_000_000);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile);
    await waitForEmulatorWrites();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: `${STATUS_STDOUT}R:4101\n` });
    await session.pollTmuxSessionStatuses({ isDisplayed: true });

    clock.nowMs += 2000;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STATUS_STDOUT });
    const cached = await session.pollTmuxSessionStatuses({ isDisplayed: true });

    expect(bridge.execCalls[2]).toBe(tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded: false }));
    expect(cached?.[0]?.isRunning).toBe(true);

    clock.nowMs += 8000;
    await session.pollTmuxSessionStatuses({ isDisplayed: true });

    expect(bridge.execCalls[3]).toBe(tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded: true }));
  });

  it('marks nothing open or attached by this app while the shell is detached', async () => {
    const { bridge, session } = createClockHarness(1_700_000_000_000);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile, { shouldAttachTmux: false });
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STATUS_STDOUT });

    const statuses = await session.pollTmuxSessionStatuses({ isDisplayed: true });

    expect(statuses?.[0]?.isOpen).toBe(false);
    expect(statuses?.[0]?.isAttachedByApp).toBe(false);
    expect(statuses?.[0]?.isAttachedElsewhere).toBe(true);
  });

  it("keeps taking the shell for attached while a just-typed attach may still be starting", async () => {
    const { bridge, session } = createClockHarness(1_700_000_000_000);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE });
    await session.start(profile);
    await waitForEmulatorWrites();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'S:1:work\nS:1:play\nC:5:/dev/pts/9:play\n' });

    const statuses = await session.pollTmuxSessionStatuses({ isDisplayed: true });

    expect(session.isRemoteScrollEnabled).toBe(true);
    expect(statuses?.[0]?.isAttachedByApp).toBe(false);
  });

  it("stops taking the shell for attached once its terminal holds no client and no attach is starting", async () => {
    const { bridge, clock, session } = createClockHarness(1_700_000_000_000);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE });
    await session.start(profile);
    await waitForEmulatorWrites();
    clock.nowMs += constant.tmux.ownClient.attachGraceMs;
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'S:1:work\nS:1:play\nC:5:/dev/pts/9:play\n' });

    await session.pollTmuxSessionStatuses({ isDisplayed: true });

    expect(session.isRemoteScrollEnabled).toBe(false);
  });

  it("takes a raw shell for attached once a client shows on its own terminal", async () => {
    const { bridge, session } = createClockHarness(1_700_000_000_000);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE });
    await session.start(profile, { shouldAttachTmux: false });
    await waitForEmulatorWrites();
    expect(session.isRemoteScrollEnabled).toBe(false);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STATUS_STDOUT });

    const statuses = await session.pollTmuxSessionStatuses({ isDisplayed: true });

    expect(session.isRemoteScrollEnabled).toBe(true);
    expect(statuses?.[0]?.isAttachedByApp).toBe(true);
    expect(statuses?.[1]?.isAttachedElsewhere).toBe(true);
  });

  it('marks nothing open on a server whose terminal is not displayed', async () => {
    const { bridge, session } = createClockHarness(1_700_000_000_000);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'tmux=present\nuid=1000\n' });
    await session.start(profile);
    await waitForEmulatorWrites();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STATUS_STDOUT });

    const statuses = await session.pollTmuxSessionStatuses({ isDisplayed: false });

    expect(statuses?.[0]?.isOpen).toBe(false);
    expect(statuses?.[0]?.isAttachedByApp).toBe(true);
  });

  it('returns null while not connected or when the exec fails', async () => {
    const { bridge, session } = createClockHarness(1_700_000_000_000);

    expect(await session.pollTmuxSessionStatuses({ isDisplayed: true })).toBeNull();
    expect(bridge.execCalls).toEqual([]);

    await session.start(profile);
    await waitForEmulatorWrites();
    bridge.queueExecResult(new Error('exec channel refused'));

    expect(await session.pollTmuxSessionStatuses({ isDisplayed: true })).toBeNull();
  });

  it('skips a poll while the previous one is still in flight', async () => {
    const { bridge, session } = createClockHarness(1_700_000_000_000);
    await session.start(profile);
    await waitForEmulatorWrites();
    const controls = bridge.deferNextExec();
    const first = session.pollTmuxSessionStatuses({ isDisplayed: true });
    await waitForEmulatorWrites();

    expect(await session.pollTmuxSessionStatuses({ isDisplayed: true })).toBeNull();

    controls.resolve({ exitCode: 0, stderr: '', stdout: STATUS_STDOUT });

    expect((await first)?.map((status) => {
      return status.name;
    })).toEqual(['work', 'play']);
  });
});

describe('TerminalSession.subscribeOutput', () => {
  it('notifies only once the chunk is parsed into the snapshot', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    const seenTexts: (string | undefined)[] = [];
    session.subscribeOutput(() => {
      seenTexts.push(session.snapshot().rows[0]?.segments[0]?.text);
    });

    bridge.emitData('hello');

    expect(seenTexts).toEqual([]);
    await waitForEmulatorWrites();
    expect(seenTexts).toEqual(['hello']);
  });

  it('stops notifying after a listener unsubscribes', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    const listener = jest.fn();
    const unsubscribe = session.subscribeOutput(listener);

    unsubscribe();
    bridge.emitData('hello');
    await waitForEmulatorWrites();

    expect(listener).not.toHaveBeenCalled();
  });

  it('notifies after a resize without waiting for output', async () => {
    const { session } = createHarness();
    await session.start(profile);
    const listener = jest.fn();
    session.subscribeOutput(listener);

    session.resize({ cols: 101, rows: 31 });

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('ignores the parse of a replaced emulator', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    const listener = jest.fn();
    session.subscribeOutput(listener);

    bridge.emitData('old');
    await session.start(profile);
    await waitForEmulatorWrites();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('TerminalSession.verifyConnection', () => {
  const TIMEOUT_MS = constant.server.connectionProbeTimeoutMs;

  const createConnectedProbeHarness = async () => {
    const clock = { nowMs: 1_700_000_000_000 };
    const bridge = createMockSshBridge();
    const session = new TerminalSession({
      port: bridge,
      createEmulator: createTerminalEmulator,
      now: () => {
        return clock.nowMs;
      },
    });
    await session.start(profile);
    await waitForEmulatorWrites();
    jest.useFakeTimers();
    const elapse = async (ms: number): Promise<void> => {
      clock.nowMs += ms;
      await jest.advanceTimersByTimeAsync(ms);
    };

    return { bridge, clock, elapse, session };
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does nothing while not connected', async () => {
    const { bridge, session } = createHarness();

    await session.verifyConnection();

    expect(bridge.execCalls).toEqual([]);
    expect(session.status).toBe('idle');
  });

  it('stays connected when the server replies and clears the timer', async () => {
    const { bridge, session } = await createConnectedProbeHarness();

    await session.verifyConnection();

    expect(bridge.execCalls[bridge.execCalls.length - 1]).toBe('true');
    expect(jest.getTimerCount()).toBe(0);
    expect(session.status).toBe('connected');
  });

  it('counts a rejected exec as alive', async () => {
    const { bridge, session } = await createConnectedProbeHarness();
    bridge.queueExecResult(new Error('exec channel refused'));

    await session.verifyConnection();

    expect(jest.getTimerCount()).toBe(0);
    expect(session.status).toBe('connected');
  });

  it('counts shell data received during the probe as alive', async () => {
    const { bridge, elapse, session } = await createConnectedProbeHarness();
    bridge.deferNextExec();
    const probe = session.verifyConnection();

    bridge.emitData('still here');
    await elapse(TIMEOUT_MS);
    await probe;

    expect(session.status).toBe('connected');
  });

  it('closes the session when the timer wins', async () => {
    const { bridge, elapse, session } = await createConnectedProbeHarness();
    const controls = bridge.deferNextExec();
    const probe = session.verifyConnection();

    await elapse(TIMEOUT_MS);
    await probe;
    controls.reject(new Error('late failure'));

    expect(session.status).toBe('closed');
    expect(bridge.disconnectCount).toBe(1);
  });

  it('ignores the verdict of a superseded probe', async () => {
    const { bridge, elapse, session } = await createConnectedProbeHarness();
    bridge.deferNextExec();
    const controls = bridge.deferNextExec();
    const older = session.verifyConnection();
    await elapse(TIMEOUT_MS - 1000);
    const newer = session.verifyConnection();

    await elapse(1000);
    await older;
    controls.resolve({ exitCode: 0, stderr: '', stdout: '' });
    await newer;

    expect(session.status).toBe('connected');
  });

  it('is inconclusive when the app was suspended during the probe', async () => {
    const { bridge, clock, elapse, session } = await createConnectedProbeHarness();
    bridge.deferNextExec();
    const probe = session.verifyConnection();

    clock.nowMs += 60_000;
    await elapse(TIMEOUT_MS);
    await probe;

    expect(session.status).toBe('connected');
    expect(bridge.disconnectCount).toBe(0);
  });

  it('ignores the verdict for a connection that was restarted', async () => {
    const { bridge, elapse, session } = await createConnectedProbeHarness();
    bridge.deferNextExec();
    const probe = session.verifyConnection();

    await session.start(profile);
    await elapse(TIMEOUT_MS);
    await probe;

    expect(session.status).toBe('connected');
  });

  it('ignores the verdict for a connection that already closed', async () => {
    const { bridge, elapse, session } = await createConnectedProbeHarness();
    bridge.deferNextExec();
    const probe = session.verifyConnection();

    bridge.emitError({ code: 'network', message: 'socket reset' });
    await elapse(TIMEOUT_MS);
    await probe;

    expect(session.status).toBe('error');
  });
});

describe('TerminalSession.readTmuxSessions', () => {
  const STDOUT = 'S:1:work\nS:1:play\nC:5:/dev/pts/2:play\nC:9:/dev/pts/7:work\n';

  it('lists over one exec with the current session of the attached shell', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STDOUT });

    const result = await session.readTmuxSessions();

    expect(result).toEqual({ kind: 'sessions', currentSessionName: 'work', sessionNames: ['work', 'play'] });
    expect(bridge.execCalls.slice(1)).toEqual([tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded: false })]);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it("names the session of the client on the shell's own terminal, not the newest client's", async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    bridge.queueOwnTtyResult({ exitCode: 0, stderr: '', stdout: OWN_TTY_TABLE.replace('pts/7', 'pts/2') });
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STDOUT });

    const result = await session.readTmuxSessions();

    expect(result).toEqual({ kind: 'sessions', currentSessionName: 'play', sessionNames: ['work', 'play'] });
  });

  it('returns null while the attached client is not listed yet', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: 'S:1:work\nS:1:play\n' });

    expect(await session.readTmuxSessions()).toBeNull();
  });

  it('reports no current session while the shell is detached', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile, { shouldAttachTmux: false });
    await waitForEmulatorWrites();
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STDOUT });

    const result = await session.readTmuxSessions();

    expect(result).toEqual({ kind: 'sessions', currentSessionName: null, sessionNames: ['work', 'play'] });
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns null while not connected, when the exec fails and when nothing is listed', async () => {
    const { bridge, session } = createHarness();
    expect(await session.readTmuxSessions()).toBeNull();
    expect(bridge.execCalls).toEqual([]);

    await session.start(profile);
    await waitForEmulatorWrites();
    bridge.queueExecResult(new Error('exec channel refused'));
    expect(await session.readTmuxSessions()).toBeNull();

    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '' });
    expect(await session.readTmuxSessions()).toBeNull();
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns null when the connection changed meanwhile', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();
    const controls = bridge.deferNextExec();
    const read = session.readTmuxSessions();
    await waitForEmulatorWrites();

    await session.start(profile);
    controls.resolve({ exitCode: 0, stderr: '', stdout: STDOUT });

    expect(await read).toBeNull();
  });

  it('does not cancel a listing that is in flight', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();
    const controls = bridge.deferNextExec();
    const listing = session.listTmuxSessions();
    await waitForEmulatorWrites();

    await session.readTmuxSessions();
    controls.resolve({ exitCode: 0, stderr: '', stdout: 'ts=work\nrc=0\n' });

    expect(await listing).toEqual({ kind: 'sessions', currentSessionName: null, sessionNames: ['work'] });
  });
});

describe('TerminalSession.readMachineHostname', () => {
  const HOSTNAME_STDOUT = 'workstation-42\n';

  it('waits out the tmux auto-attach, then reads the hostname over one exec', async () => {
    const { bridge, session } = createHarness();
    const controls = bridge.deferNextExec();
    await session.start(profile);

    const read = session.readMachineHostname();
    await waitForEmulatorWrites();
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript]);

    controls.resolve({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: HOSTNAME_STDOUT });

    expect(await read).toBe('workstation-42');
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript, 'hostname']);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('returns null while not connected, without an exec', async () => {
    const { bridge, session } = createHarness();

    expect(await session.readMachineHostname()).toBeNull();
    expect(bridge.execCalls).toEqual([]);
  });

  it('returns null when the exec fails, prints nothing or exits non-zero', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();

    bridge.queueExecResult(new Error('exec channel refused'));
    expect(await session.readMachineHostname()).toBeNull();

    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '\n' });
    expect(await session.readMachineHostname()).toBeNull();

    bridge.queueExecResult({ exitCode: 127, stderr: 'hostname: not found', stdout: HOSTNAME_STDOUT });
    expect(await session.readMachineHostname()).toBeNull();
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('keeps the last non-empty line, so an rc that prints during the exec does not hide the hostname', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();

    // A fish config.fish or a BASH_ENV script prints in a non-interactive exec too.
    bridge.queueExecResult({
      exitCode: 0,
      stderr: '',
      stdout: 'Welcome to fish, the friendly interactive shell\n> set -g fish_greeting\nworkstation-42\n',
    });

    expect(await session.readMachineHostname()).toBe('workstation-42');
  });

  it('ignores blank lines around the hostname and a carriage return before it', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();

    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: '\nworkstation-42\r\n\n   \n' });

    expect(await session.readMachineHostname()).toBe('workstation-42');
  });

  it('does not issue the read onto a connection that closed while it waited', async () => {
    const { bridge, session } = createHarness();
    const controls = bridge.deferNextExec();
    await session.start(profile);

    const read = session.readMachineHostname();
    await waitForEmulatorWrites();
    bridge.emitClosed('eof');
    controls.resolve({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });

    expect(await read).toBeNull();
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript]);
  });

  it('returns null when the connection changed meanwhile', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();
    const controls = bridge.deferNextExec();
    const read = session.readMachineHostname();
    await waitForEmulatorWrites();

    await session.start(profile);
    controls.resolve({ exitCode: 0, stderr: '', stdout: HOSTNAME_STDOUT });

    expect(await read).toBeNull();
    expect(session.status).toBe('connected');
  });
});

describe('TerminalSession.locateTmuxSession', () => {
  // The agent (9001) runs under the shell of the pane of "work" (4101); "play" sits in another directory.
  const STDOUT =
    'P:4101:1700000002:/home/user/app:work\n' +
    'P:4201:1700000090:/home/user/other:play\n' +
    'R:9001 80088\n' +
    'R:80088 4101\n' +
    'R:4101 3900\n' +
    'R:3900 1\n';

  it('waits out the tmux auto-attach, then names the session holding the pid over one exec', async () => {
    const { bridge, session } = createHarness();
    const controls = bridge.deferNextExec();
    await session.start(profile);

    const located = session.locateTmuxSession({ pid: 9001 });
    await waitForEmulatorWrites();
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript]);

    controls.resolve({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STDOUT });

    expect(await located).toEqual({ kind: 'found', matchedBy: 'pid', sessionName: 'work' });
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript, tmuxLocateUtil.toLocateScript()]);
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('answers with the cwd fallback when the pid sits under no pane', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({
      exitCode: 0,
      stderr: '',
      stdout: 'P:4201:1700000090:/home/user/other:play\nR:9001 3900\nR:3900 1\n',
    });

    const located = await session.locateTmuxSession({ cwd: '/home/user/other', pid: 9001 });

    expect(located).toEqual({ kind: 'found', matchedBy: 'cwd', sessionName: 'play' });
  });

  it('reports not-found when no pane holds the pid and no cwd is given', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);
    bridge.queueExecResult({ exitCode: 0, stderr: '', stdout: STDOUT });

    expect(await session.locateTmuxSession({ pid: 5555 })).toEqual({ kind: 'not-found' });
  });

  it('reports an error while not connected, without an exec', async () => {
    const { bridge, session } = createHarness();

    expect(await session.locateTmuxSession({ pid: 9001 })).toEqual({
      kind: 'error',
      message: 'Could not locate the tmux session: the terminal is not connected',
    });
    expect(bridge.execCalls).toEqual([]);
  });

  it('reports an error when the exec fails or the script exits non-zero', async () => {
    const harness = createHarness();
    const { bridge, session } = harness;
    await startWithTmuxAttached(harness);

    bridge.queueExecResult(new Error('exec channel refused'));
    expect(await session.locateTmuxSession({ pid: 9001 })).toEqual({
      kind: 'error',
      message: 'Could not locate the tmux session: exec channel refused',
    });

    bridge.queueExecResult({ exitCode: 127, stderr: 'sh: ps: not found', stdout: STDOUT });
    expect(await session.locateTmuxSession({ pid: 9001 })).toEqual({
      kind: 'error',
      message: 'Could not locate the tmux session: the remote script exited with code 127',
    });
    expect(bridge.loginShellCalls).toEqual([]);
  });

  it('reports an error when the connection changed meanwhile', async () => {
    const { bridge, session } = createHarness();
    await session.start(profile);
    await waitForEmulatorWrites();
    const controls = bridge.deferNextExec();
    const located = session.locateTmuxSession({ pid: 9001 });
    await waitForEmulatorWrites();

    await session.start(profile);
    controls.resolve({ exitCode: 0, stderr: '', stdout: STDOUT });

    expect(await located).toEqual({
      kind: 'error',
      message: 'Could not locate the tmux session: the connection changed meanwhile',
    });
  });

  it('does not issue the locate onto a connection that closed while it waited', async () => {
    const { bridge, session } = createHarness();
    const controls = bridge.deferNextExec();
    await session.start(profile);

    const located = session.locateTmuxSession({ pid: 9001 });
    await waitForEmulatorWrites();
    bridge.emitClosed('eof');
    controls.resolve({ exitCode: 0, stderr: '', stdout: 'tmux=missing\npm=apt-get\nuid=1000\n' });

    expect(await located).toEqual({
      kind: 'error',
      message: 'Could not locate the tmux session: the connection changed meanwhile',
    });
    expect(bridge.execCalls).toEqual([tmuxCheckUtil.probeScript]);
  });
});
