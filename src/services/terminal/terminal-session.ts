import { constant } from '@/constants/constant';
import { shellHistoryUtil } from '@/services/ssh/shell-history-util';
import { CursorModeTracker } from '@/services/terminal/cursor-mode-tracker';
import { keySequences } from '@/services/terminal/key-sequences';
import type { TerminalMousePosition } from '@/services/terminal/key-sequences';
import { remoteBrowseUtil } from '@/services/terminal/remote-browse';
import { sshTerminalPort } from '@/services/terminal/ssh-terminal-port';
import type { SshTerminalPort } from '@/services/terminal/ssh-terminal-port';
import { tmuxAttachUtil } from '@/services/terminal/tmux-attach';
import { tmuxCheckUtil } from '@/services/terminal/tmux-check';
import type { TmuxListOutcome } from '@/services/terminal/tmux-check';
import type { TmuxLocateMatchSource } from '@/services/terminal/tmux-locate';
import { tmuxLocateUtil } from '@/services/terminal/tmux-locate';
import { createTerminalEmulator } from '@/services/terminal/terminal-emulator';
import type { TerminalEmulator, TerminalEmulatorFactory } from '@/services/terminal/terminal-emulator';
import type { TerminalSnapshot } from '@/services/terminal/terminal-serializer';
import { tmuxPaneDocumentUtil } from '@/services/terminal/tmux-pane-document';
import { tmuxSessionStatusUtil } from '@/services/terminal/tmux-session-status';
import type { TmuxSessionMemory, TmuxSessionStatus } from '@/services/terminal/tmux-session-status';
import { tmuxStatusUtil } from '@/services/terminal/tmux-status';
import type { TmuxPaneDocument } from '@/services/terminal/tmux-pane-document';
import type {
  SshBridgeError,
  SshBridgeEventError,
  SshBridgeEventSubscription,
  SshConnectOptions,
} from '@/services/terminal/ssh-terminal-types';

export type TerminalSessionStatus =
  | 'idle'
  | 'connecting'
  | 'host-key-unknown'
  | 'host-key-changed'
  | 'connected'
  | 'closed'
  | 'error';

export type PendingHostKey = { fingerprint: string; hostKeyLine: string };

export type TmuxPrompt = { installCommand: string | null };

export type TmuxSessionListResult =
  | { kind: 'sessions'; currentSessionName: string | null; sessionNames: string[] }
  | { kind: 'error'; message: string };

export type TmuxSessionLocateResult =
  | { kind: 'found'; matchedBy: TmuxLocateMatchSource; sessionName: string }
  | { kind: 'not-found' }
  | { kind: 'error'; message: string };

export type TerminalSessionState = {
  status: TerminalSessionStatus;
  error?: { code: string; message: string };
  pendingHostKey?: PendingHostKey;
  tmuxPrompt?: TmuxPrompt;
};

export type TerminalSessionListener = (state: TerminalSessionState) => void;

type ParentPidSample = { parentPids: ReadonlySet<number>; sampledAtMs: number };

const TMUX_SCROLL_FLUSH_DELAY_MS = 120;
// A probe verdict this far past its timeout means the app was suspended.
const PROBE_SUSPENDED_MARGIN_MS = 1000;
const ACTIVE_STATUSES: readonly TerminalSessionStatus[] = [
  'connecting',
  'connected',
  'host-key-unknown',
  'host-key-changed',
];

const hostTokenOf = (hostKeyLine: string): string => {
  return hostKeyLine.split(/\s+/)[0] ?? '';
};

const mergeHostKeyLine = (acceptedHostKeys: string[], hostKeyLine: string): string[] => {
  const hostToken = hostTokenOf(hostKeyLine);
  const otherHosts = acceptedHostKeys.filter((line) => {
    return hostTokenOf(line) !== hostToken;
  });
  return [...otherHosts, hostKeyLine];
};

