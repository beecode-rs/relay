import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { type ComponentProps } from 'react';
import { Alert, AppState, Dimensions, Keyboard, Platform, StyleSheet } from 'react-native';
import type { AppStateStatus, EmitterSubscription, KeyboardEvent, ViewStyle } from 'react-native';

import { constant } from '@/constants/constant';
import { TerminalPreferenceProvider } from '@/components/terminal-preference-context';
import { focusLinkUtil } from '@/features/terminal/focus-link-util';
import type { FocusLink, FocusLinkParams } from '@/features/terminal/focus-link-util';
import { TerminalScreen, screenBottomInsetOf } from '@/features/terminal/terminal-screen';
import type {
  ConnectOptionsLoader,
  ServerProfileRemover,
  TerminalScreenRegistry,
  TerminalScreenRegistryEntry,
  TerminalScreenSession,
} from '@/features/terminal/terminal-screen';

import type { TerminalPreferenceStorage } from '@/services/terminal/terminal-preference';
import { serverConnectOptions } from '@/services/connection/connect-options';
import type { ServerLastSessionStore } from '@/services/connection/server-last-session-store';
import type { ServerHostnameStore } from '@/services/connection/server-hostname-store';
import type { ActiveServerStore } from '@/services/connection/active-server-store';
import type { TerminalMousePosition } from '@/services/terminal/key-sequences';
import type { TerminalSnapshot } from '@/services/terminal/terminal-serializer';
import type { TmuxPaneDocument } from '@/services/terminal/tmux-pane-document';
import type { TmuxSessionStatus } from '@/services/terminal/tmux-session-status';
import type { TerminalSessionState, TmuxSessionLocateResult } from '@/services/terminal/terminal-session';
import type { SshConnectOptions } from '@/services/terminal/ssh-terminal-types';

jest.mock('expo-clipboard', () => {
  return { setStringAsync: jest.fn(async () => { return true; }) };
});

jest.mock('expo-router', () => {
  // Faithful enough for tests: fire the focus callback once per callback
  // identity (the real hook fires on focus and on callback change, not per
  // render).
  let lastFocusCallback: (() => void) | null = null;
  return {
    router: { back: jest.fn(), dismissTo: jest.fn(), navigate: jest.fn(), push: jest.fn(), replace: jest.fn() },
    useFocusEffect: (callback: () => void) => {
      if (callback !== lastFocusCallback) {
        lastFocusCallback = callback;
        callback();
      }
    },
  };
});

jest.mock('@/services/connection/connect-options', () => {
  return { serverConnectOptions: { build: jest.fn() } };
});

const mockSafeArea = { bottom: 0, left: 0, right: 0, top: 0 };

jest.mock('react-native-safe-area-context', () => {
  return {
    useSafeAreaInsets: () => {
      return { ...mockSafeArea };
    },
  };
});

jest.mock('react-native-paper', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factory cannot reference out-of-scope imports
  return require('../../../jest/paper-fab-stub').createPaperModuleWithFabStub();
});

jest.mock('@expo-google-fonts/jetbrains-mono', () => {
  return {
    JetBrainsMono_400Regular: 0,
    JetBrainsMono_700Bold: 0,
    useFonts: () => {
      return [true];
    },
  };
});

const SNAPSHOT: TerminalSnapshot = {
  columnCount: 80,
  rows: [
    {
      segments: [
        { bold: false, inverse: false, italic: false, text: 'hello ', underline: false },
        { bold: false, fgColor: '#cd0000', inverse: false, italic: false, text: 'red', underline: false },
      ],
    },
  ],
  cursor: { x: 0, y: 0 },
  firstLine: 0,
  isAlternateBuffer: false,
  viewportRowCount: 1,
};

const PROFILE_ID = 'profile-1';

const toProfileOf = (options: SshConnectOptions | null): { host: string; id: string; label: string; remotePath?: string } => {
  const host = options?.host ?? 'example.com';

  return { host, id: PROFILE_ID, label: options?.label ?? host, remotePath: options?.remotePath };
};

const CONNECT_OPTIONS: SshConnectOptions = {
  acceptedHostKeys: ['example.com ssh-ed25519 KEY'],
  auth: { kind: 'password', password: 'secret' },
  cols: 80,
  host: 'example.com',
  port: 22,
  rows: 24,
  username: 'user',
};

type FakeSession = TerminalScreenSession & {
  acceptedHostKeyCount: number;
  captureTmuxPaneCalls: number;
  clickedCells: TerminalMousePosition[];
  clonedTmuxSessions: { nextSessionName: string; sessionName: string; startPath?: string }[];
  createdTmuxSessions: { sessionName: string; startPath?: string }[];
  detachedTmuxCount: number;
  dismissedTmuxPromptCount: number;
  emitOutput(): void;
  emitState(state: TerminalSessionState): void;
  endedCount: number;
  focusedTmuxSessions: string[];
  isMouseTrackingEnabled: boolean;
  killedTmuxSessions: string[];
  listRemoteDirectoriesCalls: { path: string }[];
  listTmuxSessionsCalls: number;
  locateTmuxSessionCalls: { cwd?: string; pid?: number }[];
  paneDocument: TmuxPaneDocument | null;
  pollTmuxSessionStatusesCalls: { isDisplayed: boolean }[];
  readTmuxSessionsCalls: number;
  rejectedHostKeyCount: number;
  tmuxStatuses: TmuxSessionStatus[] | null;
  remoteDirectories: string[];
  renamedTmuxSessions: { nextSessionName: string; sessionName: string }[];
  resized: { cols: number; rows: number }[];
  scrolledRows: number[];
  started: SshConnectOptions[];
  tmuxCurrentSessionName: string | null;
  tmuxListError: string | null;
  tmuxLocateResult: TmuxSessionLocateResult;
  tmuxSessions: string[];
  verifyConnectionCalls: number;
  writes: string[];
};

const isActiveStatus = (status: TerminalSessionState['status']): boolean => {
  return ['connecting', 'connected', 'host-key-unknown', 'host-key-changed'].includes(status);
};

const sameIdentity = (a: SshConnectOptions, b: SshConnectOptions): boolean => {
  return a.host === b.host && a.port === b.port && a.username === b.username;
};

const createFakeSession = (
  initialStatus?: TerminalSessionState['status'],
  liveProfile?: SshConnectOptions,
  isRemoteScrollEnabled = false,
  isTmuxAttached = false,
): FakeSession => {
  const listeners = new Set<(state: TerminalSessionState) => void>();
  const outputListeners = new Set<() => void>();
  const tracked = { live: liveProfile ?? null, state: { status: initialStatus ?? 'idle' } as TerminalSessionState };
  return {
    acceptHostKey() {
      this.acceptedHostKeyCount += 1;
    },
    acceptedHostKeyCount: 0,
    captureTmuxPaneCalls: 0,
    async captureTmuxPane() {
      this.captureTmuxPaneCalls += 1;

      return this.paneDocument;
    },
    paneDocument: null as TmuxPaneDocument | null,
    clickedCells: [],
    // The real TerminalSession.clickCell() answers whether the host tracks the mouse.
    clickCell(position) {
      this.clickedCells.push(position);

      return this.isMouseTrackingEnabled;
    },
    emitOutput() {
      outputListeners.forEach((listener) => {
        listener();
      });
    },
    subscribeOutput: (listener: () => void) => {
      outputListeners.add(listener);

      return () => {
        outputListeners.delete(listener);
      };
    },
    readTmuxSessionsCalls: 0,
    async readTmuxSessions() {
      this.readTmuxSessionsCalls += 1;

      return {
        kind: 'sessions' as const,
        currentSessionName: this.tmuxCurrentSessionName,
        sessionNames: this.tmuxSessions,
      };
    },
    verifyConnectionCalls: 0,
    async verifyConnection() {
      this.verifyConnectionCalls += 1;
    },
    emitState(state) {
      tracked.state = state;
      listeners.forEach((listener) => {
        listener(state);
      });
    },
    endedCount: 0,
    end() {
      this.endedCount += 1;
      // The real TerminalSession.end() reports 'closed' to its listeners.
      this.emitState({ status: 'closed' });
    },
    get currentState() {
      return tracked.state;
    },
    detachedTmuxCount: 0,
    async detachTmuxSession() {
      this.detachedTmuxCount += 1;

      return true;
    },
    dismissTmuxPrompt() {
      this.dismissedTmuxPromptCount += 1;
    },
    dismissedTmuxPromptCount: 0,
    isApplicationCursorKeys: false,
    isMouseTrackingEnabled: false,
    isRemoteScrollEnabled,
    isTmuxAttached,
    isActiveFor: (options) => {
      return tracked.live !== null && isActiveStatus(tracked.state.status) && sameIdentity(tracked.live, options);
    },
    createdTmuxSessions: [],
    async createTmuxSession(params: { sessionName: string; startPath?: string }) {
      this.createdTmuxSessions.push(params);

      return true;
    },
    clonedTmuxSessions: [],
    async readTmuxSessionPath() {
      return '/srv/app';
    },
    async cloneTmuxSession(params: { nextSessionName: string; sessionName: string; startPath?: string }) {
      this.clonedTmuxSessions.push(params);
      this.tmuxSessions = [...this.tmuxSessions, params.nextSessionName];

      return true;
    },
    focusedTmuxSessions: [],
    async focusTmuxSession(params: { sessionName: string }) {
      this.focusedTmuxSessions.push(params.sessionName);

      return true;
    },
    killedTmuxSessions: [],
    async killTmuxSession(params: { sessionName: string }) {
      this.killedTmuxSessions.push(params.sessionName);
      this.tmuxSessions = this.tmuxSessions.filter((sessionName) => {
        return sessionName !== params.sessionName;
      });

      return true;
    },
    async renameTmuxSession(params: { nextSessionName: string; sessionName: string }) {
      this.renamedTmuxSessions.push(params);
      this.tmuxSessions = this.tmuxSessions.map((sessionName) => {
        if (sessionName !== params.sessionName) {
          return sessionName;
        }

        return params.nextSessionName;
      });

      return true;
    },
    listRemoteDirectoriesCalls: [],
    remoteDirectories: [],
    renamedTmuxSessions: [],
    async listRemoteDirectories(params: { path: string }) {
      this.listRemoteDirectoriesCalls.push({ path: params.path });

      return this.remoteDirectories;
    },
    listTmuxSessionsCalls: 0,
    tmuxCurrentSessionName: null as string | null,
    tmuxListError: null as string | null,
    tmuxSessions: [],
    async listTmuxSessions() {
      this.listTmuxSessionsCalls += 1;
      if (this.tmuxListError !== null) {
        return { kind: 'error' as const, message: this.tmuxListError };
      }

      return {
        kind: 'sessions' as const,
        currentSessionName: this.tmuxCurrentSessionName,
        sessionNames: this.tmuxSessions,
      };
    },
    // The real TerminalSession.locateTmuxSession() answers from the remote
    // process table; a test says what it found.
    locateTmuxSessionCalls: [],
    tmuxLocateResult: { kind: 'not-found' } as TmuxSessionLocateResult,
    async locateTmuxSession(params: { cwd?: string; pid?: number }) {
      this.locateTmuxSessionCalls.push(params);

      return this.tmuxLocateResult;
    },
    pollTmuxSessionStatusesCalls: [],
    tmuxStatuses: null,
    async pollTmuxSessionStatuses(params: { isDisplayed: boolean }) {
      this.pollTmuxSessionStatusesCalls.push(params);

      return this.tmuxStatuses;
    },
    rejectHostKey() {
      this.rejectedHostKeyCount += 1;
    },
    rejectedHostKeyCount: 0,
    resized: [],
    resize(params) {
      this.resized.push(params);
    },
    scrolledRows: [],
    scrollRows(params) {
      this.scrolledRows.push(params.rows);
    },
    snapshot: () => {
      return SNAPSHOT;
    },
    started: [],
    async start(options: SshConnectOptions) {
      this.started.push(options);
      tracked.live = options;
      // The real TerminalSession moves to 'connecting' synchronously on start.
      if (tracked.state.status === 'idle') {
        tracked.state = { status: 'connecting' };
      }
    },
    get status() {
      return tracked.state.status;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    writes: [],
    write(sequence: string) {
      this.writes.push(sequence);
    },
  };
};

const createLoaderWith = (options: SshConnectOptions | null) => {
  return jest.fn().mockResolvedValue(options);
};

const createFakeRegistry = (session: FakeSession): TerminalScreenRegistry => {
  const listeners = new Set<() => void>();
  const entries = new Map<string, TerminalScreenRegistryEntry>();
  const notify = () => {
    listeners.forEach((listener) => {
      listener();
    });
  };
  return {
    list: () => {
      return [...entries.values()];
    },
    find: (profileId) => {
      return entries.get(profileId) ?? null;
    },
    async ensureStarted({ profileId, connectOptions }) {
      let entry = entries.get(profileId);
      if (entry === undefined) {
        entry = { profileId, connectOptions, session };
        entries.set(profileId, entry);
        // Mirrors the real registry: a closed session drops out of the list.
        session.subscribe((state) => {
          if (state.status === 'closed') {
            entries.delete(profileId);
            notify();
          }
        });
        notify();
      }
      if (!session.isActiveFor(connectOptions)) {
        await session.start(connectOptions);
      }

      return entry;
    },
    disconnect(profileId) {
      if (!entries.has(profileId)) {
        return;
      }
      entries.delete(profileId);
      session.end();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
};

const createActiveServerStore = (initialId: string | null = PROFILE_ID) => {
  const state = { id: initialId };
  const store: ActiveServerStore = {
    async clear() {
      state.id = null;
    },
    async find() {
      return state.id;
    },
    async save({ id }) {
      state.id = id;
    },
  };

  return { state, store };
};

const createLastSessionStore = () => {
  const sessionNamesById = new Map<string, string>();
  const store: ServerLastSessionStore = {
    async clear({ id }) {
      sessionNamesById.delete(id);
    },
    async find({ id }) {
      return sessionNamesById.get(id) ?? null;
    },
    async save({ id, sessionName }) {
      sessionNamesById.set(id, sessionName);
    },
  };

  return { sessionNamesById, store };
};

type RenderedScreen = Awaited<ReturnType<typeof render>> & { sessionNamesById: Map<string, string> };

type ScreenProps = ComponentProps<typeof TerminalScreen>;

const renderScreen = async (
  session: FakeSession,
  options: SshConnectOptions | null = CONNECT_OPTIONS,
  extraProps: Partial<ScreenProps> = {}
): Promise<RenderedScreen> => {
  const { sessionNamesById, store } = createLastSessionStore();
  const renderResult = await render(
    <TerminalScreen
      activeServerStore={createActiveServerStore().store}
      lastSessionStore={store}
      listProfiles={async () => {
        return options === null ? [] : [toProfileOf(options)];
      }}
      loadConnectOptions={createLoaderWith(options)}
      registry={createFakeRegistry(session)}
      {...extraProps}
    />
  );

  return { ...renderResult, sessionNamesById };
};

const keyboardShowEvent = (height: number): KeyboardEvent => {
  return {
    endCoordinates: { height, screenX: 0, screenY: 0, width: 359 },
  } as unknown as KeyboardEvent;
};

const createTerminalStorage = (initialValue: string | null = null) => {
  const state = { value: initialValue };
  const writes: string[] = [];
  const storage: TerminalPreferenceStorage & { getWrites(): string[] } = {
    async readPreference() {
      return state.value;
    },
    async writePreference(params) {
      state.value = params.value;
      writes.push(params.value);
    },
    getWrites() {
      return writes;
    },
  };

  return storage;
};

const openNewSessionPrompt = async (): Promise<void> => {
  await fireEvent.press(screen.getByLabelText('Instance actions for example.com'));
  await fireEvent.press(screen.getByLabelText('New session on example.com'));
};

const captureKeyboardListeners = (): Record<string, (event: KeyboardEvent) => void> => {
  const keyboardListeners: Record<string, (event: KeyboardEvent) => void> = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation((eventName, handler) => {
    keyboardListeners[eventName] = handler as (event: KeyboardEvent) => void;
    return {
      remove: () => {
        delete keyboardListeners[eventName];
      },
    } as unknown as EmitterSubscription;
  });
  return keyboardListeners;
};

const captureAppStateListeners = (): ((state: AppStateStatus) => void)[] => {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    listeners.push(handler);
    return {
      remove: () => {
        const index = listeners.indexOf(handler);
        if (index >= 0) {
          listeners.splice(index, 1);
        }
      },
    };
  });
  return listeners;
};

const PORTRAIT_DIMENSIONS = { screen: Dimensions.get('screen'), window: Dimensions.get('window') };

const rotatedToLandscape = (metrics: { height: number; width: number }) => {
  return { ...metrics, height: metrics.width, width: metrics.height };
};

const LANDSCAPE_DIMENSIONS = {
  screen: rotatedToLandscape(PORTRAIT_DIMENSIONS.screen),
  window: rotatedToLandscape(PORTRAIT_DIMENSIONS.window),
};

const flexDirectionOf = (testID: string): unknown => {
  const style = screen.getByTestId(testID).props.style;
  const styles = Array.isArray(style) ? style : [style];
  const directions = styles
    .flatMap((entry) => {
      return typeof entry === 'object' && entry !== null ? entry.flexDirection : undefined;
    })
    .filter((direction) => {
      return direction !== undefined;
    });
  return directions[directions.length - 1];
};

beforeEach(() => {
  jest.mocked(router.dismissTo).mockClear();
  jest.mocked(router.navigate).mockClear();
  jest.mocked(router.replace).mockClear();
  Dimensions.set(PORTRAIT_DIMENSIONS);
});

afterEach(() => {
  Dimensions.set(PORTRAIT_DIMENSIONS);
});

describe('TerminalScreen mount', () => {
  it('auto-starts the profile connection options when idle', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await waitFor(() => {
      expect(session.started).toHaveLength(1);
    });
    expect(session.started[0]).toEqual(CONNECT_OPTIONS);
  });

  it('shows the add-instance empty state when no instance can be resolved', async () => {
    const session = createFakeSession();
    await renderScreen(session, null);
    await waitFor(() => {
      expect(screen.getByTestId('terminal-setup')).toBeTruthy();
    });
    expect(screen.queryByTestId('terminal-screen')).toBeNull();
    expect(session.started).toHaveLength(0);
    await fireEvent.press(screen.getByLabelText('Add instance'));
    expect(router.push).toHaveBeenCalledWith('/connect');
  });

  it('starts the profile remembered as the active server on launch', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await waitFor(() => {
      expect(session.started).toHaveLength(1);
    });
    expect(session.started[0]).toEqual(CONNECT_OPTIONS);
  });

  it('falls back to the first loadable server when none is remembered', async () => {
    const session = createFakeSession();
    await renderScreen(session, CONNECT_OPTIONS, {
      activeServerStore: createActiveServerStore(null).store,
    });
    await waitFor(() => {
      expect(session.started).toHaveLength(1);
    });
    expect(session.started[0]).toEqual(CONNECT_OPTIONS);
  });

  it('resumes the remembered server on relaunch without reconnecting', async () => {
    const session = createFakeSession();
    const registry = createFakeRegistry(session);
    const activeStore = createActiveServerStore(null);
    const first = await renderScreen(session, CONNECT_OPTIONS, {
      activeServerStore: activeStore.store,
      registry,
    });
    await waitFor(() => {
      expect(session.started).toHaveLength(1);
    });
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await act(async () => {
      first.unmount();
    });
    expect(activeStore.state.id).toBe(PROFILE_ID);

    // App relaunch: a fresh screen resolves the remembered active server.
    await renderScreen(session, CONNECT_OPTIONS, {
      activeServerStore: activeStore.store,
      registry,
    });
    await waitFor(() => {
      expect(screen.getByText('example.com')).toBeTruthy();
    });
    expect(session.started).toHaveLength(1);
  });

  it('saves the active server to the store once resolved', async () => {
    const session = createFakeSession();
    const savedIds: string[] = [];
    const backingStore = createActiveServerStore(null);
    const trackingStore: ActiveServerStore = {
      clear: backingStore.store.clear,
      find: backingStore.store.find,
      async save({ id }) {
        savedIds.push(id);
        await backingStore.store.save({ id });
      },
    };
    await renderScreen(session, CONNECT_OPTIONS, { activeServerStore: trackingStore });
    await waitFor(() => {
      expect(savedIds).toContain(PROFILE_ID);
    });
  });

  it('does not auto-start when the session is already active', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await waitFor(() => {
      expect(screen.getByText('example.com')).toBeTruthy();
    });
    expect(session.started).toHaveLength(0);
  });

  it('shows the profile label in the top bar', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session, { ...CONNECT_OPTIONS, label: 'My build box' });
    await waitFor(() => {
      expect(screen.getByText('My build box')).toBeTruthy();
    });
    expect(screen.queryByText(/My build box \(example.com\)/)).toBeNull();
  });

  it('prefixes the top bar title with the current tmux session name', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxCurrentSessionName = 'work';
    await renderScreen(session, { ...CONNECT_OPTIONS, label: 'My build box' });
    await waitFor(() => {
      expect(screen.getByText('work - My build box')).toBeTruthy();
    });
  });

  it('drops the tmux session prefix from the top bar after detaching', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxCurrentSessionName = 'work';
    session.tmuxSessions = ['work'];
    await renderScreen(session, { ...CONNECT_OPTIONS, label: 'My build box' });
    await waitFor(() => {
      expect(screen.getByText('work - My build box')).toBeTruthy();
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await fireEvent.press(screen.getByLabelText('Select instance My build box'));
    await waitFor(() => {
      expect(screen.getByText('My build box')).toBeTruthy();
    });
  });

  it('shows only the host in the top bar when the label matches the host', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session, { ...CONNECT_OPTIONS, label: 'example.com' });
    await waitFor(() => {
      expect(screen.getByText('example.com')).toBeTruthy();
    });
    expect(screen.queryByText(/example.com \(example.com\)/)).toBeNull();
  });

  it('resumes the live session content when remounted after navigating away', async () => {
    const session = createFakeSession();
    const registry = createFakeRegistry(session);
    const first = await renderScreen(session, CONNECT_OPTIONS, { registry });
    await waitFor(() => {
      expect(first.getByText('example.com')).toBeTruthy();
    });
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await act(async () => {
      first.unmount();
    });
    const second = await renderScreen(session, CONNECT_OPTIONS, { registry });
    await waitFor(() => {
      expect(second.getByText('red')).toBeTruthy();
    });
    expect(second.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(session.started).toHaveLength(1);
  });

  it('starts a fresh connection when the live session belongs to another profile', async () => {
    const otherProfile: SshConnectOptions = { ...CONNECT_OPTIONS, host: 'other.example.com' };
    const session = createFakeSession('connected', otherProfile);
    await renderScreen(session);
    await waitFor(() => {
      expect(session.started).toHaveLength(1);
    });
    expect(session.started[0]).toEqual(CONNECT_OPTIONS);
  });
});