export class TerminalSession {
  private state: TerminalSessionState = { status: 'idle' };
  private readonly listeners = new Set<TerminalSessionListener>();
  private readonly port: SshTerminalPort;
  private readonly createEmulator: TerminalEmulatorFactory;
  private readonly cursorTracker = new CursorModeTracker();
  private readonly outputListeners = new Set<() => void>();
  private portSubscriptions: SshBridgeEventSubscription[] = [];
  private emulator: TerminalEmulator | null = null;
  private profile: SshConnectOptions | null = null;
  private size: { cols: number; rows: number } = constant.terminal.initialSize;
  private connectionAttemptActive = false;
  private connectionEpoch = 0;
  private connectionProbeSeq = 0;
  private receivedChunkCount = 0;
  private tmuxCheckSeq = 0;
  private tmuxAutoAttach: Promise<void> = Promise.resolve();
  private shouldAttachTmux = true;
  private tmuxAttached = false;
  private pendingTmuxScrollRows = 0;
  private isTmuxScrollFlushScheduled = false;
  private readonly now: () => number;
  private tmuxStatusMemory: ReadonlyMap<string, TmuxSessionMemory> = new Map();
  private parentPidSample: ParentPidSample | null = null;
  private isTmuxStatusPollInFlight = false;

  constructor(params: { port?: SshTerminalPort; createEmulator?: TerminalEmulatorFactory; now?: () => number }) {
    this.port = params.port ?? sshTerminalPort;
    this.createEmulator = params.createEmulator ?? createTerminalEmulator;
    this.now = params.now ?? Date.now;
  }

  get status(): TerminalSessionStatus {
    return this.state.status;
  }

  get currentState(): TerminalSessionState {
    return { ...this.state };
  }

  get isApplicationCursorKeys(): boolean {
    return this.cursorTracker.isApplicationCursorKeys;
  }

  get isMouseTrackingEnabled(): boolean {
    return this.emulator?.isMouseTrackingEnabled ?? false;
  }

  get isRemoteScrollEnabled(): boolean {
    return this.tmuxAttached || this.isMouseTrackingEnabled;
  }

  get isTmuxAttached(): boolean {
    return this.tmuxAttached;
  }

  scrollRows(params: { rows: number; x?: number; y?: number }): void {
    if (this.emulator === null || params.rows === 0) {
      return;
    }
    if (this.emulator.isMouseTrackingEnabled) {
      this.writeKeyScrollRows({
        isMouseTrackingEnabled: true,
        rows: params.rows,
        x: params.x,
        y: params.y,
      });
      return;
    }
    if (this.tmuxAttached) {
      this.queueTmuxScrollRows(params.rows);
      return;
    }
    this.writeKeyScrollRows({ isMouseTrackingEnabled: false, rows: params.rows });
  }

  private writeKeyScrollRows(params: {
    isMouseTrackingEnabled: boolean;
    rows: number;
    x?: number;
    y?: number;
  }): void {
    if (this.emulator === null) {
      return;
    }
    const snapshot = this.emulator.snapshotRows();
    this.write(
      keySequences.scrollSequence({
        isApplicationCursorKeys: this.cursorTracker.isApplicationCursorKeys,
        isMouseTrackingEnabled: params.isMouseTrackingEnabled,
        rows: params.rows,
        x: params.x ?? snapshot.cursor.x,
        y: params.y ?? snapshot.cursor.y,
      })
    );
  }

  private queueTmuxScrollRows(rows: number): void {
    this.pendingTmuxScrollRows += rows;
    if (this.isTmuxScrollFlushScheduled) {
      return;
    }
    this.isTmuxScrollFlushScheduled = true;
    setTimeout(() => {
      this.isTmuxScrollFlushScheduled = false;
      void this.flushTmuxScrollRows();
    }, TMUX_SCROLL_FLUSH_DELAY_MS);
  }

  private async flushTmuxScrollRows(): Promise<void> {
    while (this.pendingTmuxScrollRows !== 0 && this.state.status === 'connected') {
      const rows = this.pendingTmuxScrollRows;
      this.pendingTmuxScrollRows = 0;
      try {
        await this.port.exec(tmuxAttachUtil.toScrollScript({ rows }));
      } catch {
        return;
      }
    }
  }

  // A tap on a mouse-tracking host is a left click on the tapped cell. Returns
  // whether one went out: a host that tracks no mouse would read the report as
  // keystrokes.
  clickCell(position: TerminalMousePosition): boolean {
    const emulator = this.emulator;
    if (emulator === null || emulator.mouseTracking === null) {
      return false;
    }
    const sequence = keySequences.clickSequence({ ...emulator.mouseTracking, ...position });
    if (sequence === '') {
      return false;
    }
    this.write(sequence);

    return true;
  }

  // The live screen only holds tmux's repaint of one window, so selections
  // that span more than a screen read the pane and its history from tmux
  // itself. Null when tmux is not attached or the capture fails; callers
  // then keep selecting over the live screen.
  async captureTmuxPane(): Promise<TmuxPaneDocument | null> {
    if (!this.tmuxAttached || this.state.status !== 'connected') {
      return null;
    }
    try {
      const result = await this.port.exec(
        tmuxAttachUtil.toCaptureScript({ historyRows: constant.terminal.selection.tmuxHistoryRows })
      );
      const capture = tmuxAttachUtil.toCaptureOutcome({ stdout: result.stdout });
      if (capture === null) {
        return null;
      }
      return await tmuxPaneDocumentUtil.toDocument({
        capture,
        createEmulator: this.createEmulator,
        screenRowCount: this.size.rows,
      });
    } catch {
      return null;
    }
  }

  isActiveFor(profile: SshConnectOptions): boolean {
    if (this.profile === null || !ACTIVE_STATUSES.includes(this.state.status)) {
      return false;
    }
    return (
      this.profile.host === profile.host &&
      this.profile.port === profile.port &&
      this.profile.username === profile.username
    );
  }

  subscribe(listener: TerminalSessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // Fires once the emulator has parsed a chunk, so a snapshot taken by the
  // listener already contains it.
  subscribeOutput(listener: () => void): () => void {
    this.outputListeners.add(listener);
    return () => {
      this.outputListeners.delete(listener);
    };
  }

  // shouldAttachTmux: false leaves the fresh shell raw (the instance view)
  // instead of auto-attaching tmux right after connect.
  async start(
    profile: SshConnectOptions,
    params: { shouldAttachTmux?: boolean; size?: { cols: number; rows: number } } = {}
  ): Promise<void> {
    this.profile = profile;
    this.size = params.size ?? this.size;
    this.shouldAttachTmux = params.shouldAttachTmux ?? true;
    this.teardownConnection();
    this.cursorTracker.reset();
    this.tmuxAttached = false;
    this.pendingTmuxScrollRows = 0;
    this.connectionEpoch += 1;
    this.resetTmuxStatus();
    this.emulator = this.createEmulator(this.size);
    this.updateState({ status: 'connecting' });
    this.connectionAttemptActive = true;
    this.portSubscriptions = [
      this.port.addListener('data', (event) => {
        this.handleData(event.value);
      }),
      this.port.addListener('closed', () => {
        this.handleClosed();
      }),
      this.port.addListener('error', (event) => {
        this.handlePortError(event);
      }),
    ];
    try {
      await this.port.connect({ ...profile, cols: this.size.cols, rows: this.size.rows });
      this.tmuxAutoAttach = this.initializeTmuxAfterConnect();
      this.updateState({ status: 'connected' });
    } catch (error) {
      this.handleConnectFailure(error);
    }
  }

  acceptHostKey(): void {
    const pendingHostKey = this.state.pendingHostKey;
    if (this.profile === null || pendingHostKey === undefined) {
      return;
    }
    this.profile = {
      ...this.profile,
      acceptedHostKeys: mergeHostKeyLine(this.profile.acceptedHostKeys, pendingHostKey.hostKeyLine),
    };
    const profile = this.profile;
    void this.start(profile, { shouldAttachTmux: this.shouldAttachTmux });
  }

  rejectHostKey(): void {
    if (this.state.pendingHostKey === undefined) {
      return;
    }
    this.updateState({
      status: 'error',
      error: { code: 'host-key-rejected', message: 'Host key was rejected' },
    });
  }

  dismissTmuxPrompt(): void {
    if (this.state.tmuxPrompt === undefined) {
      return;
    }
    const { error, pendingHostKey, status } = this.state;
    this.updateState({ error, pendingHostKey, status });
  }

  async listTmuxSessions(): Promise<TmuxSessionListResult> {
    // Wait out the on-connect auto-attach: bumping tmuxCheckSeq while its probe
    // is still in flight cancels the attach, and listing earlier reads
    // pre-attach tmux state (stale clients from dropped connections).
    await this.tmuxAutoAttach;
    const seq = ++this.tmuxCheckSeq;
    if (this.state.status !== 'connected') {
      return { kind: 'sessions', currentSessionName: null, sessionNames: [] };
    }
    try {
      await this.port.runInLoginShell(tmuxCheckUtil.loginListScript);
      if (seq !== this.tmuxCheckSeq || this.state.status !== 'connected') {
        return { kind: 'sessions', currentSessionName: null, sessionNames: [] };
      }
      const result = await this.port.exec(tmuxCheckUtil.readListScript);
      if (seq !== this.tmuxCheckSeq || this.state.status !== 'connected') {
        return { kind: 'sessions', currentSessionName: null, sessionNames: [] };
      }

      return this.toTmuxListResult({
        outcome: tmuxCheckUtil.parseListOutcome({
          stdout: result.stdout,
        }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      return { kind: 'error', message: `Could not list tmux sessions: ${message}` };
    }
  }

  // The listing for the moment the app is backgrounded: one exec, because a
  // login shell may not finish before the app is suspended. Unlike
  // listTmuxSessions it leaves tmuxCheckSeq alone, so it cancels no real
  // listing. Null means the caller keeps what it has.
  async readTmuxSessions(): Promise<TmuxSessionListResult | null> {
    await this.tmuxAutoAttach;
    if (this.state.status !== 'connected') {
      return null;
    }
    const epoch = this.connectionEpoch;
    try {
      const isProcessTreeIncluded = false;
      const result = await this.port.exec(tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded }));
      if (epoch !== this.connectionEpoch || this.state.status !== 'connected') {
        return null;
      }
      const { clientRows, sessionRows } = tmuxStatusUtil.parse({ isProcessTreeIncluded, stdout: result.stdout });
      if (sessionRows.length === 0) {
        return null;
      }
      const ownClient = tmuxStatusUtil.toOwnClient({ clientRows });
      // The attach command was typed but its client is not up yet: reporting
      // no current session would make the caller forget the remembered one.
      if (this.tmuxAttached && ownClient === null) {
        return null;
      }

      return {
        kind: 'sessions',
        currentSessionName: this.toOwnCurrentSessionName(ownClient?.session ?? null),
        sessionNames: sessionRows.map((row) => {
          return row.name;
        }),
      };
    } catch {
      return null;
    }
  }

  // The OS hostname of the machine behind the connection, so a deep link
  // naming that machine can be matched to this instance. One exec, so it
  // adds no shell history. Null means nothing was learned: not connected,
  // the connection changed under the read, or the exec failed or printed
  // nothing. Like readTmuxSessions it waits out the on-connect auto-attach,
  // so the hostname exec never overtakes the tmux probe.
  async readMachineHostname(): Promise<string | null> {
    if (this.state.status !== 'connected') {
      return null;
    }
    const epoch = this.connectionEpoch;
    try {
      await this.tmuxAutoAttach;
      if (epoch !== this.connectionEpoch || this.state.status !== 'connected') {
        return null;
      }
      const execResult = await this.port.exec('hostname');
      if (epoch !== this.connectionEpoch || this.state.status !== 'connected') {
        return null;
      }
      const hostname = this.toHostnameOf({ stdout: execResult.stdout });
      if (execResult.exitCode !== 0 || hostname === null) {
        return null;
      }

      return hostname;
    } catch {
      return null;
    }
  }

  // Names the tmux session that holds the process `pid` on this machine, so a
  // caller can focus it: the pane whose process the pid is or whose process
  // tree contains it, else, when a cwd is given, the most recently active pane
  // whose directory is that cwd (matchedBy is then 'cwd', a guess the caller
  // should announce). Like readMachineHostname it waits out the on-connect
  // auto-attach and runs one exec. A failed exec, or a connection that changed
  // meanwhile, is an error; 'not-found' means the lookup ran and no pane
  // matched, including a pid that exited or runs under no pane.
  async locateTmuxSession(params: { cwd?: string; pid?: number }): Promise<TmuxSessionLocateResult> {
    const { cwd, pid } = params;
    if (this.state.status !== 'connected') {
      return { kind: 'error', message: 'Could not locate the tmux session: the terminal is not connected' };
    }
    const epoch = this.connectionEpoch;
    try {
      await this.tmuxAutoAttach;
      if (!this.isConnectionCurrent(epoch)) {
        return { kind: 'error', message: 'Could not locate the tmux session: the connection changed meanwhile' };
      }
      const execResult = await this.port.exec(tmuxLocateUtil.toLocateScript());
      if (!this.isConnectionCurrent(epoch)) {
        return { kind: 'error', message: 'Could not locate the tmux session: the connection changed meanwhile' };
      }
      if (execResult.exitCode !== 0) {
        return {
          kind: 'error',
          message: `Could not locate the tmux session: the remote script exited with code ${String(execResult.exitCode)}`,
        };
      }
      const snapshot = tmuxLocateUtil.parse({ stdout: execResult.stdout });
      const located = tmuxLocateUtil.toLocatedSession({ cwd, pid, snapshot });
      if (located === null) {
        return { kind: 'not-found' };
      }

      return { kind: 'found', matchedBy: located.matchedBy, sessionName: located.sessionName };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      return { kind: 'error', message: `Could not locate the tmux session: ${message}` };
    }
  }

  // Status of every tmux session for the drawer dots. It runs on the exec
  // channel, not in a login shell like listTmuxSessions: a login shell per
  // poll would cost far more and record one history enable line every poll.
  // isDisplayed tells whether this server's terminal is the one on screen;
  // only then is the session this shell is attached to "open". Null while
  // not connected, while a poll is already in flight, or when it failed.
  async pollTmuxSessionStatuses(params: { isDisplayed: boolean }): Promise<TmuxSessionStatus[] | null> {
    await this.tmuxAutoAttach;
    if (this.state.status !== 'connected' || this.isTmuxStatusPollInFlight) {
      return null;
    }
    this.isTmuxStatusPollInFlight = true;
    const epoch = this.connectionEpoch;
    try {
      const isProcessTreeIncluded = this.isProcessTreeSampleDue();
      const result = await this.port.exec(tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded }));
      if (epoch !== this.connectionEpoch || this.state.status !== 'connected') {
        return null;
      }
      const nowMs = this.now();
      const snapshot = tmuxStatusUtil.parse({ isProcessTreeIncluded, stdout: result.stdout });
      if (snapshot.parentPids !== null) {
        this.parentPidSample = { parentPids: new Set(snapshot.parentPids), sampledAtMs: nowMs };
      }
      // Without an attached shell the newest client is someone else's, so
      // nothing is this app's and every client counts as elsewhere.
      const ownClient = this.tmuxAttached ? tmuxStatusUtil.toOwnClient({ clientRows: snapshot.clientRows }) : null;
      const evaluation = tmuxSessionStatusUtil.evaluate({
        facts: tmuxStatusUtil.toSessionFacts({ ownClientTty: ownClient?.tty ?? null, snapshot }),
        memoryByName: this.tmuxStatusMemory,
        nowMs,
        openSessionName: params.isDisplayed ? (ownClient?.session ?? null) : null,
        parentPids: this.parentPidSample?.parentPids ?? new Set<number>(),
        settings: constant.tmux.sessionStatus,
      });
      this.tmuxStatusMemory = evaluation.memoryByName;

      return evaluation.statuses;
    } catch {
      return null;
    } finally {
      // A reconnect already cleared the flag for its own polls.
      if (epoch === this.connectionEpoch) {
        this.isTmuxStatusPollInFlight = false;
      }
    }
  }