describe('TerminalScreen session states', () => {
  it('shows Connecting while the session connects', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connecting' });
    });
    expect(screen.getByText('Connecting…')).toBeTruthy();
  });

  it('renders terminal rows once connected', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    expect(screen.getByText('red')).toBeTruthy();
    expect(screen.getByRole('button', { name: '↑' })).toBeTruthy();
  });

  it('shows the error headline with Reconnect and Edit on failure', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'error', error: { code: 'network', message: 'unreachable' } });
    });
    expect(screen.getByText('Connection failed: unreachable')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => {
      expect(session.started).toHaveLength(2);
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Edit' }));
    expect(router.push).toHaveBeenCalledWith({ params: { id: PROFILE_ID }, pathname: '/connect' });
  });

  it('shows the fingerprint on a pending host key without Reconnect', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({
        status: 'host-key-changed',
        pendingHostKey: { fingerprint: 'SHA256:abc', hostKeyLine: 'example.com ssh-ed25519 NEW' },
      });
    });
    expect(screen.getByText('Host key has changed')).toBeTruthy();
    expect(screen.getByText('SHA256:abc')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  });

  it('accepts a pending host key, persists it, and retries the session', async () => {
    const session = createFakeSession();
    const persistAcceptedHostKey = jest.fn().mockResolvedValue(undefined);
    await render(
      <TerminalScreen
        activeServerStore={createActiveServerStore().store}
        listProfiles={async () => {
          return [toProfileOf(CONNECT_OPTIONS)];
        }}
        loadConnectOptions={createLoaderWith(CONNECT_OPTIONS)}
        persistAcceptedHostKey={persistAcceptedHostKey}
        registry={createFakeRegistry(session)}
      />
    );
    await act(async () => {
      session.emitState({
        status: 'host-key-unknown',
        pendingHostKey: { fingerprint: 'SHA256:abc', hostKeyLine: 'example.com ssh-ed25519 NEW' },
      });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Accept' }));

    expect(persistAcceptedHostKey).toHaveBeenCalledWith('example.com ssh-ed25519 NEW');
    expect(session.acceptedHostKeyCount).toBe(1);
  });

  it('rejects a pending host key', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({
        status: 'host-key-unknown',
        pendingHostKey: { fingerprint: 'SHA256:abc', hostKeyLine: 'example.com ssh-ed25519 NEW' },
      });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Reject' }));

    expect(session.rejectedHostKeyCount).toBe(1);
  });

  it('ends the session from the disconnect button after confirming', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Disconnect' }));
    expect(session.endedCount).toBe(0);
    const disconnectButton = alertSpy.mock.calls[0]?.[2]?.[1];
    await act(async () => {
      disconnectButton?.onPress?.();
    });
    expect(session.endedCount).toBe(1);
    expect(screen.getByText('Disconnected')).toBeTruthy();
    expect(router.dismissTo).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });
});

describe('TerminalScreen input wiring', () => {
  it('writes extra-key sequences through the session', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent.press(screen.getByRole('button', { name: '↑' }));
    expect(session.writes).toEqual(['\x1b[A']);
  });

  it('dismisses the keyboard from the toggle button while the keyboard is visible', async () => {
    const keyboardListeners = captureKeyboardListeners();
    const dismissSpy = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
      keyboardListeners.keyboardDidShow?.(keyboardShowEvent(315));
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Toggle keyboard' }));
    expect(dismissSpy).toHaveBeenCalledTimes(1);
    dismissSpy.mockRestore();
  });

  it('requests the hidden input focus from the toggle button while the keyboard is hidden', async () => {
    const dismissSpy = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Toggle keyboard' }));
    expect(dismissSpy).not.toHaveBeenCalled();
    dismissSpy.mockRestore();
  });

  it('applies a one-shot ctrl modifier to the next extra key and disarms', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'CTRL' }));
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x0f', '/']);
  });

  it('keeps a locked ctrl modifier armed across uses', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent(screen.getByRole('button', { name: 'CTRL' }), 'longPress');
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x0f', '\x0f']);
  });

  it('marks a locked modifier with a dot that clears when it is tapped off', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent(screen.getByRole('button', { name: 'CTRL' }), 'longPress');
    expect(screen.getByTestId('extra-key-sticky-ctrl')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(screen.getByTestId('extra-key-sticky-ctrl')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'CTRL' }));
    expect(screen.queryByTestId('extra-key-sticky-ctrl')).toBeNull();
    expect(session.writes).toEqual(['\x0f']);
  });

  it('keeps a locked shift modifier armed across keys until it is tapped again', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent(screen.getByRole('button', { name: 'SHIFT' }), 'longPress');
    expect(screen.getByTestId('extra-key-sticky-shift')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    await fireEvent.press(screen.getByRole('button', { name: 'TAB' }));
    await fireEvent.press(screen.getByRole('button', { name: 'SHIFT' }));
    expect(screen.queryByTestId('extra-key-sticky-shift')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['?', '\x1b[Z', '/']);
  });

  it('shifts typed characters from the soft keyboard while shift is armed', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'SHIFT' }));
    await fireEvent.changeText(
      screen.getByDisplayValue(constant.keyboard.sentinel),
      `${constant.keyboard.sentinel}cd`
    );
    expect(session.writes).toEqual(['Cd']);
  });

  it('composes two one-shot modifiers into the next extra key and consumes both', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'CTRL' }));
    await fireEvent.press(screen.getByRole('button', { name: 'ALT' }));
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x1b\x0f']);
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x1b\x0f', '/']);
  });

  it('keeps a sticky ctrl armed while a one-shot shift next to it is consumed', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent(screen.getByRole('button', { name: 'CTRL' }), 'longPress');
    await fireEvent.press(screen.getByRole('button', { name: 'SHIFT' }));
    expect(screen.getByTestId('extra-key-sticky-ctrl')).toBeTruthy();
    expect(screen.queryByTestId('extra-key-sticky-shift')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x1f']);
    expect(screen.getByTestId('extra-key-sticky-ctrl')).toBeTruthy();
    expect(screen.queryByTestId('extra-key-sticky-shift')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x1f', '\x0f']);
  });

  it('disarms only the modifier that is tapped while the others stay armed', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'CTRL' }));
    await fireEvent.press(screen.getByRole('button', { name: 'ALT' }));
    await fireEvent.press(screen.getByRole('button', { name: 'CTRL' }));
    expect(screen.getByRole('button', { name: 'CTRL' }).props.style).not.toContainEqual(
      expect.objectContaining({ backgroundColor: '#5c5c8a' })
    );
    expect(screen.getByRole('button', { name: 'ALT' }).props.style).toContainEqual(
      expect.objectContaining({ backgroundColor: '#5c5c8a' })
    );
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x1b/']);
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x1b/', '/']);
  });

  it('keeps both modifiers when two are tapped before the screen re-renders', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    // No await between the two presses: both land on the same render.
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'CTRL' }));
      fireEvent.press(screen.getByRole('button', { name: 'ALT' }));
    });
    await fireEvent.press(screen.getByRole('button', { name: '/' }));
    expect(session.writes).toEqual(['\x1b\x0f']);
  });

  it('repeats a held arrow key until it is released', async () => {
    jest.useFakeTimers();
    try {
      const session = createFakeSession();
      await renderScreen(session);
      await act(async () => {
        session.emitState({ status: 'connected' });
      });
      const upKey = screen.getByRole('button', { name: '↑' });
      await fireEvent(upKey, 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(constant.keyboard.repeat.initialDelayMs);
      });
      await fireEvent(upKey, 'pressOut');
      await fireEvent.press(upKey);
      await act(async () => {
        jest.advanceTimersByTime(constant.keyboard.repeat.intervalMs * 10);
      });
      expect(session.writes).toEqual(['\x1b[A', '\x1b[A']);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('TerminalScreen orientation', () => {
  it('keeps the extra keys below the terminal in portrait', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await waitFor(() => {
      expect(screen.getByTestId('terminal-content')).toBeTruthy();
    });
    expect(flexDirectionOf('terminal-content')).toBeUndefined();
    expect(flexDirectionOf('extra-keys-bar')).toBe('row');
  });

  it('moves the extra keys into a vertical column beside the terminal in landscape', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await waitFor(() => {
      expect(screen.getByTestId('terminal-content')).toBeTruthy();
    });
    await act(async () => {
      Dimensions.set(LANDSCAPE_DIMENSIONS);
    });
    expect(flexDirectionOf('terminal-content')).toBe('row');
    expect(flexDirectionOf('extra-keys-bar')).toBe('column');
    await act(async () => {
      Dimensions.set(PORTRAIT_DIMENSIONS);
    });
    expect(flexDirectionOf('terminal-content')).toBeUndefined();
    expect(flexDirectionOf('extra-keys-bar')).toBe('row');
  });
});

describe('TerminalScreen resize', () => {
  const areaLayout = (height: number) => {
    return { nativeEvent: { layout: { height, width: 359, x: 0, y: 0 } } };
  };
  const probeLayout = () => {
    return {
      nativeEvent: {
        lines: [
          {
            ascender: 14,
            capHeight: 10,
            descender: 4,
            height: 18,
            text: 'MMMMMMMMMMMMMMMMMMMM',
            width: 160,
            x: 0,
            xHeight: 7,
            y: 0,
          },
        ],
      },
    };
  };

  it('resizes the session from the measured terminal surface and font probe', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    session.emitState({ status: 'connected' });
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll')).toBeTruthy();
    });
    await fireEvent(screen.getByTestId('terminal-scroll'), 'layout', areaLayout(631));
    expect(session.resized).toHaveLength(0);
    await fireEvent(screen.getByTestId('terminal-probe'), 'textLayout', probeLayout());
    expect(session.resized).toEqual([{ cols: 44, rows: 35 }]);
  });

  it('re-resizes when the terminal surface relayouts', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    session.emitState({ status: 'connected' });
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll')).toBeTruthy();
    });
    await fireEvent(screen.getByTestId('terminal-scroll'), 'layout', areaLayout(631));
    await fireEvent(screen.getByTestId('terminal-probe'), 'textLayout', probeLayout());
    await fireEvent(screen.getByTestId('terminal-scroll'), 'layout', areaLayout(415));
    expect(session.resized).toEqual([
      { cols: 44, rows: 35 },
      { cols: 44, rows: 23 },
    ]);
  });

  it('renders the remote scroll surface when the session owns scrolling', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS, true);
    await renderScreen(session);
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll-remote')).toBeTruthy();
    });
    expect(screen.queryByTestId('terminal-scroll')).toBeNull();
  });
});