  async killTmuxSession(params: { sessionName: string }): Promise<boolean> {
    const seq = ++this.tmuxCheckSeq;
    if (this.state.status !== 'connected') {
      return false;
    }
    try {
      const result = await this.port.exec(tmuxAttachUtil.toKillSessionScript({ sessionName: params.sessionName }));
      if (seq !== this.tmuxCheckSeq || this.state.status !== 'connected') {
        return false;
      }

      return result.exitCode === 0;
    } catch {
      return false;
    }
  }

  async renameTmuxSession(params: { nextSessionName: string; sessionName: string }): Promise<boolean> {
    const seq = ++this.tmuxCheckSeq;
    if (this.state.status !== 'connected') {
      return false;
    }
    try {
      const result = await this.port.exec(
        tmuxAttachUtil.toRenameSessionScript({
          nextSessionName: params.nextSessionName,
          sessionName: params.sessionName,
        })
      );
      if (seq !== this.tmuxCheckSeq || this.state.status !== 'connected') {
        return false;
      }

      return result.exitCode === 0;
    } catch {
      return false;
    }
  }

  async createTmuxSession(params: { sessionName: string; startPath?: string }): Promise<boolean> {
    const seq = ++this.tmuxCheckSeq;
    if (this.state.status !== 'connected') {
      return false;
    }
    try {
      const result = await this.port.exec(tmuxAttachUtil.toCreateSessionScript(params));
      if (seq !== this.tmuxCheckSeq || this.state.status !== 'connected') {
        return false;
      }

      return result.exitCode === 0;
    } catch {
      return false;
    }
  }

  // A clone is a new session started in the source session's working directory;
  // when the directory cannot be read the clone starts in the default location.
  async cloneTmuxSession(params: { nextSessionName: string; sessionName: string }): Promise<boolean> {
    const seq = ++this.tmuxCheckSeq;
    if (this.state.status !== 'connected') {
      return false;
    }
    let startPath: string | undefined;
    try {
      const result = await this.port.exec(tmuxAttachUtil.toSessionPathScript({ sessionName: params.sessionName }));
      if (seq !== this.tmuxCheckSeq || this.state.status !== 'connected') {
        return false;
      }
      startPath = tmuxAttachUtil.toSessionPathOf({ stdout: result.stdout }) ?? undefined;
    } catch {
      return false;
    }
    return this.createTmuxSession({ sessionName: params.nextSessionName, startPath });
  }

  async focusTmuxSession(params: { sessionName: string }): Promise<boolean> {
    if (this.state.status !== 'connected') {
      return false;
    }
    // The out-of-band switch targets the newest tmux client, which is only this
    // shell while it is attached; a detached shell would instead switch some
    // other client (a zombie from a dropped connection, another device), so it
    // attaches in the shell itself.
    if (!this.tmuxAttached) {
      return this.attachTmuxSessionInShell({ sessionName: params.sessionName });
    }
    try {
      const result = await this.port.exec(
        tmuxAttachUtil.toFocusScript({
          sessionName: params.sessionName,
        })
      );
      if (this.state.status !== 'connected') {
        return false;
      }
      const outcome = tmuxAttachUtil.toFocusOutcome({ stdout: result.stdout });
      if (outcome.kind === 'unknown') {
        return false;
      }
      if (outcome.kind === 'detached') {
        return this.attachTmuxSessionInShell({ sessionName: params.sessionName });
      }

      return true;
    } catch {
      return false;
    }
  }