describe('TerminalScreen tap', () => {
  const areaLayout = (height: number) => {
    return { nativeEvent: { layout: { height, width: 359, x: 0, y: 0 } } };
  };
  // Eight pixels per cell: the 20 probe characters span 160 pixels.
  const probeLayout = () => {
    return {
      nativeEvent: {
        lines: [
          {
            ascender: 14,
            capHeight: 10,
            descender: 4,
            height: 18,
            text: 'MMMMMMMMMMMMMMMMMMMM',
            width: 160,
            x: 0,
            xHeight: 7,
            y: 0,
          },
        ],
      },
    };
  };
  const touchStartAt = (x: number, y: number) => {
    const point = { pageX: x, pageY: y };

    return {
      nativeEvent: {
        locationX: x,
        locationY: y,
        pageX: x,
        pageY: y,
        touches: [point],
      },
    };
  };
  // What the responder system hands a PanResponder on grant: the touch
  // history its gesture state is folded from.
  const responderGrantAt = (x: number, y: number) => {
    return {
      touchHistory: {
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: 100,
        numberActiveTouches: 1,
        touchBank: [
          {
            currentPageX: x,
            currentPageY: y,
            previousPageX: x,
            previousPageY: y,
            touchActive: true,
          },
        ],
      },
    };
  };

  const renderRemoteSurface = async (isMouseTrackingEnabled: boolean) => {
    const session = createFakeSession('connected', CONNECT_OPTIONS, true);
    session.isMouseTrackingEnabled = isMouseTrackingEnabled;
    await renderScreen(session);
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll-remote')).toBeTruthy();
    });
    // The remote surface is a touch responder, which fireEvent only fires on
    // once it claims a gesture, so its layout goes straight to the handler.
    await act(() => {
      screen.getByTestId('terminal-scroll-remote').props.onLayout(areaLayout(631));
    });
    await fireEvent(screen.getByTestId('terminal-probe'), 'textLayout', probeLayout());

    return session;
  };

  it('sends a tap on the remote surface as a click on the tapped cell', async () => {
    const session = await renderRemoteSurface(true);
    const overlay = screen.getByTestId('terminal-selection-overlay');

    await fireEvent(overlay, 'touchStart', touchStartAt(165, 40));
    await fireEvent(overlay, 'touchEnd', {});

    expect(session.clickedCells).toEqual([{ x: 20, xPx: 165, y: 2, yPx: 40 }]);
  });

  it('leaves a scroll drag alone', async () => {
    const session = await renderRemoteSurface(true);
    const surface = screen.getByTestId('terminal-scroll-remote');
    const overlay = screen.getByTestId('terminal-selection-overlay');

    await fireEvent(overlay, 'touchStart', touchStartAt(165, 40));
    surface.props.onResponderGrant(responderGrantAt(165, 40));
    await fireEvent(overlay, 'touchEnd', {});

    expect(session.clickedCells).toEqual([]);
  });
});

describe('TerminalScreen keyboard inset', () => {
  describe('screenBottomInsetOf', () => {
    it('adds the navigation-bar inset on android', () => {
      expect(screenBottomInsetOf(315, 27, 'android')).toBe(342);
    });

    it('returns the keyboard height alone on ios', () => {
      expect(screenBottomInsetOf(315, 34, 'ios')).toBe(315);
    });

    it('keeps the keyboard height when android reports no navigation bar', () => {
      expect(screenBottomInsetOf(336, 0, 'android')).toBe(336);
    });
  });

  const renderWithCapturedKeyboardListeners = async () => {
    const keyboardListeners = captureKeyboardListeners();
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    return keyboardListeners;
  };

  const screenPaddingBottom = (): number => {
    const style = StyleSheet.flatten(screen.getByTestId('terminal-screen').props.style);
    return style.paddingBottom;
  };

  const originalOs = Platform.OS;

  afterEach(() => {
    jest.restoreAllMocks();
    mockSafeArea.bottom = 0;
    Platform.OS = originalOs;
  });

  it('pads above the android keyboard by its height plus the navigation-bar inset', async () => {
    mockSafeArea.bottom = 27;
    Platform.OS = 'android';
    const keyboardListeners = await renderWithCapturedKeyboardListeners();
    await act(async () => {
      keyboardListeners.keyboardDidShow?.(keyboardShowEvent(315));
    });
    expect(screenPaddingBottom()).toBe(342);
  });

  it('clears the keyboard padding but keeps the navigation-bar inset when the keyboard hides', async () => {
    mockSafeArea.bottom = 27;
    Platform.OS = 'android';
    const keyboardListeners = await renderWithCapturedKeyboardListeners();
    await act(async () => {
      keyboardListeners.keyboardDidShow?.(keyboardShowEvent(315));
    });
    await act(async () => {
      keyboardListeners.keyboardDidHide?.({} as KeyboardEvent);
    });
    expect(screenPaddingBottom()).toBe(27);
  });

  it('pads by the keyboard height alone on ios', async () => {
    mockSafeArea.bottom = 34;
    Platform.OS = 'ios';
    const keyboardListeners = await renderWithCapturedKeyboardListeners();
    await act(async () => {
      keyboardListeners.keyboardDidShow?.(keyboardShowEvent(291));
    });
    expect(screenPaddingBottom()).toBe(291);
  });
});

describe('TerminalScreen tmux install prompt', () => {
  const promptStateWith = (installCommand: string | null): TerminalSessionState => {
    return { status: 'connected', tmuxPrompt: { installCommand } };
  };

  it('offers to run the install command in the terminal', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState(promptStateWith('sudo apt-get update && sudo apt-get install -y tmux'));
    });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const alertCall = alertSpy.mock.calls[0];
    expect(alertCall?.[0]).toBe('tmux is not installed');
    expect(alertCall?.[1]).toContain('sudo apt-get install -y tmux');
    const installButton = alertCall?.[2]?.[1];
    await act(async () => {
      installButton?.onPress?.();
    });
    expect(session.writes).toEqual([' sudo apt-get update && sudo apt-get install -y tmux\r']);
    expect(session.dismissedTmuxPromptCount).toBe(1);
    alertSpy.mockRestore();
  });

  it('only dismisses when the user chooses not now', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState(promptStateWith('sudo apk add tmux'));
    });
    const notNowButton = alertSpy.mock.calls[0]?.[2]?.[0];
    await act(async () => {
      notNowButton?.onPress?.();
    });
    expect(session.writes).toEqual([]);
    expect(session.dismissedTmuxPromptCount).toBe(1);
    alertSpy.mockRestore();
  });

  it('falls back to an info-only alert without an install command', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState(promptStateWith(null));
    });
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.text).toBe('OK');
    await act(async () => {
      buttons[0]?.onPress?.();
    });
    expect(session.writes).toEqual([]);
    expect(session.dismissedTmuxPromptCount).toBe(1);
    alertSpy.mockRestore();
  });

  it('does not re-alert for the same prompt object', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    const prompt = { installCommand: 'sudo apk add tmux' };
    await act(async () => {
      session.emitState({ status: 'connected', tmuxPrompt: prompt });
    });
    await act(async () => {
      session.emitState({ status: 'connected', tmuxPrompt: prompt });
    });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    alertSpy.mockRestore();
  });

  it('alerts again for a new prompt after the previous one cleared', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState(promptStateWith('sudo apk add tmux'));
    });
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await act(async () => {
      session.emitState(promptStateWith('sudo dnf install -y tmux'));
    });
    expect(alertSpy).toHaveBeenCalledTimes(2);
    alertSpy.mockRestore();
  });
});

describe('TerminalScreen session status dots', () => {
  const WORK_STATUS: TmuxSessionStatus = {
    hasBell: false,
    hasForegroundCommand: false,
    isAttachedByApp: true,
    isAttachedElsewhere: false,
    isBellActive: false,
    isFinished: false,
    isIdle: false,
    isOpen: true,
    isRunning: true,
    isWorking: true,
    lastOutputAtMs: 1_700_000_000_000,
    name: 'work',
    panePids: [4101],
    windows: 1,
  };

  it('polls the displayed server when the drawer opens and shows its status dots', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    session.tmuxStatuses = [WORK_STATUS];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));

    await waitFor(() => {
      expect(screen.getByLabelText('attached in this app, working')).toBeTruthy();
    });
    expect(session.pollTmuxSessionStatusesCalls).toContainEqual({ isDisplayed: true });
    expect(screen.getByLabelText('status unknown')).toBeTruthy();
  });

  it('keeps polling every connected server on the poll interval', async () => {
    jest.useFakeTimers();
    try {
      const session = createFakeSession('connected', CONNECT_OPTIONS);
      await renderScreen(session);
      const callsBefore = session.pollTmuxSessionStatusesCalls.length;

      await act(async () => {
        jest.advanceTimersByTime(constant.tmux.sessionStatus.pollIntervalClosedMs);
      });
      await act(async () => {
        jest.advanceTimersByTime(constant.tmux.sessionStatus.pollIntervalClosedMs);
      });

      expect(session.pollTmuxSessionStatusesCalls.length).toBeGreaterThanOrEqual(callsBefore + 2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('TerminalScreen sessions drawer', () => {
  it('lists the tmux sessions when the hamburger opens the drawer', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
      expect(screen.getByText('play')).toBeTruthy();
    });
    expect(session.listTmuxSessionsCalls).toBe(2);
  });

  it('marks the attached session as the current one in the drawer', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    session.tmuxCurrentSessionName = 'play';
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`tmux-session-row-${PROFILE_ID}-play`).props.accessibilityState).toEqual({ selected: true });
    });
    expect(screen.getByTestId(`tmux-session-row-${PROFILE_ID}-work`).props.accessibilityState).toEqual({ selected: false });
  });

  it('shows the listing error in the drawer when listing fails', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxListError = 'Could not list tmux sessions: tmux in a fresh login shell sees no server';
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText(/sees no server/)).toBeTruthy();
    });
    expect(screen.queryByText('No tmux sessions')).toBeNull();
  });

  it('switches to the selected session and closes the drawer', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getByText('work'));
    expect(session.focusedTmuxSessions).toEqual(['work']);
    expect(session.writes).toEqual([]);
    expect(screen.queryByText('work')).toBeNull();
  });

  it('detaches from the tmux session out of band and closes the drawer', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getByLabelText('Select instance example.com'));
    expect(session.detachedTmuxCount).toBe(1);
    expect(session.writes).toEqual([]);
    expect(screen.queryByText('work')).toBeNull();
  });

  it('kills the session after confirming and refreshes the drawer list', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    await fireEvent.press(screen.getByTestId('servers-drawer-session-menu-profile-1-work'));
    await fireEvent.press(screen.getByTestId('servers-drawer-kill-profile-1-work'));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    const confirmButton = buttons.find((button) => {
      return button.text === 'Kill';
    });
    await act(async () => {
      confirmButton?.onPress?.();
    });
    expect(session.killedTmuxSessions).toEqual(['work']);
    await waitFor(() => {
      expect(screen.queryByText('work')).toBeNull();
    });
    expect(screen.getByText('play')).toBeTruthy();
    alertSpy.mockRestore();
  });

  it('renames the session and refreshes the drawer list', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId('servers-drawer-session-menu-profile-1-work'));
    await fireEvent.press(screen.getByTestId('servers-drawer-rename-profile-1-work'));
    await fireEvent.changeText(screen.getByTestId('tmux-rename-session-input'), 'renamed');
    await fireEvent.press(screen.getByText('Rename'));
    expect(session.renamedTmuxSessions).toEqual([{ nextSessionName: 'renamed', sessionName: 'work' }]);
    await waitFor(() => {
      expect(screen.getByText('renamed')).toBeTruthy();
    });
    expect(screen.queryByText('work')).toBeNull();
    expect(screen.getByText('play')).toBeTruthy();
    expect(session.listTmuxSessionsCalls).toBe(3);
  });

  it('keeps the session when killing is cancelled', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    await fireEvent.press(screen.getByTestId('servers-drawer-session-menu-profile-1-work'));
    await fireEvent.press(screen.getByTestId('servers-drawer-kill-profile-1-work'));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    buttons[0]?.onPress?.();
    expect(session.killedTmuxSessions).toEqual([]);
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    alertSpy.mockRestore();
  });

  it('closes the drawer from the backdrop without writing', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getAllByLabelText('Close instances drawer')[0]);
    expect(screen.queryByText('work')).toBeNull();
    expect(session.writes).toEqual([]);
  });

  it('navigates to settings from the drawer footer and closes the drawer', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getByLabelText('Open settings'));
    expect(router.navigate).toHaveBeenCalledWith('/settings');
    expect(screen.queryByText('work')).toBeNull();
  });

  it('navigates to about from the drawer footer and closes the drawer', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getByLabelText('Open about'));
    expect(router.navigate).toHaveBeenCalledWith('/about');
    expect(screen.queryByText('work')).toBeNull();
  });

  it('shows an empty hint when no tmux sessions exist', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('No tmux sessions')).toBeTruthy();
    });
  });

  it('creates a new session with the next default name and closes the drawer', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['s-01'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('s-01')).toBeTruthy();
    });
    await openNewSessionPrompt();
    await fireEvent.press(screen.getByText('Create'));
    expect(session.createdTmuxSessions).toEqual([{ sessionName: 's-02', startPath: '' }]);
    await waitFor(() => {
      expect(session.focusedTmuxSessions).toEqual(['s-02']);
    });
    expect(session.writes).toEqual([]);
    expect(screen.queryByText('s-01')).toBeNull();
  });

  it('creates a new session with the typed name', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['s-01'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('s-01')).toBeTruthy();
    });
    await openNewSessionPrompt();
    await fireEvent.changeText(screen.getByTestId('tmux-new-session-name-input'), 'work');
    await fireEvent.press(screen.getByText('Create'));
    expect(session.createdTmuxSessions).toEqual([{ sessionName: 'work', startPath: '' }]);
    await waitFor(() => {
      expect(session.focusedTmuxSessions).toEqual(['work']);
    });
  });

  it('creates a new session in the profile remote path by default', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['s-01'];
    await renderScreen(session, { ...CONNECT_OPTIONS, remotePath: '/srv/app' });
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('s-01')).toBeTruthy();
    });
    await openNewSessionPrompt();
    expect(screen.getByTestId('tmux-new-session-path-input').props.placeholder).toBe('/srv/app');
    await fireEvent.press(screen.getByText('Create'));
    expect(session.createdTmuxSessions).toEqual([{ sessionName: 's-02', startPath: '/srv/app' }]);
  });

  it('creates a new session with the typed path', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['s-01'];
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('s-01')).toBeTruthy();
    });
    await openNewSessionPrompt();
    await fireEvent.changeText(screen.getByTestId('tmux-new-session-path-input'), '/opt/data');
    await fireEvent.press(screen.getByText('Create'));
    expect(session.createdTmuxSessions).toEqual([{ sessionName: 's-02', startPath: '/opt/data' }]);
  });

  it('fills the new session path from the folder browser', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.remoteDirectories = ['app'];
    await renderScreen(session, { ...CONNECT_OPTIONS, remotePath: '/srv' });
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await openNewSessionPrompt();
    await fireEvent.press(screen.getByLabelText('Browse remote folders'));
    await fireEvent.press(await screen.findByText('app'));
    await fireEvent.press(screen.getByText('Use this folder'));

    expect(screen.getByTestId('tmux-new-session-path-input').props.value).toBe('/srv/app');
    expect(session.listRemoteDirectoriesCalls).toEqual([{ path: '/srv' }, { path: '/srv/app' }]);
  });
});

describe('TerminalScreen multiple servers', () => {
  const PROFILE_B = 'profile-2';
  const CONNECT_OPTIONS_B: SshConnectOptions = { ...CONNECT_OPTIONS, host: 'beta.example.com', label: 'beta' };

  const createMultiFakeRegistry = (
    entriesById: Record<string, { session: FakeSession; connectOptions: SshConnectOptions }>
  ): TerminalScreenRegistry => {
    const listeners = new Set<() => void>();
    const entries = new Map<string, TerminalScreenRegistryEntry>();
    const notify = () => {
      listeners.forEach((listener) => {
        listener();
      });
    };
    Object.entries(entriesById).forEach(([profileId, init]) => {
      entries.set(profileId, { profileId, connectOptions: init.connectOptions, session: init.session });
      init.session.subscribe((state) => {
        if (state.status === 'closed' && entries.get(profileId)?.session === init.session) {
          entries.delete(profileId);
          notify();
        }
      });
    });
    return {
      list: () => {
        return [...entries.values()];
      },
      find: (profileId) => {
        return entries.get(profileId) ?? null;
      },
      async ensureStarted({ profileId, connectOptions }) {
        const init = entriesById[profileId];
        if (init === undefined) {
          throw new Error(`unknown profile ${profileId}`);
        }
        let entry = entries.get(profileId);
        if (entry === undefined) {
          entry = { profileId, connectOptions, session: init.session };
          entries.set(profileId, entry);
          notify();
        }
        if (!init.session.isActiveFor(connectOptions)) {
          await init.session.start(connectOptions);
        }

        return entry;
      },
      disconnect(profileId) {
        const entry = entries.get(profileId);
        if (entry === undefined) {
          return;
        }
        entries.delete(profileId);
        entry.session.end();
        notify();
      },
      subscribe(listener) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };
  };

  const renderTwoServers = async (sessionA: FakeSession, sessionB: FakeSession) => {
    const { sessionNamesById, store } = createLastSessionStore();
    const renderResult = await render(
      <TerminalScreen
        activeServerStore={createActiveServerStore().store}
        lastSessionStore={store}
        listProfiles={async () => {
          return [
            { host: 'example.com', id: PROFILE_ID, label: 'example.com', remotePath: undefined },
            { host: 'beta.example.com', id: PROFILE_B, label: 'beta', remotePath: undefined },
          ];
        }}
        loadConnectOptions={createLoaderWith(CONNECT_OPTIONS)}
        registry={createMultiFakeRegistry({
          [PROFILE_B]: { connectOptions: CONNECT_OPTIONS_B, session: sessionB },
          [PROFILE_ID]: { connectOptions: CONNECT_OPTIONS, session: sessionA },
        })}
      />
    );

    return { ...renderResult, sessionNamesById };
  };

  it('probes the displayed server last on resume, so it is not swapped for another dead one', async () => {
    const appStateListeners = captureAppStateListeners();
    const probeOrder: string[] = [];
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    sessionA.verifyConnection = async () => {
      probeOrder.push('A');
    };
    sessionB.verifyConnection = async () => {
      probeOrder.push('B');
    };
    await renderTwoServers(sessionA, sessionB);

    for (const state of ['background', 'active'] as const) {
      await act(async () => {
        [...appStateListeners].forEach((listener) => {
          listener(state);
        });
      });
    }

    expect(probeOrder).toEqual(['B', 'A']);
  });

  it('shows every connected server group with its sessions in the drawer', async () => {
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    sessionA.tmuxSessions = ['work'];
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    sessionB.tmuxSessions = ['solo'];
    await renderTwoServers(sessionA, sessionB);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    expect(screen.getByTestId(`servers-drawer-server-${PROFILE_ID}`)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-server-${PROFILE_B}`)).toBeTruthy();
    });
    expect(screen.getByText('work')).toBeTruthy();
    expect(screen.getByText('solo')).toBeTruthy();
    expect(sessionA.listTmuxSessionsCalls).toBeGreaterThanOrEqual(1);
    expect(sessionB.listTmuxSessionsCalls).toBeGreaterThanOrEqual(1);
  });

  it('switches the active terminal when selecting the other server session', async () => {
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    sessionA.tmuxSessions = ['work'];
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    sessionB.tmuxSessions = ['solo'];
    sessionB.tmuxCurrentSessionName = 'solo';
    const { sessionNamesById } = await renderTwoServers(sessionA, sessionB);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`tmux-session-row-${PROFILE_B}-solo`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`tmux-session-row-${PROFILE_B}-solo`));

    expect(sessionB.focusedTmuxSessions).toEqual(['solo']);
    expect(sessionA.focusedTmuxSessions).toEqual([]);
    await waitFor(() => {
      expect(screen.getByText('solo - beta')).toBeTruthy();
    });
    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_B)).toBe('solo');
    });
  });

  it('detaches on the selected server when tapping its name', async () => {
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    sessionB.tmuxSessions = ['solo'];
    sessionB.tmuxCurrentSessionName = 'solo';
    await renderTwoServers(sessionA, sessionB);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-server-${PROFILE_B}`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByLabelText('Select instance beta'));

    expect(sessionB.detachedTmuxCount).toBe(1);
    expect(sessionA.detachedTmuxCount).toBe(0);
    await waitFor(() => {
      expect(screen.queryByTestId('servers-drawer')).toBeNull();
    });
  });

  it('disconnecting a background server from the drawer keeps the active terminal', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    await renderTwoServers(sessionA, sessionB);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-disconnect-${PROFILE_B}`));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    await act(async () => {
      buttons[1]?.onPress?.();
    });

    expect(sessionB.endedCount).toBe(1);
    expect(sessionA.endedCount).toBe(0);
    // The saved instance stays in the drawer, its name now offered as a connect.
    await waitFor(() => {
      expect(screen.getByLabelText('Connect instance beta')).toBeTruthy();
    });
    expect(screen.getByTestId(`servers-drawer-server-${PROFILE_ID}`)).toBeTruthy();
    expect(router.dismissTo).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('switches to the remaining server when the active one disconnects', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    await renderTwoServers(sessionA, sessionB);
    await fireEvent.press(screen.getByRole('button', { name: 'Disconnect' }));
    const disconnectButton = alertSpy.mock.calls[0]?.[2]?.[1];
    await act(async () => {
      disconnectButton?.onPress?.();
    });

    expect(sessionA.endedCount).toBe(1);
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    expect(router.dismissTo).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('keeps a remotely closed server in the drawer as disconnected', async () => {
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    await renderTwoServers(sessionA, sessionB);
    await act(async () => {
      sessionB.emitState({ status: 'closed' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));

    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-server-${PROFILE_ID}`)).toBeTruthy();
    });
    // The connection is gone but the saved instance remains listed.
    expect(screen.getByTestId(`servers-drawer-server-${PROFILE_B}`)).toBeTruthy();
    expect(screen.getByLabelText('Connect instance beta')).toBeTruthy();
  });
});