  async detachTmuxSession(): Promise<boolean> {
    if (this.state.status !== 'connected') {
      return false;
    }
    // Nothing of this shell's to detach; the newest client belongs to someone else.
    if (!this.tmuxAttached) {
      return true;
    }
    try {
      const result = await this.port.exec(tmuxAttachUtil.toDetachScript());
      if (this.state.status !== 'connected') {
        return false;
      }
      const outcome = tmuxAttachUtil.toDetachOutcome({ stdout: result.stdout });
      if (outcome.kind === 'detached') {
        this.tmuxAttached = false;
      }

      return outcome.kind !== 'unknown';
    } catch {
      return false;
    }
  }

  async listRemoteDirectories(params: { path: string }): Promise<string[]> {
    if (this.state.status !== 'connected') {
      throw new Error('Terminal is not connected');
    }
    const entries = await this.port.readDir({ path: params.path });

    return remoteBrowseUtil.toSubdirectoryNames({ entries });
  }

  write(input: string): void {
    if (this.state.status !== 'connected') {
      return;
    }
    void this.port.write(input).catch(() => {
      return;
    });
  }

  resize(params: { cols: number; rows: number }): void {
    if (this.size.cols === params.cols && this.size.rows === params.rows) {
      return;
    }
    this.size = params;
    if (this.emulator !== null) {
      this.emulator.resize(params.cols, params.rows);
      // A silent program prints nothing after a resize, so the reflowed rows
      // would otherwise wait for the next output.
      this.notifyOutput(this.emulator);
    }
    if (this.state.status === 'connected') {
      void this.port.resize(params.cols, params.rows).catch(() => {
        return;
      });
    }
  }

  end(): void {
    if (!this.connectionAttemptActive) {
      return;
    }
    this.teardownConnection();
    this.updateState({ status: 'closed' });
  }