describe('TerminalScreen instance management', () => {
  const PROFILE_B = 'profile-2';
  const CONNECT_OPTIONS_B: SshConnectOptions = { ...CONNECT_OPTIONS, host: 'beta.example.com', label: 'beta' };

  // Registry that only seeds the given ids up front; other known profiles join
  // lazily through ensureStarted, mirroring a saved-but-not-connected instance.
  const createLazyRegistry = (
    sessionsById: Record<string, { connectOptions: SshConnectOptions; session: FakeSession }>,
    preseededIds: string[]
  ): TerminalScreenRegistry => {
    const listeners = new Set<() => void>();
    const entries = new Map<string, TerminalScreenRegistryEntry>();
    const notify = () => {
      listeners.forEach((listener) => {
        listener();
      });
    };
    Object.entries(sessionsById).forEach(([profileId, init]) => {
      if (preseededIds.includes(profileId)) {
        entries.set(profileId, { profileId, connectOptions: init.connectOptions, session: init.session });
      }
      init.session.subscribe((state) => {
        if (state.status === 'closed' && entries.get(profileId)?.session === init.session) {
          entries.delete(profileId);
          notify();
        }
      });
    });
    return {
      list: () => {
        return [...entries.values()];
      },
      find: (profileId) => {
        return entries.get(profileId) ?? null;
      },
      async ensureStarted({ profileId, connectOptions }) {
        const init = sessionsById[profileId];
        if (init === undefined) {
          throw new Error(`unknown profile ${profileId}`);
        }
        let entry = entries.get(profileId);
        if (entry === undefined) {
          entry = { profileId, connectOptions, session: init.session };
          entries.set(profileId, entry);
          notify();
        }
        if (!init.session.isActiveFor(connectOptions)) {
          await init.session.start(connectOptions);
        }

        return entry;
      },
      disconnect(profileId) {
        const entry = entries.get(profileId);
        if (entry === undefined) {
          return;
        }
        entries.delete(profileId);
        entry.session.end();
        notify();
      },
      subscribe(listener) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };
  };

  const loaderByProfile = (optionsById: Record<string, SshConnectOptions>) => {
    return jest.fn(async (params: { id: string }) => {
      return optionsById[params.id] ?? null;
    });
  };

  type ManagementHarness = Awaited<ReturnType<typeof render>> & {
    removeProfile: ReturnType<typeof jest.fn>;
    savedProfiles: { host: string; id: string; label: string; remotePath?: string }[];
  };

  const renderInstanceScreen = async (params: {
    loader: (params: { id: string }) => Promise<SshConnectOptions | null>;
    registry: TerminalScreenRegistry;
  }): Promise<ManagementHarness> => {
    const savedProfiles = [
      { host: 'example.com', id: PROFILE_ID, label: 'example.com', remotePath: undefined },
      { host: 'beta.example.com', id: PROFILE_B, label: 'beta', remotePath: undefined },
    ];
    const removeProfile = jest.fn(async (profileParams: { id: string }) => {
      const index = savedProfiles.findIndex((profile) => {
        return profile.id === profileParams.id;
      });
      if (index >= 0) {
        savedProfiles.splice(index, 1);
      }
    });
    const { store } = createLastSessionStore();
    const renderResult = await render(
      <TerminalScreen
        activeServerStore={createActiveServerStore().store}
        lastSessionStore={store}
        listProfiles={jest.fn(async () => {
          return [...savedProfiles];
        })}
        loadConnectOptions={params.loader}
        registry={params.registry}
        removeProfile={removeProfile}
      />
    );

    return { ...renderResult, removeProfile, savedProfiles };
  };

  const openDrawer = async () => {
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
  };

  const renderWithUnconnectedInstance = async (params: {
    credentialsForB?: SshConnectOptions | null;
    startState: TerminalSessionState;
  }) => {
    const { credentialsForB = CONNECT_OPTIONS_B, startState } = params;
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('idle');
    sessionB.tmuxSessions = ['solo'];
    // The real start resolves once the connection attempt is over.
    sessionB.start = async (options) => {
      sessionB.started.push(options);
      sessionB.emitState(startState);
    };
    const registry = createLazyRegistry(
      {
        [PROFILE_ID]: { connectOptions: CONNECT_OPTIONS, session: sessionA },
        [PROFILE_B]: { connectOptions: CONNECT_OPTIONS_B, session: sessionB },
      },
      [PROFILE_ID]
    );
    const ensureStartedSpy = jest.spyOn(registry, 'ensureStarted');
    await renderInstanceScreen({
      loader: loaderByProfile({
        [PROFILE_ID]: CONNECT_OPTIONS,
        ...(credentialsForB === null ? {} : { [PROFILE_B]: credentialsForB }),
      }),
      registry,
    });
    await openDrawer();

    return { ensureStartedSpy, sessionA, sessionB };
  };

  it('connects an unconnected instance in place and switches only once its session is picked', async () => {
    const { ensureStartedSpy, sessionA, sessionB } = await renderWithUnconnectedInstance({
      startState: { status: 'connected' },
    });
    // Listed by name only: an instance that is not connected has no rows under it.
    expect(screen.getByLabelText('Connect instance beta')).toBeTruthy();
    expect(screen.queryByText('Not connected')).toBeNull();

    await fireEvent.press(screen.getByTestId(`servers-drawer-server-${PROFILE_B}`));

    await waitFor(() => {
      expect(screen.getByTestId(`tmux-session-row-${PROFILE_B}-solo`)).toBeTruthy();
    });
    // The session is picked next, so the fresh connection skips the tmux auto-attach.
    expect(ensureStartedSpy).toHaveBeenCalledWith({
      connectOptions: CONNECT_OPTIONS_B,
      profileId: PROFILE_B,
      shouldAttachTmux: false,
    });
    expect(screen.getByTestId('servers-drawer')).toBeTruthy();
    expect(sessionB.focusedTmuxSessions).toEqual([]);
    sessionB.focusTmuxSession = async ({ sessionName }) => {
      sessionB.focusedTmuxSessions.push(sessionName);
      sessionB.tmuxCurrentSessionName = sessionName;

      return true;
    };
    // The terminal behind the drawer still belongs to the first instance.
    expect(
      screen.getByTestId(`servers-drawer-server-${PROFILE_ID}`).props.accessibilityState.selected
    ).toBe(true);
    expect(sessionA.detachedTmuxCount).toBe(0);

    await fireEvent.press(screen.getByTestId(`tmux-session-row-${PROFILE_B}-solo`));

    expect(sessionB.focusedTmuxSessions).toEqual(['solo']);
    await waitFor(() => {
      expect(screen.queryByTestId('servers-drawer')).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText('solo - beta')).toBeTruthy();
    });
  });

  it('shows the terminal when a connection started from the drawer fails', async () => {
    await renderWithUnconnectedInstance({
      startState: { error: { code: 'connect-failed', message: 'timed out' }, status: 'error' } as TerminalSessionState,
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-server-${PROFILE_B}`));

    await waitFor(() => {
      expect(screen.queryByTestId('servers-drawer')).toBeNull();
    });
    expect(screen.getByText('Connection failed: timed out')).toBeTruthy();
    expect(screen.getByText('Reconnect')).toBeTruthy();
  });

  it('leaves the terminal alone when the drawer was closed before the connection failed', async () => {
    const { sessionB } = await renderWithUnconnectedInstance({ startState: { status: 'connecting' } });
    const gate: { open(): void } = {
      open: () => {
        return;
      },
    };
    sessionB.start = async () => {
      sessionB.emitState({ status: 'connecting' });
      await new Promise<void>((resolve) => {
        gate.open = resolve;
      });
      sessionB.emitState({ status: 'error' });
    };
    await fireEvent.press(screen.getByTestId(`servers-drawer-server-${PROFILE_B}`));
    await fireEvent.press(screen.getAllByLabelText('Close instances drawer')[0]);
    await act(async () => {
      gate.open();
    });

    expect(screen.queryByText(/Connection failed/)).toBeNull();
    expect(screen.getByText('example.com')).toBeTruthy();
  });

  it('tells when an instance picked in the drawer has no usable credential', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const { sessionB } = await renderWithUnconnectedInstance({
      credentialsForB: null,
      startState: { status: 'connected' },
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-server-${PROFILE_B}`));

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Cannot connect');
    expect(alertSpy.mock.calls[0]?.[1]).toContain('beta');
    expect(sessionB.started).toEqual([]);
    expect(screen.getByTestId('servers-drawer')).toBeTruthy();
    alertSpy.mockRestore();
  });

  it('opens the edit form from the instance menu', async () => {
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    const registry = createLazyRegistry(
      {
        [PROFILE_ID]: { connectOptions: CONNECT_OPTIONS, session: sessionA },
        [PROFILE_B]: { connectOptions: CONNECT_OPTIONS_B, session: sessionB },
      },
      [PROFILE_ID, PROFILE_B]
    );
    await renderInstanceScreen({
      loader: loaderByProfile({ [PROFILE_B]: CONNECT_OPTIONS_B, [PROFILE_ID]: CONNECT_OPTIONS }),
      registry,
    });
    await openDrawer();
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-edit-${PROFILE_B}`));

    expect(router.push).toHaveBeenCalledWith({ params: { id: PROFILE_B }, pathname: '/connect' });
    await waitFor(() => {
      expect(screen.queryByTestId('servers-drawer')).toBeNull();
    });
  });

  it('removes a background instance and keeps the active terminal', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    const registry = createLazyRegistry(
      {
        [PROFILE_ID]: { connectOptions: CONNECT_OPTIONS, session: sessionA },
        [PROFILE_B]: { connectOptions: CONNECT_OPTIONS_B, session: sessionB },
      },
      [PROFILE_ID, PROFILE_B]
    );
    const harness = await renderInstanceScreen({
      loader: loaderByProfile({ [PROFILE_B]: CONNECT_OPTIONS_B, [PROFILE_ID]: CONNECT_OPTIONS }),
      registry,
    });
    await openDrawer();
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-remove-${PROFILE_B}`));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => {
      expect(harness.removeProfile).toHaveBeenCalledWith({ id: PROFILE_B });
    });
    expect(sessionB.endedCount).toBe(1);
    await waitFor(() => {
      expect(screen.queryByTestId(`servers-drawer-server-${PROFILE_B}`)).toBeNull();
    });
    expect(screen.getByTestId(`servers-drawer-server-${PROFILE_ID}`)).toBeTruthy();
    expect(screen.getByTestId('servers-drawer')).toBeTruthy();
    expect(screen.getAllByText('example.com').length).toBeGreaterThan(0);
    alertSpy.mockRestore();
  });

  it('removes the active instance and switches to the next one', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    const sessionB = createFakeSession('connected', CONNECT_OPTIONS_B);
    const registry = createLazyRegistry(
      {
        [PROFILE_ID]: { connectOptions: CONNECT_OPTIONS, session: sessionA },
        [PROFILE_B]: { connectOptions: CONNECT_OPTIONS_B, session: sessionB },
      },
      [PROFILE_ID, PROFILE_B]
    );
    const harness = await renderInstanceScreen({
      loader: loaderByProfile({ [PROFILE_B]: CONNECT_OPTIONS_B, [PROFILE_ID]: CONNECT_OPTIONS }),
      registry,
    });
    await openDrawer();
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_ID}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-remove-${PROFILE_ID}`));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => {
      expect(harness.removeProfile).toHaveBeenCalledWith({ id: PROFILE_ID });
    });
    expect(sessionA.endedCount).toBe(1);
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.queryByTestId('servers-drawer')).toBeNull();
    });
    alertSpy.mockRestore();
  });

  it('clones a tmux session from the session menu under the next number of its name', async () => {
    const sessionA = createFakeSession('connected', CONNECT_OPTIONS);
    sessionA.tmuxSessions = ['work'];
    const registry = createLazyRegistry(
      { [PROFILE_ID]: { connectOptions: CONNECT_OPTIONS, session: sessionA } },
      [PROFILE_ID]
    );
    await renderInstanceScreen({
      loader: loaderByProfile({ [PROFILE_ID]: CONNECT_OPTIONS }),
      registry,
    });
    await openDrawer();
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-session-menu-${PROFILE_ID}-work`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-clone-${PROFILE_ID}-work`));
    expect(sessionA.clonedTmuxSessions).toEqual([]);
    await fireEvent.changeText(screen.getByTestId('tmux-clone-session-path-input'), '/srv/other');
    await fireEvent.press(screen.getByText('Clone'));

    expect(sessionA.clonedTmuxSessions).toEqual([
      { nextSessionName: 'work-01', sessionName: 'work', startPath: '/srv/other' },
    ]);
    await waitFor(() => {
      expect(screen.getByText('work-01')).toBeTruthy();
    });
    expect(screen.getByTestId('servers-drawer')).toBeTruthy();
  });
});

describe('TerminalScreen last tmux session memory', () => {
  it('saves the selected session under its full name for the profile', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    const { sessionNamesById } = await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await fireEvent.press(screen.getByText('play'));

    expect(session.focusedTmuxSessions).toEqual(['play']);
    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_ID)).toBe('play');
    });
  });

  it('saves the session reported as current by the drawer listing', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    session.tmuxCurrentSessionName = 'play';
    const { sessionNamesById } = await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));

    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_ID)).toBe('play');
    });
  });

  it('refreshes the remembered session when the app moves to the background', async () => {
    const appStateListeners = captureAppStateListeners();
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work', 'play'];
    session.tmuxCurrentSessionName = 'work';
    const { sessionNamesById } = await renderScreen(session);
    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_ID)).toBe('work');
    });

    // The user switched sessions inside tmux after the app last listed them.
    session.tmuxCurrentSessionName = 'play';
    await act(async () => {
      appStateListeners.forEach((listener) => {
        listener('background');
      });
    });

    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_ID)).toBe('play');
    });
    expect(session.readTmuxSessionsCalls).toBe(1);
  });

  it('saves the newly created session once it is focused', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    const { sessionNamesById } = await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('work')).toBeTruthy();
    });
    await openNewSessionPrompt();
    await fireEvent.changeText(screen.getByTestId('tmux-new-session-name-input'), 'builds');
    await fireEvent.press(screen.getByText('Create'));

    expect(session.createdTmuxSessions).toEqual([{ sessionName: 'builds', startPath: '' }]);
    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_ID)).toBe('builds');
    });
  });

  it('clears the remembered session after detaching', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = ['work'];
    session.tmuxCurrentSessionName = 'work';
    const { sessionNamesById } = await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_ID)).toBe('work');
    });
    await fireEvent.press(screen.getByLabelText('Select instance example.com'));

    await waitFor(() => {
      expect(sessionNamesById.has(PROFILE_ID)).toBe(false);
    });
  });

  it('keeps the remembered session when the listing reports no sessions', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    session.tmuxSessions = [];
    const { sessionNamesById } = await renderScreen(session);
    sessionNamesById.set(PROFILE_ID, 'work');
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(session.listTmuxSessionsCalls).toBe(2);
    });

    expect(sessionNamesById.get(PROFILE_ID)).toBe('work');
  });
});

describe('TerminalScreen app lifecycle', () => {
  const originalState = AppState.currentState;

  afterEach(() => {
    AppState.currentState = originalState;
    jest.restoreAllMocks();
  });

  const emitAppState = async (listeners: ((state: AppStateStatus) => void)[], state: AppStateStatus) => {
    AppState.currentState = state;
    await act(async () => {
      [...listeners].forEach((listener) => {
        listener(state);
      });
    });
  };

  it('probes the connection when the app returns from the background, not from inactive', async () => {
    const appStateListeners = captureAppStateListeners();
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);

    await emitAppState(appStateListeners, 'inactive');
    await emitAppState(appStateListeners, 'active');
    expect(session.verifyConnectionCalls).toBe(0);

    await emitAppState(appStateListeners, 'background');
    await emitAppState(appStateListeners, 'active');
    expect(session.verifyConnectionCalls).toBe(1);
  });

  it('draws nothing in the background and catches up once on return', async () => {
    const appStateListeners = captureAppStateListeners();
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await emitAppState(appStateListeners, 'background');
    const snapshotSpy = jest.spyOn(session, 'snapshot');

    await act(async () => {
      session.emitOutput();
      await new Promise((resolve) => {
        setTimeout(resolve, constant.terminal.refreshIntervalMs * 2);
      });
    });
    expect(snapshotSpy).not.toHaveBeenCalled();

    await emitAppState(appStateListeners, 'active');
    expect(snapshotSpy).toHaveBeenCalled();
  });
});

describe('TerminalScreen disconnect', () => {
  it('keeps the session when disconnect is canceled', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Disconnect' }));
    const cancelButton = alertSpy.mock.calls[0]?.[2]?.[0];
    await act(async () => {
      cancelButton?.onPress?.();
    });
    expect(session.endedCount).toBe(0);
    expect(router.dismissTo).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('keeps showing the disconnected terminal after the last server is disconnected', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await fireEvent.press(screen.getByRole('button', { name: 'Disconnect' }));
    const disconnectButton = alertSpy.mock.calls[0]?.[2]?.[1];
    await act(async () => {
      disconnectButton?.onPress?.();
    });
    expect(session.endedCount).toBe(1);
    expect(screen.getByText('Disconnected')).toBeTruthy();
    expect(router.dismissTo).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });
});

describe('TerminalScreen remote close', () => {
  it('keeps the disconnected terminal available for a manual reconnect', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await act(async () => {
      session.emitState({ status: 'closed' });
    });
    expect(screen.getByText('Disconnected')).toBeTruthy();
    expect(router.dismissTo).not.toHaveBeenCalled();
  });

  it('does not restart the default-loaded session after it closes', async () => {
    jest.mocked(serverConnectOptions.build).mockResolvedValue(CONNECT_OPTIONS);
    const session = createFakeSession();
    await render(
      <TerminalScreen
        activeServerStore={createActiveServerStore().store}
        listProfiles={async () => {
          return [toProfileOf(CONNECT_OPTIONS)];
        }}
        registry={createFakeRegistry(session)}
      />
    );
    await waitFor(() => {
      expect(session.started).toHaveLength(1);
    });
    await act(async () => {
      session.emitState({ status: 'connected' });
    });
    await act(async () => {
      session.emitState({ status: 'closed' });
    });
    expect(session.started).toHaveLength(1);
  });
});

describe('TerminalScreen font size preference', () => {
  const touchAt = (pageX: number, pageY: number) => {
    return {
      currentTimeStamp: 100,
      currentPageX: pageX,
      currentPageY: pageY,
      previousPageX: pageX,
      previousPageY: pageY,
      touchActive: true,
    };
  };

  it('renders the persisted font size on the terminal probe', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await render(
      <TerminalPreferenceProvider storage={createTerminalStorage('{"fontSize":"xl"}')}>
        <TerminalScreen
          activeServerStore={createActiveServerStore().store}
          listProfiles={async () => {
            return [toProfileOf(CONNECT_OPTIONS)];
          }}
          loadConnectOptions={createLoaderWith(CONNECT_OPTIONS)}
          registry={createFakeRegistry(session)}
        />
      </TerminalPreferenceProvider>,
    );

    await waitFor(() => {
      expect(StyleSheet.flatten(screen.getByTestId('terminal-probe').props.style).fontSize).toBe(18);
    });
  });

  it('defaults to the medium font size without a preference provider', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);

    await waitFor(() => {
      expect(screen.getByText('red')).toBeTruthy();
    });

    expect(StyleSheet.flatten(screen.getByTestId('terminal-probe').props.style).fontSize).toBe(14);
  });

  it('steps the font size with a pinch gesture and persists it', async () => {
    const terminalStorage = createTerminalStorage();
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await render(
      <TerminalPreferenceProvider storage={terminalStorage}>
        <TerminalScreen
          activeServerStore={createActiveServerStore().store}
          listProfiles={async () => {
            return [toProfileOf(CONNECT_OPTIONS)];
          }}
          loadConnectOptions={createLoaderWith(CONNECT_OPTIONS)}
          registry={createFakeRegistry(session)}
        />
      </TerminalPreferenceProvider>,
    );

    const terminalArea = screen.getByTestId('terminal-area');
    terminalArea.props.onResponderGrant({
      nativeEvent: {
        touches: [
          { pageX: 0, pageY: 0 },
          { pageX: 100, pageY: 0 },
        ],
      },
      touchHistory: {
        indexOfSingleActiveTouch: -1,
        mostRecentTimeStamp: 100,
        numberActiveTouches: 2,
        touchBank: [touchAt(0, 0), touchAt(100, 0)],
      },
    });
    await act(async () => {
      terminalArea.props.onResponderMove({
        nativeEvent: {
          touches: [
            { pageX: 0, pageY: 0 },
            { pageX: 125, pageY: 0 },
          ],
        },
        touchHistory: {
          indexOfSingleActiveTouch: -1,
          mostRecentTimeStamp: 101,
          numberActiveTouches: 2,
          touchBank: [touchAt(0, 0), touchAt(125, 0)],
        },
      });
    });

    await waitFor(() => {
      expect(terminalStorage.getWrites()).toEqual([
        JSON.stringify({
          floatingButtonOpacityPercent: 40,
          fontSize: 'l',
          isFloatingButtonEnabled: true,
          isKeyboardCompatibilityEnabled: false,
          isSelectionFollowFingerEnabled: false,
        }),
      ]);
    });
    expect(StyleSheet.flatten(screen.getByTestId('terminal-probe').props.style).fontSize).toBe(16);
  });
});

describe('TerminalScreen keyboard compatibility mode', () => {
  const renderScreenWithPreference = async (session: FakeSession, storedPreference: string) => {
    await render(
      <TerminalPreferenceProvider storage={createTerminalStorage(storedPreference)}>
        <TerminalScreen
          activeServerStore={createActiveServerStore().store}
          listProfiles={async () => {
            return [toProfileOf(CONNECT_OPTIONS)];
          }}
          loadConnectOptions={createLoaderWith(CONNECT_OPTIONS)}
          registry={createFakeRegistry(session)}
        />
      </TerminalPreferenceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('red')).toBeTruthy();
    });
  };

  it('buffers words and flushes them before extra-key writes', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreenWithPreference(session, '{"isKeyboardCompatibilityEnabled":true}');

    const keyboardInput = screen.getByDisplayValue(constant.keyboard.sentinel);
    await fireEvent.changeText(keyboardInput, `${constant.keyboard.sentinel}gi`);
    expect(session.writes).toEqual([]);
    // The buffered word shows underlined at the caret until it flushes.
    await waitFor(() => {
      expect(screen.getByText('gi').props.style.textDecorationLine).toBe('underline');
    });

    await fireEvent.press(screen.getByRole('button', { name: '↑' }));
    expect(session.writes).toEqual(['gi', '\x1b[A']);
    await waitFor(() => {
      expect(screen.queryByText('gi')).toBeNull();
    });

    await fireEvent.changeText(
      screen.getByDisplayValue(`${constant.keyboard.sentinel}gi`),
      `${constant.keyboard.sentinel}git `,
    );
    expect(session.writes).toEqual(['gi', '\x1b[A', 't ']);
    expect(screen.queryByText('t')).toBeNull();
  });

  it('writes each character immediately when compatibility mode is off', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreenWithPreference(session, '{"isKeyboardCompatibilityEnabled":false}');

    await fireEvent.changeText(
      screen.getByDisplayValue(constant.keyboard.sentinel),
      `${constant.keyboard.sentinel}gi`,
    );
    expect(session.writes).toEqual(['gi']);
  });
});

describe('TerminalScreen floating button', () => {
  const renderScreenWithPreference = async (session: FakeSession, storedPreference: string | null = null) => {
    await render(
      <TerminalPreferenceProvider storage={createTerminalStorage(storedPreference)}>
        <TerminalScreen
          activeServerStore={createActiveServerStore().store}
          lastSessionStore={createLastSessionStore().store}
          listProfiles={async () => {
            return [toProfileOf(CONNECT_OPTIONS)];
          }}
          loadConnectOptions={createLoaderWith(CONNECT_OPTIONS)}
          registry={createFakeRegistry(session)}
        />
      </TerminalPreferenceProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('red')).toBeTruthy();
    });
  };

  const floatingButtonStyle = (): ViewStyle => {
    return StyleSheet.flatten(screen.getByTestId('terminal-floating-button').props.style) as ViewStyle;
  };

  const screenStyle = (): ViewStyle => {
    return StyleSheet.flatten(screen.getByTestId('terminal-screen').props.style) as ViewStyle;
  };

  afterEach(() => {
    jest.restoreAllMocks();
    mockSafeArea.left = 0;
    mockSafeArea.right = 0;
    mockSafeArea.top = 0;
  });

  it('shows the floating button at the default opacity, riding on the terminal surface', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);

    const floatingButton = screen.getByTestId('terminal-floating-button');
    expect(floatingButton.props.accessibilityLabel).toBe('Enter full screen');
    // Below the header the terminal surface is clear of the status bar, so the button only keeps its own margin.
    expect(floatingButtonStyle()).toMatchObject({ opacity: 0.4, right: 16, top: 8 });
    expect(within(screen.getByTestId('terminal-area')).getByTestId('terminal-floating-button')).toBe(floatingButton);
  });

  it('does not render the floating button once it is disabled in the preference', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreenWithPreference(session, '{"isFloatingButtonEnabled":false}');

    await waitFor(() => {
      expect(screen.queryByTestId('terminal-floating-button')).toBeNull();
    });
    expect(screen.getByTestId('extra-keys-bar')).toBeTruthy();
  });

  it('dismisses the keyboard and drops its inset when entering full screen', async () => {
    const keyboardListeners = captureKeyboardListeners();
    const dismissSpy = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await act(async () => {
      keyboardListeners.keyboardDidShow?.(keyboardShowEvent(315));
    });
    expect(screenStyle().paddingBottom).toBe(315);

    await fireEvent.press(screen.getByTestId('terminal-floating-button'));
    // The system reports the keyboard gone after the dismissal.
    await act(async () => {
      keyboardListeners.keyboardDidHide?.({} as KeyboardEvent);
    });

    expect(dismissSpy).toHaveBeenCalledTimes(1);
    expect(screenStyle().paddingBottom).toBe(0);
  });

  it('hides the extra keys and the header in full screen and keeps the terminal', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    expect(screen.getByRole('button', { name: 'Instances' })).toBeTruthy();
    expect(screen.getByTestId('extra-keys-bar')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('terminal-floating-button'));

    expect(screen.queryByTestId('extra-keys-bar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Toggle keyboard' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Instances' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.queryByText('example.com')).toBeNull();
    // The terminal itself, and the way back, stay.
    expect(screen.getByText('red')).toBeTruthy();
    expect(screen.getByTestId('terminal-floating-button').props.accessibilityLabel).toBe('Exit full screen');
  });

  it('restores the header and extra keys when leaving full screen', async () => {
    const dismissSpy = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
      return undefined;
    });
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await fireEvent.press(screen.getByTestId('terminal-floating-button'));

    await fireEvent.press(screen.getByTestId('terminal-floating-button'));

    expect(screen.getByTestId('extra-keys-bar')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Instances' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
    expect(screen.getByText('example.com')).toBeTruthy();
    expect(screen.getByTestId('terminal-floating-button').props.accessibilityLabel).toBe('Enter full screen');
    // Leaving full screen leaves the keyboard alone.
    expect(dismissSpy).toHaveBeenCalledTimes(1);
  });

  it('applies the configured opacity to the floating button', async () => {
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreenWithPreference(session, '{"floatingButtonOpacityPercent":80}');

    await waitFor(() => {
      expect(floatingButtonStyle().opacity).toBe(0.8);
    });
  });

  it('drops the top inset in full screen and keeps the button below the camera cutout', async () => {
    mockSafeArea.top = 47;
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    expect(floatingButtonStyle().top).toBe(8);

    await fireEvent.press(screen.getByTestId('terminal-floating-button'));

    // The header was the only thing padding the screen from the top, and it is gone: the terminal now runs under the status bar and cutout.
    expect(screen.queryByRole('button', { name: 'Instances' })).toBeNull();
    expect(screenStyle().paddingTop).toBeUndefined();
    expect(floatingButtonStyle().top).toBe(55);
  });

  it('drops the landscape side insets in full screen and keeps the button beside a side cutout', async () => {
    mockSafeArea.left = 44;
    mockSafeArea.right = 44;
    const session = createFakeSession('connected', CONNECT_OPTIONS);
    await renderScreen(session);
    await act(async () => {
      Dimensions.set(LANDSCAPE_DIMENSIONS);
    });
    expect(screenStyle()).toMatchObject({ paddingLeft: 44, paddingRight: 44 });
    // The extra keys strip stands beside the terminal in landscape, so the button must not sit on top of it.
    expect(within(screen.getByTestId('extra-keys-bar')).queryByTestId('terminal-floating-button')).toBeNull();
    expect(floatingButtonStyle().right).toBe(16);

    await fireEvent.press(screen.getByTestId('terminal-floating-button'));

    const fullscreenStyle = screenStyle();
    expect(fullscreenStyle.paddingLeft).toBeUndefined();
    expect(fullscreenStyle.paddingRight).toBeUndefined();
    expect(floatingButtonStyle().right).toBe(60);
  });
});

describe('TerminalScreen selection', () => {
  beforeEach(() => {
    jest.mocked(Clipboard.setStringAsync).mockClear();
  });

  it('starts a selection from the toolbar, highlights it and copies it to the clipboard', async () => {
    const dismissSpy = jest.spyOn(Keyboard, 'dismiss').mockClear();
    const session = createFakeSession();
    await renderScreen(session);
    session.emitState({ status: 'connected' });
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll')).toBeTruthy();
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Start selection' }));
    await waitFor(() => {
      expect(dismissSpy).toHaveBeenCalled();
    });
    expect(screen.getByText('r').props.style.backgroundColor).toBe(constant.terminal.selection.fromActiveBg);
    expect(screen.getByText('e').props.style.backgroundColor).toBe(constant.terminal.selection.bg);
    expect(screen.getByText('d').props.style.backgroundColor).toBe(constant.terminal.selection.toBg);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel selection' }));
    expect(screen.getByText('red').props.style.backgroundColor).toBe(constant.terminal.bg);
    expect(screen.getByRole('button', { name: 'ESC' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Start selection' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Accept selection' }));
    await waitFor(() => {
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith('red');
    });
    expect(screen.getByText('red').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('selects over the tmux pane document and copies from it', async () => {
    const session = createFakeSession(undefined, undefined, true, true);
    const rowOfText = (text: string) => {
      return {
        segments: [{ bold: false, fgColor: undefined, inverse: false, italic: false, text, underline: false }],
      };
    };
    session.snapshot = () => {
      return {
        columnCount: 80,
        cursor: { x: 0, y: 1 },
        firstLine: 0,
        isAlternateBuffer: false,
        rows: [rowOfText('live alpha'), rowOfText('live beta')],
        viewportRowCount: 2,
      };
    };
    session.paneDocument = {
      colOffset: 0,
      screenTopLine: 30,
      snapshot: {
        columnCount: 80,
        cursor: { x: 0, y: -1 },
        firstLine: 0,
        isAlternateBuffer: false,
        rows: [
          ...Array.from({ length: 30 }, (_unused, index) => {
            return rowOfText(`history-${index}`);
          }),
          rowOfText('live alpha'),
          rowOfText('live beta'),
        ],
        viewportRowCount: 32,
      },
    };
    await renderScreen(session);
    session.emitState({ status: 'connected' });
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll-remote')).toBeTruthy();
    });

    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Start selection' }));

    // The pane document swaps in on the local, scrollable surface with the
    // whole history rendered, and the selection keeps its on-screen cells.
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll')).toBeTruthy();
    });
    expect(session.captureTmuxPaneCalls).toBe(1);
    expect(screen.queryByTestId('terminal-scroll-remote')).toBeNull();
    expect(screen.getByText('history-0')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Accept selection' }));
    await waitFor(() => {
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith('beta');
    });
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll-remote')).toBeTruthy();
    });
  });

  it('keeps selecting on the live screen when tmux is not attached', async () => {
    const session = createFakeSession();
    await renderScreen(session);
    session.emitState({ status: 'connected' });
    await waitFor(() => {
      expect(screen.getByTestId('terminal-scroll')).toBeTruthy();
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Extra key layers' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Start selection' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Accept selection' }));
    await waitFor(() => {
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith('red');
    });
    expect(session.captureTmuxPaneCalls).toBe(0);
  });
});

describe('TerminalScreen focus link', () => {
  const PROFILE_B = 'profile-2';
  const CONNECT_OPTIONS_B: SshConnectOptions = { ...CONNECT_OPTIONS, host: 'beta.example.com', label: 'beta' };
  const SAVED_PROFILES = [
    { host: 'example.com', id: PROFILE_ID, label: 'example.com', remotePath: undefined },
    { host: 'beta.example.com', id: PROFILE_B, label: 'beta', remotePath: undefined },
  ];
  const CONNECT_OPTIONS_BY_ID: Record<string, SshConnectOptions> = {
    [PROFILE_ID]: CONNECT_OPTIONS,
    [PROFILE_B]: CONNECT_OPTIONS_B,
  };
  // What the sender hands over for one press of
  // relay://?hostname=MBP.local&pid=4242&cwd=/home/milos/code/app, with the
  // timestamp it adds on every open. A later press carries a later timestamp.
  const toPress = (params: Omit<FocusLinkParams, 'at'>, at = '1700000000000'): FocusLink => {
    return focusLinkUtil.parse({ ...params, at });
  };
  const PID_LINK_PARAMS = { cwd: '/home/milos/code/app', hostname: 'MBP.local', pid: '4242' };
  const PID_LINK = toPress(PID_LINK_PARAMS);
  const CWD_LINK = toPress({ cwd: '/home/milos/code/app', hostname: 'mbp.local' });
  const MACHINE_LINK = toPress({ hostname: 'mbp.local' });

  // One session per profile. A profile joins the registry through ensureStarted,
  // the way a saved-but-not-connected instance does. Like the real registry, it
  // tells its listeners when an instance joins or leaves.
  const createFocusRegistry = (sessionsByProfileId: Record<string, FakeSession>): TerminalScreenRegistry => {
    const entries = new Map<string, TerminalScreenRegistryEntry>();
    const listeners = new Set<() => void>();
    const notify = (): void => {
      listeners.forEach((listener) => {
        listener();
      });
    };
    return {
      list: () => {
        return [...entries.values()];
      },
      find: (profileId) => {
        return entries.get(profileId) ?? null;
      },
      async ensureStarted({ connectOptions, profileId }) {
        const session = sessionsByProfileId[profileId];
        if (session === undefined) {
          throw new Error(`unknown profile ${profileId}`);
        }
        const entry = entries.get(profileId) ?? { connectOptions, profileId, session };
        const hasJoined = entries.has(profileId);
        entries.set(profileId, entry);
        if (!hasJoined) {
          notify();
        }
        if (!session.isActiveFor(connectOptions)) {
          await session.start(connectOptions);
        }

        return entry;
      },
      disconnect(profileId) {
        sessionsByProfileId[profileId]?.end();
        if (entries.delete(profileId)) {
          notify();
        }
      },
      subscribe(listener) {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };
  };

  const createHostnameStore = (hostnamesByProfileId: Record<string, string>): ServerHostnameStore => {
    return {
      async clear({ id }) {
        delete hostnamesByProfileId[id];
      },
      async find({ id }) {
        return hostnamesByProfileId[id] ?? null;
      },
      async save({ hostname, id }) {
        hostnamesByProfileId[id] = hostname;
      },
    };
  };

  const createGate = (): { promise: Promise<void>; release: () => void } => {
    const gate: { release: () => void } = {
      release: () => {
        return undefined;
      },
    };
    const promise = new Promise<void>((resolve) => {
      gate.release = resolve;
    });

    return { promise, release: gate.release };
  };

  const createFocusSetup = (params: { sessionA?: FakeSession; sessionB?: FakeSession } = {}) => {
    const sessionA = params.sessionA ?? createFakeSession();
    const sessionB = params.sessionB ?? createFakeSession();

    return {
      registry: createFocusRegistry({ [PROFILE_ID]: sessionA, [PROFILE_B]: sessionB }),
      sessionA,
      sessionB,
    };
  };

  type FocusSetup = ReturnType<typeof createFocusSetup>;

  type HeldRead = { readCount: () => number; release: () => void };

  type HeldSwitch = { attempts: () => number; release: () => void };

  type FocusHarness = Awaited<ReturnType<typeof render>> & {
    focusProps: Partial<ScreenProps>;
    sessionNamesById: Map<string, string>;
  };

  // The instance `beta` has the hostname mbp.local, so the links above open it.
  const renderFocusScreen = async (params: {
    focusLink?: FocusLink;
    loadConnectOptions?: ConnectOptionsLoader;
    removeProfile?: ServerProfileRemover;
    setup: FocusSetup;
  }): Promise<FocusHarness> => {
    const { sessionNamesById, store } = createLastSessionStore();
    const focusProps: Partial<ScreenProps> = {
      activeServerStore: createActiveServerStore(PROFILE_ID).store,
      hostnameStore: createHostnameStore({ [PROFILE_B]: 'mbp.local' }),
      lastSessionStore: store,
      listProfiles: async () => {
        return [...SAVED_PROFILES];
      },
      loadConnectOptions: params.loadConnectOptions ?? (async ({ id }) => {
        return CONNECT_OPTIONS_BY_ID[id] ?? null;
      }),
      registry: params.setup.registry,
      removeProfile: params.removeProfile ?? (async () => {
        return undefined;
      }),
    };
    const renderResult = await render(<TerminalScreen {...focusProps} focusLink={params.focusLink} />);

    return { ...renderResult, focusProps, sessionNamesById };
  };

  const emitState = async (session: FakeSession, state: TerminalSessionState): Promise<void> => {
    await act(async () => {
      session.emitState(state);
    });
  };

  // Every step of a link's run is a resolved promise away, so one macrotask
  // later nothing of it is still pending: what has not happened by now will not.
  const drainMicrotasks = async (): Promise<void> => {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  };

  // Holds the read the link takes after its switch, so a test can land
  // something else meanwhile. The read before the switch answers at once that
  // the terminal settled on the previous session; released, the held read
  // reports the shell on `sessionName`.
  const holdPostSwitchReads = (session: FakeSession, sessionName: string): HeldRead => {
    const gate = createGate();
    const counter = { reads: 0 };
    const listing = { currentSessionName: sessionName, kind: 'sessions' as const, sessionNames: ['s-01', sessionName] };
    session.readTmuxSessions = async () => {
      counter.reads += 1;
      if (counter.reads > 1) {
        await gate.promise;
      }

      return listing;
    };

    return {
      readCount: () => {
        return counter.reads;
      },
      release: gate.release,
    };
  };

  // Runs PID_LINK to the read that follows its first switch of instance beta,
  // and holds that read: the read reports the shell on `readSessionName`.
  const openLinkUpToItsPostSwitchRead = async (params: {
    readSessionName: string;
    removeProfile?: ServerProfileRemover;
    setup: FocusSetup;
  }): Promise<FocusHarness & { heldRead: HeldRead }> => {
    const { readSessionName, setup } = params;
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    sessionB.tmuxSessions = ['work', 'play'];
    const heldRead = holdPostSwitchReads(sessionB, readSessionName);
    const harness = await renderFocusScreen({ focusLink: PID_LINK, removeProfile: params.removeProfile, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
      // One read before the switch, answered at once, and the held one after it.
      expect(heldRead.readCount()).toBe(2);
    });

    return { ...harness, heldRead };
  };

  // Steps fake time, so the timers a link waits on fire. For tests that run
  // under jest.useFakeTimers; promises need no advancing.
  const advanceFocusTimers = async (ms: number): Promise<void> => {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  };

  // Makes the answer of the n-th switch of `session` wait for a gate, so a
  // test can land something else while that switch is in flight. The switch
  // itself is made at once, as a real one is: only its answer arrives late.
  const holdSwitch = (session: FakeSession, heldSwitchNumber: number): HeldSwitch => {
    const gate = createGate();
    const counter = { switches: 0 };
    const focusTmuxSession = session.focusTmuxSession;
    session.focusTmuxSession = async (params) => {
      counter.switches += 1;
      const isFocused = await focusTmuxSession.call(session, params);
      if (counter.switches === heldSwitchNumber) {
        await gate.promise;
      }

      return isFocused;
    };

    return {
      attempts: () => {
        return counter.switches;
      },
      release: gate.release,
    };
  };

  const spyOnAlert = (): jest.SpyInstance => {
    return jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return undefined;
    });
  };

  const toFoundByPid = (sessionName: string): TmuxSessionLocateResult => {
    return { kind: 'found', matchedBy: 'pid', sessionName };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows the invalid-link alert once and nothing else', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const invalidLink: FocusLink = { kind: 'invalid', key: 'invalid-1' };
    const { sessionA, sessionB } = setup;
    const { focusProps, rerender } = await renderFocusScreen({ focusLink: invalidLink, setup });
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy).toHaveBeenCalledWith('Invalid link', 'This Relay link is incomplete.');

    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={{ kind: 'invalid', key: 'invalid-1' }} />);
    });

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(sessionA.locateTmuxSessionCalls).toHaveLength(0);
    expect(sessionB.started).toHaveLength(0);
  });

  it('alerts when no instance is the hostname and connects nothing for it', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const ensureStartedSpy = jest.spyOn(setup.registry, 'ensureStarted');
    const unknownMachineLink = focusLinkUtil.parse({ hostname: 'box.local', pid: '4242' });
    const { sessionA, sessionB } = setup;
    await renderFocusScreen({ focusLink: unknownMachineLink, setup });
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });

    expect(alertSpy).toHaveBeenCalledWith(
      'No instance for "box.local"',
      'Open that machine as an instance once so Relay learns its name, or rename an instance to "box.local".'
    );
    // Only the launch resolution connected: the remembered instance.
    expect(ensureStartedSpy).toHaveBeenCalledTimes(1);
    expect(sessionA.started).toHaveLength(1);
    expect(sessionB.started).toHaveLength(0);
    expect(sessionA.locateTmuxSessionCalls).toHaveLength(0);
  });

  it('starts the matching instance with tmux attached, then locates the session and focuses it', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const ensureStartedSpy = jest.spyOn(setup.registry, 'ensureStarted');
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    sessionB.tmuxSessions = ['work', 'play'];
    const { sessionNamesById } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    // Unlike the drawer's instance row, the link attaches tmux and never detaches it.
    expect(ensureStartedSpy).toHaveBeenCalledWith({
      connectOptions: CONNECT_OPTIONS_B,
      profileId: PROFILE_B,
      shouldAttachTmux: true,
    });
    expect(sessionB.detachedTmuxCount).toBe(0);
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(sessionB.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: 4242 }]);
    expect(alertSpy).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByText('work - beta')).toBeTruthy();
    });
    await waitFor(() => {
      expect(sessionNamesById.get(PROFILE_B)).toBe('work');
    });
  });

  it('switches again when a late on-connect attach put the shell back on another session', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    // Every read shows the previous session until a second switch was made.
    sessionB.readTmuxSessions = async () => {
      const isSwitchedAgain = sessionB.focusedTmuxSessions.length >= 2;

      return {
        currentSessionName: isSwitchedAgain ? 'work' : 's-01',
        kind: 'sessions' as const,
        sessionNames: ['s-01', 'work'],
      };
    };
    const { sessionNamesById } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work', 'work']);
    });
    expect(alertSpy).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByText('work - beta')).toBeTruthy();
    });
    expect(sessionNamesById.get(PROFILE_B)).toBe('work');
  });

  it('reads the terminal once before the switch, and nothing after it, on a long-connected instance', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionA } = setup;
    sessionA.tmuxLocateResult = toFoundByPid('work');
    const { focusProps, rerender, sessionNamesById } = await renderFocusScreen({ setup });
    await waitFor(() => {
      expect(sessionA.started).toHaveLength(1);
    });
    await emitState(sessionA, { status: 'connected' });
    await waitFor(() => {
      expect(screen.getByText('example.com')).toBeTruthy();
    });
    const listCallsBeforeLink = sessionA.listTmuxSessionsCalls;
    const readCallsBeforeLink = sessionA.readTmuxSessionsCalls;
    const switchTrace = { readCallsAtSwitch: -1 };
    const focusTmuxSession = sessionA.focusTmuxSession;
    sessionA.focusTmuxSession = async (params) => {
      switchTrace.readCallsAtSwitch = sessionA.readTmuxSessionsCalls;

      return focusTmuxSession.call(sessionA, params);
    };
    // The remembered instance has learned the machine's hostname meanwhile.
    const hostnameStore = focusProps.hostnameStore as ServerHostnameStore;
    await hostnameStore.save({ hostname: 'mbp.local', id: PROFILE_ID });
    const linkToRunning = focusLinkUtil.parse({ cwd: '/home/milos/code/app', hostname: 'mbp.local', pid: '4242' });

    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={linkToRunning} />);
    });
    await waitFor(() => {
      expect(sessionA.focusedTmuxSessions).toEqual(['work']);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sessionA.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: 4242 }]);
    // One read, answered at once, and it comes before the switch: an instance
    // that connected a moment ago is not to be told from this one by its age.
    expect(switchTrace.readCallsAtSwitch).toBe(readCallsBeforeLink + 1);
    expect(sessionA.readTmuxSessionsCalls).toBe(readCallsBeforeLink + 1);
    expect(sessionA.listTmuxSessionsCalls).toBe(listCallsBeforeLink);
    expect(alertSpy).not.toHaveBeenCalled();
    // The switch still counts: the session is the current and the remembered one.
    await waitFor(() => {
      expect(screen.getByText('work - example.com')).toBeTruthy();
    });
    expect(sessionNamesById.get(PROFILE_ID)).toBe('work');
  });

  it('waits for the host key to be accepted before looking for the session', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, {
      pendingHostKey: { fingerprint: 'SHA256:abc', hostKeyLine: 'beta.example.com ssh-ed25519 KEY' },
      status: 'host-key-unknown',
    });

    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    expect(screen.getByText('Host key is unknown')).toBeTruthy();

    await emitState(sessionB, { status: 'connecting' });
    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('parks the link on a connection that already failed, and completes it when a reconnect succeeds', async () => {
    const alertSpy = spyOnAlert();
    // The real start() resolves once the connect attempt is over: a failed one
    // has left the session in error before the link parks on it, and so does
    // the restart this fake answers with.
    const setup = createFocusSetup({ sessionB: createFakeSession('error') });
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await drainMicrotasks();

    // Parked: nothing is looked for and nothing is said.
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    expect(sessionB.status).toBe('error');
    expect(alertSpy).not.toHaveBeenCalled();

    await emitState(sessionB, { status: 'connecting' });
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(sessionB.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: 4242 }]);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('parks the link on a connection that fails while it waits, until a reconnect succeeds', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { error: { code: 'ECONNREFUSED', message: 'Connection refused' }, status: 'error' });
    await emitState(sessionB, { status: 'connecting' });
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('tells when no tmux session holds the pid and stays on the last session', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy).toHaveBeenCalledWith(
      'Session not found',
      'No tmux session on beta holds process 4242. Showing the last session instead.'
    );
    expect(sessionB.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: 4242 }]);
    expect(sessionB.focusedTmuxSessions).toHaveLength(0);
  });

  it('names the folder when no tmux session is in it and the link has no pid', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    await renderFocusScreen({ focusLink: CWD_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy).toHaveBeenCalledWith(
      'Session not found',
      'No tmux session on beta is in /home/milos/code/app. Showing the last session instead.'
    );
    expect(sessionB.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: undefined }]);
    expect(sessionB.focusedTmuxSessions).toHaveLength(0);
  });

  it('tells before opening a session that only the folder fallback found for a pid', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = { kind: 'found', matchedBy: 'cwd', sessionName: 'work' };
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy.mock.calls[0]?.slice(0, 2)).toEqual([
      'Located by folder',
      'No tmux session holds process 4242. Opening work, the most recent one in /home/milos/code/app.',
    ]);
    // Said before the session opens: the switch waits for the acknowledgement.
    expect(sessionB.focusedTmuxSessions).toHaveLength(0);

    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[0]?.onPress?.();
    });

    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
  });

  it('opens a session the folder names for a pid-less link without asking', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = { kind: 'found', matchedBy: 'cwd', sessionName: 'work' };
    await renderFocusScreen({ focusLink: CWD_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('opens the instance of a link that names only the machine, without looking for a session', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    await renderFocusScreen({ focusLink: MACHINE_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    expect(sessionB.focusedTmuxSessions).toHaveLength(0);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('handles a link once, also when the same timestamp is handed over again and after a reconnect', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    const { focusProps, rerender } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });

    // The route hands over a new object for the same link, and the session reports `connected` again.
    const sameLinkAgain = toPress(PID_LINK_PARAMS);
    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={sameLinkAgain} />);
    });
    await emitState(sessionB, { status: 'connected' });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sessionB.locateTmuxSessionCalls).toHaveLength(1);
    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('handles a link that arrives while the screen is open', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    const { focusProps, rerender } = await renderFocusScreen({ setup });
    await waitFor(() => {
      expect(screen.getByText('example.com')).toBeTruthy();
    });
    // The drawer is open when the link arrives, as a selection from it would find it.
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId('servers-drawer')).toBeTruthy();
    });

    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={PID_LINK} />);
    });
    await waitFor(() => {
      expect(screen.queryByTestId('servers-drawer')).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('drops a link still waiting for its connection when a later link arrives', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionA, sessionB } = setup;
    sessionA.tmuxLocateResult = toFoundByPid('alpha work');
    sessionB.tmuxLocateResult = toFoundByPid('beta work');
    const { focusProps, rerender } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    // The remembered instance is still connecting; a second link names it.
    const alphaLink = focusLinkUtil.parse({ hostname: 'example.com', pid: '7' });
    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={alphaLink} />);
    });
    await emitState(sessionB, { status: 'connected' });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    await emitState(sessionA, { status: 'connected' });
    await waitFor(() => {
      expect(sessionA.focusedTmuxSessions).toEqual(['alpha work']);
    });
    expect(sessionA.locateTmuxSessionCalls).toEqual([{ pid: 7 }]);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('takes a pending link with it when the screen unmounts', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    const { unmount } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await act(async () => {
      unmount();
    });
    await emitState(sessionB, { status: 'connected' });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('keeps the instance of the link when the launch resolution finishes after it', async () => {
    const alertSpy = spyOnAlert();
    const gate = createGate();
    const sessionA = createFakeSession();
    // The remembered instance takes its time to connect.
    sessionA.start = async () => {
      await gate.promise;
    };
    const setup = createFocusSetup({ sessionA });
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    expect(screen.getByTestId('terminal-screen')).toBeTruthy();

    await act(async () => {
      gate.release();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByText('example.com')).toBeNull();
    expect(screen.getByText('beta')).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('focuses again when the same link arrives with a new timestamp', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    const { focusProps, rerender } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });

    // The same target, pressed again: every parameter as before but the timestamp.
    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={toPress(PID_LINK_PARAMS, '1700000000001')} />);
    });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work', 'work']);
    });
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(2);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('tells when the session cannot be located, with the reason the lookup gave', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const reason = 'Could not locate the tmux session: the remote script exited with code 1';
    sessionB.tmuxLocateResult = { kind: 'error', message: reason };
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy).toHaveBeenCalledWith('Could not locate the session', reason, [{ text: 'OK' }]);
    expect(sessionB.focusedTmuxSessions).toHaveLength(0);
  });

  it('tells when the instance has no credential Relay can use, and connects nothing for it', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionA, sessionB } = setup;
    const loaderWithoutSecrets: ConnectOptionsLoader = async ({ id }) => {
      return id === PROFILE_B ? null : (CONNECT_OPTIONS_BY_ID[id] ?? null);
    };
    await renderFocusScreen({ focusLink: PID_LINK, loadConnectOptions: loaderWithoutSecrets, setup });
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });

    expect(alertSpy).toHaveBeenCalledWith(
      'Cannot connect',
      'The instance "beta" has no password or key Relay can use. Edit the instance to set one.',
      [{ text: 'OK' }]
    );
    expect(sessionB.started).toHaveLength(0);
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    expect(screen.queryByText('beta')).toBeNull();
    // The launch resolution is not affected: the remembered instance still connects.
    expect(sessionA.started).toHaveLength(1);
  });

  it('stays silent when the instance cannot be started for another reason', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const ensureStarted = setup.registry.ensureStarted;
    setup.registry.ensureStarted = async (params) => {
      if (params.profileId === PROFILE_B) {
        throw new Error('the server refused the channel');
      }

      return ensureStarted(params);
    };
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await drainMicrotasks();

    expect(alertSpy).not.toHaveBeenCalled();
    expect(sessionB.started).toHaveLength(0);
    expect(screen.queryByText('beta')).toBeNull();
  });

  it('drops a link parked on a failed connection when a newer link arrives', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup({ sessionB: createFakeSession('error') });
    const { sessionA, sessionB } = setup;
    sessionA.tmuxLocateResult = toFoundByPid('alpha work');
    sessionB.tmuxLocateResult = toFoundByPid('beta work');
    const { focusProps, rerender } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    // A newer link names the other instance, by the name it was saved under.
    const newerLink = toPress({ hostname: 'example.com', pid: '7' }, '1700000000001');
    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={newerLink} />);
    });
    await waitFor(() => {
      expect(screen.getByText('example.com')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });
    await drainMicrotasks();

    // The parked link is gone: its instance connects and nothing is looked for.
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    await emitState(sessionA, { status: 'connected' });
    await waitFor(() => {
      expect(sessionA.focusedTmuxSessions).toEqual(['alpha work']);
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('stops waiting when the session closes, which a reconnect would not reach', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'closed' });
    await emitState(sessionB, { status: 'connecting' });
    await emitState(sessionB, { status: 'connected' });
    await drainMicrotasks();

    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    expect(sessionB.focusedTmuxSessions).toHaveLength(0);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('restarts once an instance whose connection failed earlier, and parks when that fails too', async () => {
    const alertSpy = spyOnAlert();
    // The instance sits in the registry with a failed connection from before the link.
    const sessionB = createFakeSession('error', CONNECT_OPTIONS_B);
    const setup = createFocusSetup({ sessionB });
    const ensureStartedSpy = jest.spyOn(setup.registry, 'ensureStarted');
    await setup.registry.ensureStarted({ connectOptions: CONNECT_OPTIONS_B, profileId: PROFILE_B });
    sessionB.tmuxLocateResult = toFoundByPid('work');
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await drainMicrotasks();

    // Started once more, the way Reconnect starts it. This fake's attempt
    // fails too, so the link parks on it.
    const startsOfBeta = ensureStartedSpy.mock.calls.filter(([params]) => {
      return params.profileId === PROFILE_B;
    });
    expect(startsOfBeta).toHaveLength(2);
    expect(startsOfBeta[1]?.[0]).toEqual({
      connectOptions: CONNECT_OPTIONS_B,
      profileId: PROFILE_B,
      shouldAttachTmux: true,
    });
    expect(sessionB.started).toHaveLength(2);
    expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
    expect(alertSpy).not.toHaveBeenCalled();

    await emitState(sessionB, { status: 'connecting' });
    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
  });

  it('tells when the session cannot be switched to', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    // The switch is attempted and refused, as it is while a foreground program runs.
    const switchAttempts: string[] = [];
    sessionB.focusTmuxSession = async (params) => {
      switchAttempts.push(params.sessionName);

      return false;
    };
    const { sessionNamesById } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy).toHaveBeenCalledWith(
      'Could not switch session',
      'Relay could not switch to work. Try again from the session list.',
      [{ text: 'OK' }]
    );
    expect(switchAttempts).toEqual(['work']);
    await drainMicrotasks();

    // Nothing was switched, so nothing was made current or remembered.
    expect(screen.queryByText('work - beta')).toBeNull();
    expect(sessionNamesById.has(PROFILE_B)).toBe(false);
  });

  it('reads the post-switch state without cancelling the on-connect listing', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    sessionB.tmuxSessions = ['work', 'play'];
    sessionB.tmuxCurrentSessionName = 'work';
    // The real listTmuxSessions(): a newer call cancels an older one in flight,
    // which then answers an empty listing.
    const listingGate = createGate();
    const listingCalls = { count: 0 };
    sessionB.listTmuxSessions = async () => {
      listingCalls.count += 1;
      const ownCall = listingCalls.count;
      await listingGate.promise;
      if (ownCall !== listingCalls.count) {
        return { currentSessionName: null, kind: 'sessions' as const, sessionNames: [] };
      }

      return {
        currentSessionName: sessionB.tmuxCurrentSessionName,
        kind: 'sessions' as const,
        sessionNames: sessionB.tmuxSessions,
      };
    };
    const { sessionNamesById } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });

    await emitState(sessionB, { status: 'connected' });

    await waitFor(() => {
      expect(sessionB.readTmuxSessionsCalls).toBe(2);
    });
    // One read before the switch and one after it, and one listing call, the
    // screen's own: the link read the state instead of listing.
    expect(listingCalls.count).toBe(1);

    await act(async () => {
      listingGate.release();
    });
    await waitFor(() => {
      expect(screen.getByText('work - beta')).toBeTruthy();
    });
    expect(sessionNamesById.get(PROFILE_B)).toBe('work');
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByText('play')).toBeTruthy();
    });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does not switch again when a newer link lands during the read after its switch', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionA, sessionB } = setup;
    sessionA.tmuxLocateResult = toFoundByPid('alpha work');
    // The read would report the shell back on the previous session.
    const { focusProps, heldRead, rerender } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', setup });

    const newerLink = toPress({ hostname: 'example.com', pid: '7' }, '1700000000001');
    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={newerLink} />);
    });
    await waitFor(() => {
      expect(screen.getByText('example.com')).toBeTruthy();
    });
    await emitState(sessionA, { status: 'connected' });
    await waitFor(() => {
      expect(sessionA.focusedTmuxSessions).toEqual(['alpha work']);
    });

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    expect(sessionA.focusedTmuxSessions).toEqual(['alpha work']);
    expect(screen.getByText('alpha work - example.com')).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does not switch again when a session is picked in the drawer during the read after its switch', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const { heldRead, sessionNamesById } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', setup });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`));
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work', 'play']);
    });

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work', 'play']);
    expect(screen.getByText('play - beta')).toBeTruthy();
    expect(sessionNamesById.get(PROFILE_B)).toBe('play');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does not switch when OK is pressed after a newer link arrived', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = { kind: 'found', matchedBy: 'cwd', sessionName: 'work' };
    const { focusProps, rerender } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });

    const newerLink = toPress({ hostname: 'example.com', pid: '7' }, '1700000000001');
    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={newerLink} />);
    });
    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[0]?.onPress?.();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toHaveLength(0);
  });

  it('does not switch when OK is pressed after a session was picked in the drawer', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = { kind: 'found', matchedBy: 'cwd', sessionName: 'work' };
    sessionB.tmuxSessions = ['work', 'play'];
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`));
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['play']);
    });
    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[0]?.onPress?.();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['play']);
    expect(screen.getByText('play - beta')).toBeTruthy();
  });

  it('does not switch again when the instance row is tapped during the read after its switch', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const { heldRead } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', setup });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Select instance beta')).toBeTruthy();
    });
    await fireEvent.press(screen.getByLabelText('Select instance beta'));
    await waitFor(() => {
      expect(sessionB.detachedTmuxCount).toBe(1);
    });

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    // The row asked for the raw shell: the link does not put tmux back.
    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does not switch again when a session is created during the read after its switch', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const { heldRead } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', setup });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Instance actions for beta')).toBeTruthy();
    });
    await fireEvent.press(screen.getByLabelText('Instance actions for beta'));
    await fireEvent.press(screen.getByLabelText('New session on beta'));
    await fireEvent.changeText(screen.getByTestId('tmux-new-session-name-input'), 'builds');
    await fireEvent.press(screen.getByText('Create'));
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work', 'builds']);
    });

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work', 'builds']);
    expect(screen.getByText('builds - beta')).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does not switch again, or complain, when the instance is disconnected during the read', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const { heldRead } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', setup });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-disconnect-${PROFILE_B}`));
    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[1]?.onPress?.();
    });
    await waitFor(() => {
      expect(sessionB.endedCount).toBe(1);
    });

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    // Only the disconnect was asked about: no failed switch is reported.
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('does not switch again, or complain, when the instance is removed during the read', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const removeProfile = jest.fn(async () => {
      return undefined;
    });
    const { heldRead } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', removeProfile, setup });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_B}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-remove-${PROFILE_B}`));
    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[1]?.onPress?.();
    });
    await waitFor(() => {
      expect(removeProfile).toHaveBeenCalledWith({ id: PROFILE_B });
      expect(sessionB.endedCount).toBe(1);
    });

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the switched session current when the on-connect listing lands stale during the read', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    // The screen's own on-connect listing was read before the switch, so it
    // reports the previous session, and it lands while the link still reads.
    const listingGate = createGate();
    sessionB.listTmuxSessions = async () => {
      await listingGate.promise;

      return { currentSessionName: 's-01', kind: 'sessions' as const, sessionNames: ['s-01', 'work'] };
    };
    const { heldRead, sessionNamesById } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', setup });

    await act(async () => {
      listingGate.release();
    });
    await waitFor(() => {
      expect(screen.getByText('s-01 - beta')).toBeTruthy();
    });
    expect(sessionNamesById.get(PROFILE_B)).toBe('s-01');

    await act(async () => {
      heldRead.release();
    });
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work', 'work']);
    });

    expect(screen.getByText('work - beta')).toBeTruthy();
    expect(sessionNamesById.get(PROFILE_B)).toBe('work');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('marks the switched session again when a stale listing lands during a read that shows the switch', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const listingGate = createGate();
    sessionB.listTmuxSessions = async () => {
      await listingGate.promise;

      return { currentSessionName: 's-01', kind: 'sessions' as const, sessionNames: ['s-01', 'work'] };
    };
    // The read after the switch shows the switched session, so no second switch follows.
    const { heldRead, sessionNamesById } = await openLinkUpToItsPostSwitchRead({ readSessionName: 'work', setup });

    await act(async () => {
      listingGate.release();
    });
    await waitFor(() => {
      expect(screen.getByText('s-01 - beta')).toBeTruthy();
    });
    expect(sessionNamesById.get(PROFILE_B)).toBe('s-01');

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    expect(screen.getByText('work - beta')).toBeTruthy();
    expect(sessionNamesById.get(PROFILE_B)).toBe('work');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('says nothing when the switch of a superseded link was refused', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    // The switch is in flight when a newer link lands, and is refused after it.
    const switchGate = createGate();
    const switchAttempts = { count: 0 };
    sessionB.focusTmuxSession = async () => {
      switchAttempts.count += 1;
      await switchGate.promise;

      return false;
    };
    const { focusProps, rerender } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(switchAttempts.count).toBe(1);
    });

    const newerLink = toPress({ hostname: 'example.com', pid: '7' }, '1700000000001');
    await act(async () => {
      rerender(<TerminalScreen {...focusProps} focusLink={newerLink} />);
    });
    await act(async () => {
      switchGate.release();
    });
    await drainMicrotasks();

    expect(alertSpy).not.toHaveBeenCalled();
    expect(screen.getByText('example.com')).toBeTruthy();
  });

  it('waits for the terminal to settle before locating and switching, so no second attach is typed', async () => {
    // Timers only: promises keep running, so the link's own steps need no advancing.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      const alertSpy = spyOnAlert();
      const setup = createFocusSetup();
      const { sessionB } = setup;
      sessionB.tmuxLocateResult = toFoundByPid('work');
      // The client of the typed on-connect attach is not up for the first reads.
      const terminal = { isClientUp: false, reads: 0, typedAttaches: 0 };
      sessionB.readTmuxSessions = async () => {
        terminal.reads += 1;
        if (!terminal.isClientUp) {
          return null;
        }

        return {
          currentSessionName: sessionB.tmuxCurrentSessionName,
          kind: 'sessions' as const,
          sessionNames: ['s-01', 'work'],
        };
      };
      const focusTmuxSession = sessionB.focusTmuxSession;
      sessionB.focusTmuxSession = async (params) => {
        // As the real one does: with the client up it switches that client,
        // without one it has to type an attach.
        if (!terminal.isClientUp) {
          terminal.typedAttaches += 1;
        }
        const isFocused = await focusTmuxSession.call(sessionB, params);
        sessionB.tmuxCurrentSessionName = params.sessionName;

        return isFocused;
      };
      await renderFocusScreen({ focusLink: PID_LINK, setup });
      await waitFor(() => {
        expect(screen.getByText('beta')).toBeTruthy();
      });

      await emitState(sessionB, { status: 'connected' });
      await waitFor(() => {
        expect(terminal.reads).toBe(1);
      });
      expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);

      await advanceFocusTimers(constant.tmux.focusSettle.pollIntervalMs);
      await advanceFocusTimers(constant.tmux.focusSettle.pollIntervalMs);

      expect(terminal.reads).toBe(3);
      expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
      expect(sessionB.focusedTmuxSessions).toHaveLength(0);

      // The attach lands: the next read answers, and only then is the session looked for.
      terminal.isClientUp = true;
      await advanceFocusTimers(constant.tmux.focusSettle.pollIntervalMs);

      await waitFor(() => {
        expect(sessionB.focusedTmuxSessions).toEqual(['work']);
      });
      // Three unanswered reads, one before the switch and one after it.
      expect(terminal.reads).toBe(5);
      expect(terminal.typedAttaches).toBe(0);
      expect(sessionB.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: 4242 }]);
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops waiting for the terminal when a newer link lands, and reads no more', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      const alertSpy = spyOnAlert();
      const setup = createFocusSetup();
      const { sessionA, sessionB } = setup;
      sessionA.tmuxLocateResult = toFoundByPid('alpha work');
      // The terminal of instance beta never settles.
      const reads = { count: 0 };
      sessionB.readTmuxSessions = async () => {
        reads.count += 1;

        return null;
      };
      const { focusProps, rerender } = await renderFocusScreen({ focusLink: PID_LINK, setup });
      await waitFor(() => {
        expect(screen.getByText('beta')).toBeTruthy();
      });
      await emitState(sessionB, { status: 'connected' });
      await waitFor(() => {
        expect(reads.count).toBe(1);
      });

      const newerLink = toPress({ hostname: 'example.com', pid: '7' }, '1700000000001');
      await act(async () => {
        rerender(<TerminalScreen {...focusProps} focusLink={newerLink} />);
      });
      await waitFor(() => {
        expect(screen.getByText('example.com')).toBeTruthy();
      });
      const readsWhenSuperseded = reads.count;
      await advanceFocusTimers(constant.tmux.focusSettle.pollIntervalMs * 4);

      expect(reads.count).toBe(readsWhenSuperseded);
      expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
      await emitState(sessionA, { status: 'connected' });
      await waitFor(() => {
        expect(sessionA.focusedTmuxSessions).toEqual(['alpha work']);
      });
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back to one login-shell listing when the terminal never settles', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      const alertSpy = spyOnAlert();
      const setup = createFocusSetup();
      const { sessionB } = setup;
      sessionB.tmuxLocateResult = toFoundByPid('work');
      const reads = { count: 0 };
      sessionB.readTmuxSessions = async () => {
        reads.count += 1;

        return null;
      };
      // Every listing, the screen's own and each fallback, shows the previous session.
      const listings = { count: 0 };
      sessionB.listTmuxSessions = async () => {
        listings.count += 1;

        return { currentSessionName: 's-01', kind: 'sessions' as const, sessionNames: ['s-01', 'work'] };
      };
      await renderFocusScreen({ focusLink: PID_LINK, setup });
      await waitFor(() => {
        expect(screen.getByText('beta')).toBeTruthy();
      });
      await emitState(sessionB, { status: 'connected' });
      await waitFor(() => {
        expect(reads.count).toBe(1);
      });
      expect(sessionB.locateTmuxSessionCalls).toHaveLength(0);
      const settleTimeMs = constant.tmux.focusSettle.timeoutMs + constant.tmux.focusSettle.pollIntervalMs;

      // The deadline passes without one answer: a single listing decides, and it settles.
      await advanceFocusTimers(settleTimeMs);
      await waitFor(() => {
        expect(sessionB.focusedTmuxSessions).toEqual(['work']);
      });
      expect(listings.count).toBe(2);

      // After the switch the same: this time the listing shows the shell on the previous session.
      await advanceFocusTimers(settleTimeMs);
      await waitFor(() => {
        expect(sessionB.focusedTmuxSessions).toEqual(['work', 'work']);
      });
      expect(listings.count).toBe(3);
      expect(reads.count).toBe(66);
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('says nothing, and counts the session as shown, when neither read nor fallback listing settles', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      const alertSpy = spyOnAlert();
      const setup = createFocusSetup();
      const { sessionB } = setup;
      sessionB.tmuxLocateResult = toFoundByPid('work');
      sessionB.readTmuxSessions = async () => {
        return null;
      };
      const listings = { count: 0 };
      sessionB.listTmuxSessions = async () => {
        listings.count += 1;

        return {
          kind: 'error' as const,
          message: 'Could not list tmux sessions: tmux in a fresh login shell sees no server',
        };
      };
      await renderFocusScreen({ focusLink: PID_LINK, setup });
      await waitFor(() => {
        expect(screen.getByText('beta')).toBeTruthy();
      });
      await emitState(sessionB, { status: 'connected' });
      const settleTimeMs = constant.tmux.focusSettle.timeoutMs + constant.tmux.focusSettle.pollIntervalMs;

      // Nothing settles before the switch either: the switch is tried all the same.
      await advanceFocusTimers(settleTimeMs);
      await waitFor(() => {
        expect(sessionB.focusedTmuxSessions).toEqual(['work']);
      });
      expect(listings.count).toBe(2);
      await advanceFocusTimers(settleTimeMs);
      await waitFor(() => {
        expect(listings.count).toBe(3);
      });
      await advanceFocusTimers(0);

      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
      await waitFor(() => {
        expect(screen.getByText('work - beta')).toBeTruthy();
      });
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not switch again, or complain, when the top-bar Disconnect is used during the read', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    const { heldRead } = await openLinkUpToItsPostSwitchRead({ readSessionName: 's-01', setup });

    await fireEvent.press(screen.getByRole('button', { name: 'Disconnect' }));
    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[1]?.onPress?.();
    });
    await waitFor(() => {
      expect(sessionB.endedCount).toBe(1);
    });

    await act(async () => {
      heldRead.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    // Only the disconnect was asked about: no failed switch is reported.
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('does not make the session current when it was superseded while its first switch was in flight', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    sessionB.tmuxSessions = ['work', 'play'];
    const heldSwitch = holdSwitch(sessionB, 1);
    const { sessionNamesById } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(heldSwitch.attempts()).toBe(1);
    });

    // The user picks another session of the same instance meanwhile.
    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`));
    await waitFor(() => {
      expect(screen.getByText('play - beta')).toBeTruthy();
    });
    await act(async () => {
      heldSwitch.release();
    });
    await drainMicrotasks();

    // The switch's answer arrives, but a superseded link marks nothing.
    expect(sessionB.focusedTmuxSessions).toEqual(['work', 'play']);
    expect(screen.getByText('play - beta')).toBeTruthy();
    expect(sessionNamesById.get(PROFILE_B)).toBe('play');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does not make the session current when it was superseded while its second switch was in flight', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup();
    const { sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    sessionB.tmuxSessions = ['work', 'play'];
    // Every read shows the shell on the previous session, so a second switch follows the first.
    sessionB.readTmuxSessions = async () => {
      return { currentSessionName: 's-01', kind: 'sessions' as const, sessionNames: ['s-01', 'work'] };
    };
    const heldSwitch = holdSwitch(sessionB, 2);
    const { sessionNamesById } = await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(heldSwitch.attempts()).toBe(2);
      expect(screen.getByText('work - beta')).toBeTruthy();
    });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`tmux-session-row-${PROFILE_B}-play`));
    await waitFor(() => {
      expect(screen.getByText('play - beta')).toBeTruthy();
    });
    await act(async () => {
      heldSwitch.release();
    });
    await drainMicrotasks();

    expect(sessionB.focusedTmuxSessions).toEqual(['work', 'work', 'play']);
    expect(screen.getByText('play - beta')).toBeTruthy();
    expect(sessionNamesById.get(PROFILE_B)).toBe('play');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('keeps a link parked on its instance when another instance is disconnected from the drawer', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup({ sessionB: createFakeSession('error') });
    const { sessionA, sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    await renderFocusScreen({ focusLink: PID_LINK, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    // A background instance, connected and not the one the link is parked on.
    await emitState(sessionA, { status: 'connected' });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-menu-${PROFILE_ID}`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_ID}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-disconnect-${PROFILE_ID}`));
    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[1]?.onPress?.();
    });
    await waitFor(() => {
      expect(sessionA.endedCount).toBe(1);
    });

    // The parked link is still there: it completes when its own instance connects.
    await emitState(sessionB, { status: 'connecting' });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(sessionB.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: 4242 }]);
  });

  it('keeps a link parked on its instance when another instance is removed from the drawer', async () => {
    const alertSpy = spyOnAlert();
    const setup = createFocusSetup({ sessionB: createFakeSession('error') });
    const { sessionA, sessionB } = setup;
    sessionB.tmuxLocateResult = toFoundByPid('work');
    const removeProfile = jest.fn(async () => {
      return undefined;
    });
    await renderFocusScreen({ focusLink: PID_LINK, removeProfile, setup });
    await waitFor(() => {
      expect(screen.getByText('beta')).toBeTruthy();
    });
    await emitState(sessionA, { status: 'connected' });

    await fireEvent.press(screen.getByRole('button', { name: 'Instances' }));
    await waitFor(() => {
      expect(screen.getByTestId(`servers-drawer-menu-${PROFILE_ID}`)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId(`servers-drawer-menu-${PROFILE_ID}`));
    await fireEvent.press(screen.getByTestId(`servers-drawer-remove-${PROFILE_ID}`));
    await act(async () => {
      alertSpy.mock.calls[0]?.[2]?.[1]?.onPress?.();
    });
    await waitFor(() => {
      expect(removeProfile).toHaveBeenCalledWith({ id: PROFILE_ID });
      expect(sessionA.endedCount).toBe(1);
    });

    await emitState(sessionB, { status: 'connecting' });
    await emitState(sessionB, { status: 'connected' });
    await waitFor(() => {
      expect(sessionB.focusedTmuxSessions).toEqual(['work']);
    });
    expect(sessionB.locateTmuxSessionCalls).toEqual([{ cwd: '/home/milos/code/app', pid: 4242 }]);
  });
});