  // Liveness probe for the return to the foreground: a socket that died while
  // the app was suspended reports nothing by itself. Ends the session only
  // when a current, unsuspended probe heard nothing at all.
  async verifyConnection(): Promise<void> {
    if (this.state.status !== 'connected') {
      return;
    }
    const seq = ++this.connectionProbeSeq;
    const epoch = this.connectionEpoch;
    const chunkCount = this.receivedChunkCount;
    const startedAtMs = this.now();
    if (await this.isProbeAnswered()) {
      return;
    }
    if (seq !== this.connectionProbeSeq || epoch !== this.connectionEpoch) {
      return;
    }
    if (chunkCount !== this.receivedChunkCount) {
      return;
    }
    const elapsedMs = this.now() - startedAtMs;
    if (elapsedMs > constant.server.connectionProbeTimeoutMs + PROBE_SUSPENDED_MARGIN_MS) {
      return;
    }
    this.end();
  }

  snapshot(): TerminalSnapshot {
    if (this.emulator === null) {
      return { columnCount: 0, rows: [], cursor: { x: 0, y: 0 }, firstLine: 0, isAlternateBuffer: false, viewportRowCount: 0 };
    }
    return this.emulator.snapshotRows();
  }

  // A rejection (say, the server refusing one more channel) is an answer too:
  // only silence means the connection is gone.
  private isProbeAnswered(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, constant.server.connectionProbeTimeoutMs);
      const settle = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      void this.port.exec('true').then(settle, settle);
    });
  }

  private attachTmuxSessionInShell(params: { sessionName: string }): boolean {
    const attachCommand = tmuxAttachUtil.toAttachSessionCommand({ sessionName: params.sessionName });
    this.tmuxAttached = this.typeShellLine(attachCommand);

    return this.tmuxAttached;
  }

  // Internal command lines (tmux attach, history setup) are typed into the
  // interactive shell, so they must only go out while a shell prompt owns the
  // input. A full-screen program - opencode, vim, a live tmux client - first
  // switches the terminal into a TUI mode (application cursor keys, mouse
  // tracking, or the alternate screen); typing then would feed that program
  // the line as keystrokes and the trailing \r would submit it, so nothing is
  // sent until every such mode is off.
  private get isForegroundProgramActive(): boolean {
    if (this.emulator === null) {
      return false;
    }

    return (
      this.cursorTracker.isApplicationCursorKeys ||
      this.emulator.isMouseTrackingEnabled ||
      this.emulator.isAlternateBuffer
    );
  }

  private typeShellLine(line: string): boolean {
    if (this.isForegroundProgramActive) {
      return false;
    }
    this.write(`${shellHistoryUtil.toHistorySafeLine({ line })}\r`);

    return true;
  }

  private toTmuxListResult(params: { outcome: TmuxListOutcome }): TmuxSessionListResult {
    if (params.outcome.kind === 'listed') {
      return {
        kind: 'sessions',
        currentSessionName: this.toOwnCurrentSessionName(params.outcome.currentSessionName),
        sessionNames: params.outcome.sessionNames,
      };
    }
    if (params.outcome.kind === 'no-server') {
      return {
        kind: 'error',
        message: `Could not list tmux sessions: tmux in a fresh login shell sees no server (${params.outcome.envDetails})`,
      };
    }

    return {
      kind: 'error',
      message: 'Could not list tmux sessions: the login shell closed before the listing ran',
    };
  }

  // The listed current session is the newest client's; while this shell is
  // detached that client is someone else's, so this shell has no current one.
  private toOwnCurrentSessionName(newestClientSessionName: string | null): string | null {
    if (!this.tmuxAttached) {
      return null;
    }

    return newestClientSessionName;
  }

  // The last non-empty line of the exec's output. A shell rc that prints in a
  // non-interactive exec (fish's config.fish, BASH_ENV) puts its lines first,
  // and `hostname` is the last command that ran. The desktop reads the same
  // line, so both sides learn the same name.
  private toHostnameOf(params: { stdout: string }): string | null {
    const { stdout } = params;
    const lines = stdout
      .split('\n')
      .map((line) => {
        return line.trim();
      })
      .filter((line) => {
        return line !== '';
      });
    const hostname = lines[lines.length - 1];
    if (hostname === undefined) {
      return null;
    }

    return hostname;
  }

  // Whether a read started on `epoch` may still be trusted: the same
  // connection, and still connected.
  private isConnectionCurrent(epoch: number): boolean {
    return epoch === this.connectionEpoch && this.state.status === 'connected';
  }

  // A failed or empty ps run still counts as a sample: nothing runs until the
  // next one, which keeps a server without procps from paying for ps on
  // every poll.
  private isProcessTreeSampleDue(): boolean {
    if (this.parentPidSample === null) {
      return true;
    }

    return this.now() - this.parentPidSample.sampledAtMs >= constant.tmux.sessionStatus.processTreeSampleMs;
  }

  private resetTmuxStatus(): void {
    this.tmuxStatusMemory = new Map();
    this.parentPidSample = null;
    this.isTmuxStatusPollInFlight = false;
  }

  private updateState(state: TerminalSessionState): void {
    this.state = state;
    this.listeners.forEach((listener) => {
      listener(this.state);
    });
  }

  private teardownConnection(): void {
    this.portSubscriptions.forEach((subscription) => {
      subscription.remove();
    });
    this.portSubscriptions = [];
    if (this.connectionAttemptActive) {
      this.connectionAttemptActive = false;
      this.port.disconnect();
    }
  }

  private handleData(chunk: string): void {
    this.receivedChunkCount += 1;
    this.cursorTracker.update(chunk);
    const emulator = this.emulator;
    if (emulator === null) {
      return;
    }
    emulator.write(chunk, () => {
      this.notifyOutput(emulator);
    });
  }

  private notifyOutput(source: TerminalEmulator): void {
    // start() replaced the emulator while this chunk was still being parsed.
    if (source !== this.emulator) {
      return;
    }
    this.outputListeners.forEach((listener) => {
      listener();
    });
  }

  private handleClosed(): void {
    this.connectionAttemptActive = false;
    this.updateState({ status: 'closed' });
  }

  private handlePortError(event: SshBridgeEventError): void {
    this.connectionAttemptActive = false;
    this.updateState({ status: 'error', error: { code: event.code, message: event.message } });
  }

  private handleConnectFailure(error: unknown): void {
    this.connectionAttemptActive = false;
    const bridgeError = error as Partial<SshBridgeError> | null | undefined;
    const code = bridgeError?.code ?? 'unknown';
    const message = error instanceof Error ? error.message : String(error);
    const fingerprint = bridgeError?.fingerprint;
    const hostKeyLine = bridgeError?.hostKeyLine;
    const hasHostKeyPayload = fingerprint != null && hostKeyLine != null;
    if ((code === 'host-key-unknown' || code === 'host-key-changed') && hasHostKeyPayload) {
      this.updateState({
        status: code,
        pendingHostKey: { fingerprint, hostKeyLine },
      });
      return;
    }
    this.updateState({ status: 'error', error: { code, message } });
  }

  // The interactive shell must accept the enable line before the first
  // internal typed line (the auto-attach) so that history skips every line
  // after it; the detection probe runs on the exec channel, so it adds no
  // history itself.
  private async initializeTmuxAfterConnect(): Promise<void> {
    const shell = await this.port.detectLoginShell();
    const enableLine = shellHistoryUtil.toEnableLine({ shell });
    if (enableLine !== null) {
      await this.typeInternalLine(enableLine);
    }
    await this.checkTmux();
  }

  private async typeInternalLine(line: string): Promise<void> {
    if (this.isForegroundProgramActive) {
      return;
    }
    try {
      await this.port.write(`${line}\r`);
    } catch {
      return;
    }
  }

  private async checkTmux(): Promise<void> {
    const seq = ++this.tmuxCheckSeq;
    try {
      const result = await this.port.exec(tmuxCheckUtil.probeScript);
      if (seq !== this.tmuxCheckSeq || this.state.status !== 'connected') {
        return;
      }
      const probe = tmuxCheckUtil.parse({ stdout: result.stdout });
      if (probe.tmuxStatus === 'present' && !this.shouldAttachTmux) {
        return;
      }
      if (probe.tmuxStatus === 'present') {
        const attachCommand = tmuxAttachUtil.toCommand({
          preferredSessionName: this.profile?.lastTmuxSessionName,
          startPath: this.profile?.remotePath,
        });
        this.tmuxAttached = this.typeShellLine(attachCommand);
        return;
      }
      if (probe.tmuxStatus !== 'missing') {
        return;
      }
      this.updateState({
        ...this.state,
        tmuxPrompt: {
          installCommand: tmuxCheckUtil.toInstallCommand({
            isRoot: probe.uid === '0',
            packageManager: probe.packageManager,
          }),
        },
      });
    } catch {
      return;
    }
  }
}
