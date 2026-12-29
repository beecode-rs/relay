import {
  JetBrainsMono_400Regular,
  JetBrainsMono_700Bold,
  useFonts,
} from '@expo-google-fonts/jetbrains-mono';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type { KeyboardEvent, TextLayoutEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { constant } from '@/constants/constant';
import { useOptionalTerminalPreference } from '@/components/terminal-preference-context';
import { terminalThemeUtil } from '@/components/theme/terminal-theme';
import type { TerminalThemeColors } from '@/components/theme/terminal-theme';
import { charMetrics } from '@/features/terminal/char-metrics';
import { ExtraKeysRow } from '@/features/terminal/extra-keys-row';
import { FloatingButton } from '@/features/terminal/floating-button';
import { focusLinkUtil } from '@/features/terminal/focus-link-util';
import type { FocusLink, FocusRequest } from '@/features/terminal/focus-link-util';
import { HiddenKeyboardInput } from '@/features/terminal/hidden-keyboard-input';
import type { TerminalInputRef, TerminalKeyboardBuffer } from '@/features/terminal/hidden-keyboard-input';
import { modifierInput } from '@/features/terminal/modifier-input';
import type { ArmedModifiers, TerminalModifierName } from '@/features/terminal/modifier-input';
import { ServersDrawer } from '@/features/terminal/servers-drawer';
import type { ServersDrawerServer } from '@/features/terminal/servers-drawer';
import { TerminalView } from '@/features/terminal/terminal-view';
import { usePinchFontSize } from '@/features/terminal/use-pinch-font-size';
import { useTerminalSelection } from '@/features/terminal/use-terminal-selection';
import { useTerminalSnapshot } from '@/features/terminal/use-terminal-snapshot';
import { useTmuxStatusPolling } from '@/features/terminal/use-tmux-status-polling';
import { useIsAppActive } from '@/hooks/use-is-app-active';
import { useTerminalTheme } from '@/hooks/use-terminal-theme';
import { serverConnectOptions } from '@/services/connection/connect-options';
import { serverHostnameStore as defaultHostnameStore } from '@/services/connection/server-hostname-store';
import type { ServerHostnameStore } from '@/services/connection/server-hostname-store';
import { serverLastSessionStore } from '@/services/connection/server-last-session-store';
import type { ServerLastSessionStore } from '@/services/connection/server-last-session-store';
import { mergeAcceptedHostKey } from '@/services/connection/server-profile';
import type { ServerProfile } from '@/services/connection/server-profile';
import { serverProfileStore } from '@/services/connection/server-profile-store';
import { activeServerStore as defaultActiveServerStore } from '@/services/connection/active-server-store';
import type { ActiveServerStore } from '@/services/connection/active-server-store';
import { shellHistoryUtil } from '@/services/ssh/shell-history-util';
import type { TerminalMousePosition } from '@/services/terminal/key-sequences';
import { terminalSessionRegistry } from '@/services/terminal/terminal-session-registry';
import type {
  TerminalSession,
  TerminalSessionState,
  TerminalSessionStatus,
  TmuxSessionListResult,
  TmuxSessionLocateResult,
  TmuxPrompt,
} from '@/services/terminal/terminal-session';
import { DEFAULT_TERMINAL_PREFERENCE } from '@/services/terminal/terminal-preference';
import type { FontSizeStepDirection } from '@/services/terminal/terminal-preference';
import { TerminalPreferenceService } from '@/services/terminal/terminal-preference-service';
import type { TmuxPaneDocument } from '@/services/terminal/tmux-pane-document';
import type { SshConnectOptions } from '@/services/terminal/ssh-terminal-types';

export type TerminalScreenSession = Pick<
  TerminalSession,
  | 'acceptHostKey'
  | 'captureTmuxPane'
  | 'clickCell'
  | 'cloneTmuxSession'
  | 'createTmuxSession'
  | 'currentState'
  | 'detachTmuxSession'
  | 'dismissTmuxPrompt'
  | 'end'
  | 'focusTmuxSession'
  | 'isApplicationCursorKeys'
  | 'isActiveFor'
  | 'isRemoteScrollEnabled'
  | 'isTmuxAttached'
  | 'killTmuxSession'
  | 'listRemoteDirectories'
  | 'listTmuxSessions'
  | 'locateTmuxSession'
  | 'pollTmuxSessionStatuses'
  | 'readTmuxSessionPath'
  | 'readTmuxSessions'
  | 'rejectHostKey'
  | 'renameTmuxSession'
  | 'resize'
  | 'scrollRows'
  | 'snapshot'
  | 'start'
  | 'status'
  | 'subscribe'
  | 'subscribeOutput'
  | 'verifyConnection'
  | 'write'
>;

export type TerminalScreenRegistryEntry = {
  profileId: string;
  connectOptions: SshConnectOptions;
  session: TerminalScreenSession;
};

export type TerminalScreenRegistry = {
  list(): TerminalScreenRegistryEntry[];
  find(profileId: string): TerminalScreenRegistryEntry | null;
  ensureStarted(params: {
    profileId: string;
    connectOptions: SshConnectOptions;
    shouldAttachTmux?: boolean;
  }): Promise<TerminalScreenRegistryEntry>;
  disconnect(profileId: string): void;
  subscribe(listener: () => void): () => void;
};

export type ConnectOptionsLoader = (params: { id: string }) => Promise<SshConnectOptions | null>;

export type TerminalScreenProfile = Pick<ServerProfile, 'host' | 'id' | 'label' | 'remotePath'>;

export type ServerProfileLister = () => Promise<TerminalScreenProfile[]>;

export type ServerProfileRemover = (params: { id: string }) => Promise<void>;

export type TerminalScreenProps = {
  registry?: TerminalScreenRegistry;
  loadConnectOptions?: ConnectOptionsLoader;
  listProfiles?: ServerProfileLister;
  removeProfile?: ServerProfileRemover;
  activeServerStore?: ActiveServerStore;
  persistAcceptedHostKey?: (hostKeyLine: string) => Promise<void>;
  lastSessionStore?: ServerLastSessionStore;
  focusLink?: FocusLink;
  hostnameStore?: ServerHostnameStore;
};

type TerminalAreaSize = { heightPx: number; widthPx: number };
type ProbeMetrics = { lineHeightPx: number; widthPx: number };

type TmuxListingState = {
  sessionNames: string[];
  currentSessionName: string | null;
  isLoading: boolean;
  error: string | null;
};

const KEYBOARD_REFOCUS_DELAY_MS = 100;

const EMPTY_TMUX_LISTING: TmuxListingState = {
  sessionNames: [],
  currentSessionName: null,
  isLoading: false,
  error: null,
};

const statusDotColorOf = (status: TerminalSessionState['status']): string => {
  if (status === 'connected') {
    return '#4caf50';
  }
  if (status === 'connecting') {
    return '#ffc107';
  }
  if (status === 'closed') {
    return '#9e9e9e';
  }
  return '#f44336';
};

const statusHeadlineOf = (state: TerminalSessionState): string => {
  if (state.status === 'connecting') {
    return 'Connecting…';
  }
  if (state.status === 'error') {
    return `Connection failed: ${state.error?.message ?? 'unknown error'}`;
  }
  if (state.status === 'host-key-unknown') {
    return 'Host key is unknown';
  }
  if (state.status === 'host-key-changed') {
    return 'Host key has changed';
  }
  return 'Disconnected';
};

const toServerDisplayNameOf = (options: Pick<SshConnectOptions, 'host' | 'label'>): string => {
  if (options.label === undefined || options.label === '' || options.label === options.host) {
    return options.host;
  }
  return options.label;
};

const topBarTitleOf = (options: SshConnectOptions, currentSessionName: string | null): string => {
  const serverName = toServerDisplayNameOf(options);
  if (currentSessionName === null) {
    return serverName;
  }
  return `${currentSessionName} - ${serverName}`;
};

const toDrawerServerStatus = (status: TerminalSessionState['status']): ServersDrawerServer['status'] => {
  if (
    status === 'connected' ||
    status === 'connecting' ||
    status === 'host-key-unknown' ||
    status === 'host-key-changed' ||
    status === 'error'
  ) {
    return status;
  }
  return 'connecting';
};

const defaultLoadConnectOptions: ConnectOptionsLoader = (params) => {
  return serverConnectOptions.build(params);
};

const defaultListProfiles: ServerProfileLister = async () => {
  return serverProfileStore.list();
};

const defaultRemoveProfile: ServerProfileRemover = (params) => {
  return serverProfileStore.remove(params);
};

const NO_FOCUS_LINK: FocusLink = { kind: 'none' };

type TmuxLocatedSession = Extract<TmuxSessionLocateResult, { kind: 'found' }>;

type FocusSessionSource = Pick<TerminalSession, 'status' | 'subscribe'>;

// How starting the instance of a focus link ended. A profile without a usable
// credential is told apart from a start that failed, since only the first is
// something the user can fix in the instance form.
type FocusEntryStart =
  | { entry: TerminalScreenRegistryEntry; kind: 'started' }
  | { kind: 'no-credentials' }
  | { kind: 'failed' };

// What became of switching to a located session: the shell shows it, the
// switch was refused, or a newer link or a drawer selection took over while
// this one was settling, so it stopped acting.
type FocusSwitch = 'focused' | 'refused' | 'superseded';

// A parked focus link is dropped, not completed, once its session is in one
// of these: a reconnect then runs on a new session, which the link never sees.
const FOCUS_LINK_END_STATUSES: readonly TerminalSessionStatus[] = ['closed', 'idle'];

// Parks the link until its session is connected, which resolves true. It
// parks through connecting, the host-key prompt and a failed connection: the
// user may repair that and press Reconnect, and landing on the session is
// then the completion of what the link asked for. The status at the start is
// read too, since a real start resolves once the connect attempt is over and
// a failed one has left the session in error before the park begins.
const parkFocusLinkUntilConnected = (params: { session: FocusSessionSource }): Promise<boolean> => {
  const { session } = params;
  const isEnded = FOCUS_LINK_END_STATUSES.includes(session.status);
  if (session.status === 'connected' || isEnded) {
    return Promise.resolve(session.status === 'connected');
  }
  return new Promise((resolve) => {
    const unsubscribe = session.subscribe((state) => {
      if (state.status === 'connected' || FOCUS_LINK_END_STATUSES.includes(state.status)) {
        unsubscribe();
        resolve(state.status === 'connected');
      }
    });
  });
};

// What waiting for the terminal to settle ended with: a listing of it,
// settled or not, or the run superseded meanwhile.
type FocusSettle = { kind: 'listing'; listed: TmuxSessionListResult } | { kind: 'superseded' };

// The pause between two reads of the terminal.
const pauseFocusPoll = (params: { delayMs: number }): Promise<void> => {
  const { delayMs } = params;

  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
};

const toSessionNotFoundMessage = (params: { cwd?: string; label: string; pid?: number }): string => {
  const { cwd, label, pid } = params;
  if (pid !== undefined) {
    return `No tmux session on ${label} holds process ${pid}. Showing the last session instead.`;
  }

  return `No tmux session on ${label} is in ${cwd ?? ''}. Showing the last session instead.`;
};

const toLocatedByFolderMessage = (params: { cwd: string; pid: number; sessionName: string }): string => {
  const { cwd, pid, sessionName } = params;

  return `No tmux session holds process ${pid}. Opening ${sessionName}, the most recent one in ${cwd}.`;
};

const toNoCredentialMessage = (params: { label: string }): string => {
  const { label } = params;

  return `The instance "${label}" has no password or key Relay can use. Edit the instance to set one.`;
};

const toSwitchFailedMessage = (params: { sessionName: string }): string => {
  const { sessionName } = params;

  return `Relay could not switch to ${sessionName}. Try again from the session list.`;
};

export const screenBottomInsetOf = (keyboardHeight: number, navigationBarInset: number, os: string): number => {
  if (os !== 'android') {
    return keyboardHeight;
  }
  return keyboardHeight + navigationBarInset;
};

type TerminalStatusViewProps = {
  onAcceptHostKey(): void;
  onEdit(): void;
  onRejectHostKey(): void;
  onReconnect(): void;
  state: TerminalSessionState;
};

function TerminalStatusView({ onAcceptHostKey, onEdit, onRejectHostKey, onReconnect, state }: TerminalStatusViewProps) {
  const { scheme } = useTerminalTheme();
  const styles = stylesByScheme[scheme];
  const isReconnectable = state.status === 'closed' || state.status === 'error';
  const hasPendingHostKey = state.pendingHostKey !== undefined;
  return (
    <View style={styles.statusContainer}>
      <Text style={styles.statusText}>{statusHeadlineOf(state)}</Text>
      {state.pendingHostKey !== undefined ? (
        <Text style={styles.statusDetail}>{state.pendingHostKey.fingerprint}</Text>
      ) : null}
      <View style={styles.statusActions}>
        {hasPendingHostKey ? (
          <>
            <Pressable accessibilityRole="button" onPress={onRejectHostKey} style={styles.statusButton}>
              <Text style={styles.statusButtonText}>Reject</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onAcceptHostKey}
              style={[styles.statusButton, styles.reconnectButton]}
            >
              <Text style={styles.statusButtonText}>Accept</Text>
            </Pressable>
          </>
        ) : null}
        {isReconnectable ? (
          <Pressable
            accessibilityRole="button"
            onPress={onReconnect}
            style={[styles.statusButton, styles.reconnectButton]}
          >
            <Text style={styles.statusButtonText}>Reconnect</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" onPress={onEdit} style={styles.statusButton}>
          <Text style={styles.statusButtonText}>Edit</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function TerminalScreen({
  registry = terminalSessionRegistry,
  loadConnectOptions = defaultLoadConnectOptions,
  listProfiles = defaultListProfiles,
  removeProfile = defaultRemoveProfile,
  activeServerStore = defaultActiveServerStore,
  persistAcceptedHostKey,
  lastSessionStore = serverLastSessionStore,
  focusLink = NO_FOCUS_LINK,
  hostnameStore = defaultHostnameStore,
}: TerminalScreenProps) {
  const { colors, scheme } = useTerminalTheme();
  const styles = stylesByScheme[scheme];
  const [isFontsLoaded] = useFonts({ JetBrainsMono_400Regular, JetBrainsMono_700Bold });
  const [hasCheckedProfile, setHasCheckedProfile] = useState(false);
  const [isSetupNeeded, setIsSetupNeeded] = useState(false);
  const [terminalTarget, setTerminalTarget] = useState<TerminalScreenRegistryEntry | null>(null);
  const [registryEntries, setRegistryEntries] = useState<TerminalScreenRegistryEntry[]>(() => {
    return registry.list();
  });
  const [savedProfiles, setSavedProfiles] = useState<TerminalScreenProfile[]>([]);
  const [sessionState, setSessionState] = useState<TerminalSessionState>(() => {
    return { status: 'idle' };
  });
  const [tmuxListings, setTmuxListings] = useState<Record<string, TmuxListingState>>({});
  const [armedModifiers, setArmedModifiers] = useState<ArmedModifiers>(() => []);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isScreenFocused, setIsScreenFocused] = useState(true);
  const isAppActive = useIsAppActive();
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const [keyboardInsetHeight, setKeyboardInsetHeight] = useState(0);
  const [availableSize, setAvailableSize] = useState<TerminalAreaSize | null>(null);
  const [probeMetrics, setProbeMetrics] = useState<ProbeMetrics | null>(null);
  const [followRequestCount, setFollowRequestCount] = useState(0);
  const [keyboardDraft, setKeyboardDraft] = useState('');
  const inputRef = useRef<TerminalInputRef | null>(null);
  const keyboardBufferRef = useRef<TerminalKeyboardBuffer | null>(null);
  const shownTmuxPromptRef = useRef<TmuxPrompt | null>(null);
  const safeAreaInsets = useSafeAreaInsets();
  const windowDimensions = useWindowDimensions();
  const isLandscape = windowDimensions.width > windowDimensions.height;

  const terminalPreference = useOptionalTerminalPreference();
  const preference = terminalPreference?.preference ?? DEFAULT_TERMINAL_PREFERENCE;
  const terminalPreferenceService = useMemo(() => {
    return new TerminalPreferenceService();
  }, []);
  const fontSize = terminalPreferenceService.resolveFontSizePx({ option: preference.fontSize });

  const keyboardInsetStyle = {
    paddingBottom: screenBottomInsetOf(keyboardInsetHeight, safeAreaInsets.bottom, Platform.OS),
  };

  // Outside full screen these keep the terminal off a camera cutout on a
  // screen edge in landscape. Full screen drops them along with the header
  // (which holds the top padding), so the terminal runs under the status
  // bar and the cutout; only the bottom padding stays, above the keyboard
  // and the navigation bar.
  const landscapeInsetStyle =
    isLandscape && !isFullscreen
      ? { paddingLeft: safeAreaInsets.left, paddingRight: safeAreaInsets.right }
      : undefined;

  const fontFamily = isFontsLoaded ? 'JetBrainsMono_400Regular' : 'monospace';
  const boldFontFamily = isFontsLoaded ? 'JetBrainsMono_700Bold' : 'monospace';
  const lineHeight = probeMetrics?.lineHeightPx ?? Math.round(fontSize * 1.3);

  // Kept in sync for the focus-resolution below, which must not depend on the
  // target itself: a stable callback keeps a drawer server switch from being
  // overridden by a re-resolve with the not-yet-saved previous selection.
  const terminalTargetRef = useRef<TerminalScreenRegistryEntry | null>(null);
  useEffect(() => {
    terminalTargetRef.current = terminalTarget;
  }, [terminalTarget]);

  // Read by a drawer connect once it settles: the user may have closed the
  // drawer while the connection was opening.
  const isDrawerOpenRef = useRef(false);
  useEffect(() => {
    isDrawerOpenRef.current = isDrawerOpen;
  }, [isDrawerOpen]);

  // The drawer lists every saved instance, connected or not, so the profile
  // list is reloaded whenever it can change: focus (add/edit/remove return)
  // and drawer open.
  const reloadProfiles = useCallback(async (): Promise<TerminalScreenProfile[]> => {
    const profiles = await listProfiles();
    setSavedProfiles(profiles);

    return profiles;
  }, [listProfiles]);

  // Resolve which instance the terminal should show: the remembered active
  // one, falling back to the first instance with loadable credentials. Runs on
  // mount and whenever the screen regains focus.
  const resolveActiveServer = useCallback(async () => {
    const storedId = await activeServerStore.find();
    // Selection unchanged: keep whatever the terminal currently shows, be it a
    // live session or a disconnected one waiting for a manual reconnect.
    const currentTarget = terminalTargetRef.current;
    if (storedId !== null && currentTarget !== null && currentTarget.profileId === storedId) {
      return;
    }
    const profiles = await reloadProfiles();
    const candidateIds = storedId !== null
      ? [
          storedId,
          ...profiles
            .map((profile) => {
              return profile.id;
            })
            .filter((id) => {
              return id !== storedId;
            }),
        ]
      : profiles.map((profile) => {
          return profile.id;
        });
    for (const candidateId of candidateIds) {
      const options = await loadConnectOptions({ id: candidateId });
      if (options === null) {
        continue;
      }
      const entry = await registry.ensureStarted({ profileId: candidateId, connectOptions: options });
      // A selection made while this connection was opening (a focus link, the
      // drawer) is kept: this restores the remembered instance, nothing more.
      if (terminalTargetRef.current !== currentTarget) {
        return;
      }
      setIsSetupNeeded(false);
      setHasCheckedProfile(true);
      setTerminalTarget(entry);
      return;
    }
    setTerminalTarget(null);
    setIsSetupNeeded(true);
    setHasCheckedProfile(true);
  }, [activeServerStore, loadConnectOptions, reloadProfiles, registry]);

  useFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      void resolveActiveServer();

      return () => {
        setIsScreenFocused(false);
      };
    }, [resolveActiveServer])
  );

  // Remember the active server so the next launch reopens it directly.
  useEffect(() => {
    if (terminalTarget === null) {
      return;
    }
    void activeServerStore.save({ id: terminalTarget.profileId });
  }, [terminalTarget, activeServerStore]);

  const activeSession = terminalTarget?.session ?? null;
  // The screen stays mounted under Settings and in the background; output that
  // arrives then only reaches the emulator and is drawn once on return.
  const snapshot = useTerminalSnapshot({ isVisible: isAppActive && isScreenFocused, session: activeSession });
  // Every connected server is polled, also while the drawer is closed: a job
  // that works and goes quiet then must still be seen working to be marked
  // finished.
  const { notifyUserInput, statusesByProfileId } = useTmuxStatusPolling({
    displayedProfileId: terminalTarget?.profileId ?? null,
    isAppActive,
    isDrawerOpen,
    registry,
  });

  // The active server's connection is gone (disconnect or remote close): show
  // the next connected server; otherwise keep the disconnected one so its
  // status view can offer a manual reconnect.
  useEffect(() => {
    const handleRegistryChange = () => {
      const entries = registry.list();
      setRegistryEntries(entries);
      if (terminalTarget === null) {
        return;
      }
      const isEntryAlive = entries.some((entry) => {
        return entry.profileId === terminalTarget.profileId;
      });
      if (isEntryAlive) {
        return;
      }
      const nextEntry = entries.find((entry) => {
        return entry.session.status === 'connected';
      });
      if (nextEntry !== undefined) {
        setTerminalTarget(nextEntry);
      }
    };
    return registry.subscribe(handleRegistryChange);
  }, [registry, terminalTarget]);

  // Reset the session state when the active session itself changes; later
  // state arrives through the subscription below.
  const [watchedSession, setWatchedSession] = useState<TerminalScreenSession | null>(null);
  if (watchedSession !== activeSession) {
    setWatchedSession(activeSession);
    setSessionState(activeSession?.currentState ?? { status: 'idle' });
  }

  useEffect(() => {
    if (activeSession === null) {
      return;
    }
    return activeSession.subscribe((state) => {
      setSessionState(state);
    });
  }, [activeSession]);

  useEffect(() => {
    const showSubscription = Keyboard.addListener('keyboardDidShow', (e: KeyboardEvent) => {
      setIsKeyboardVisible(true);
      setKeyboardInsetHeight(e.endCoordinates.height);
    });
    const hideSubscription = Keyboard.addListener('keyboardDidHide', () => {
      setIsKeyboardVisible(false);
      setKeyboardInsetHeight(0);
      // Holding focus without a visible IME blocks ScrollView touch dispatch on
      // Android, so release the hidden input whenever the keyboard closes.
      inputRef.current?.blur();
    });
    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, []);

  useEffect(() => {
    if (probeMetrics === null || availableSize === null || activeSession === null) {
      return;
    }
    const grid = charMetrics.gridSizeFromProbe({
      availableHeightPx: availableSize.heightPx,
      availableWidthPx: availableSize.widthPx,
      probeCharCount: constant.terminal.gridProbe.charCount,
      probeLineHeightPx: probeMetrics.lineHeightPx,
      probeWidthPx: probeMetrics.widthPx,
    });
    activeSession.resize({ cols: grid.cols, rows: grid.rows });
  }, [availableSize, probeMetrics, activeSession]);

  // Grid sizing must come from the surface that renders the rows - the outer
  // terminal area can report a taller first layout before sibling views settle,
  // which overstated the row count and cut the bottom rows off below the fold.
  const handleViewportLayout = (size: { heightPx: number; widthPx: number }) => {
    setAvailableSize(size);
  };

  const handleProbeTextLayout = (event: TextLayoutEvent) => {
    const line = event.nativeEvent.lines[0];
    if (line === undefined) {
      return;
    }
    setProbeMetrics({ lineHeightPx: line.height, widthPx: line.width });
  };

  const showKeyboard = () => {
    const input = inputRef.current;
    if (input === null) {
      return;
    }
    input.blur();
    setTimeout(() => {
      input.focus();
    }, KEYBOARD_REFOCUS_DELAY_MS);
  };

  const handleToggleKeyboard = () => {
    if (isKeyboardVisible) {
      Keyboard.dismiss();
      return;
    }
    showKeyboard();
  };

  // Full screen is for reading: the keyboard, the extra keys and the header
  // give way to the terminal, which then runs under the status bar and the
  // camera cutout. The floating button stays and is the way back.
  const handleToggleFullscreen = () => {
    if (!isFullscreen) {
      Keyboard.dismiss();
    }
    setIsFullscreen((previous) => {
      return !previous;
    });
  };

  // Each transition reads the latest state, so two quick taps cannot lose one.
  const handleModifierTap = (modifier: TerminalModifierName) => {
    setArmedModifiers((previous) => {
      return modifierInput.tap(previous, modifier);
    });
  };

  const handleModifierLongPress = (modifier: TerminalModifierName) => {
    setArmedModifiers((previous) => {
      return modifierInput.lock(previous, modifier);
    });
  };

  const handleModifierUsed = () => {
    setArmedModifiers((previous) => {
      return modifierInput.consume(previous);
    });
  };

  const handleWrite = (sequence: string) => {
    setFollowRequestCount((count) => {
      return count + 1;
    });
    activeSession?.write(sequence);
    notifyUserInput();
  };

  const handleExtraKeysWrite = (sequence: string) => {
    // Extra keys bypass the hidden input, so flush any compatibility-mode word
    // buffer first: typing `gi` then Tab must reach the terminal as `gi` + Tab.
    keyboardBufferRef.current?.flush();
    handleWrite(sequence);
  };

  const handleFontSizeStep = useCallback(
    (params: { direction: FontSizeStepDirection }) => {
      const nextFontSize = terminalPreferenceService.stepFontSize({
        direction: params.direction,
        option: preference.fontSize,
      });
      if (nextFontSize === preference.fontSize) {
        return;
      }
      void terminalPreference?.savePreference({ ...preference, fontSize: nextFontSize });
    },
    [preference, terminalPreference, terminalPreferenceService]
  );

  const pinchPanHandlers = usePinchFontSize({ onStep: handleFontSizeStep });

  const handleScrollRows = (params: { rows: number; x?: number; y?: number }) => {
    activeSession?.scrollRows({ rows: params.rows, x: params.x, y: params.y });
  };

  // A tap goes out as a click only to a host that tracks the mouse. That click
  // is input like a keystroke, so the status dots poll promptly for whatever
  // it triggers.
  const handleTap = (position: TerminalMousePosition) => {
    if (activeSession?.clickCell(position) === true) {
      notifyUserInput();
    }
  };

  // tmux repaints one window at a time, so the live screen never holds more
  // than a screenful; the selection runs over the pane and its history read
  // straight from tmux instead.
  const loadSelectionDocument = useCallback((): Promise<TmuxPaneDocument | null> => {
    if (activeSession?.isTmuxAttached !== true) {
      return Promise.resolve(null);
    }
    return activeSession.captureTmuxPane();
  }, [activeSession]);

  const terminalSelection = useTerminalSelection({
    loadDocument: loadSelectionDocument,
    onCopyText: async (text: string): Promise<void> => {
      await Clipboard.setStringAsync(text);
    },
    snapshot,
  });

  const isSelectionActive = terminalSelection.selection !== null;
  const selectionDocument = terminalSelection.document;

  // Selecting is a read-only gesture over the terminal, so drop the keyboard
  // for it no matter how the mode was entered - toolbar toggle or long-press.
  useEffect(() => {
    if (!isSelectionActive) {
      return;
    }
    Keyboard.dismiss();
  }, [isSelectionActive]);

  const charWidthPx =
    probeMetrics !== null ? probeMetrics.widthPx / constant.terminal.gridProbe.charCount : fontSize * 0.6;

  const handleSelectionToggle = useCallback(() => {
    if (terminalSelection.selection !== null) {
      terminalSelection.cancel();
      return;
    }
    setFollowRequestCount((count) => {
      return count + 1;
    });
    terminalSelection.startFromLastWord();
  }, [terminalSelection]);

  useEffect(() => {
    const tmuxPrompt = sessionState.tmuxPrompt;
    if (tmuxPrompt === undefined) {
      shownTmuxPromptRef.current = null;
      return;
    }
    if (shownTmuxPromptRef.current === tmuxPrompt) {
      return;
    }
    shownTmuxPromptRef.current = tmuxPrompt;
    const dismiss = () => {
      activeSession?.dismissTmuxPrompt();
    };
    const installCommand = tmuxPrompt.installCommand;
    if (installCommand === null) {
      Alert.alert(
        'tmux is not installed',
        'tmux keeps terminal sessions alive on the instance. Install it with this system package manager, then reconnect.',
        [{ onPress: dismiss, text: 'OK' }]
      );
      return;
    }
    Alert.alert(
      'tmux is not installed',
      `tmux keeps terminal sessions alive on the instance.\n\nInstall it now? This runs in the terminal and may ask for your password:\n${installCommand}`,
      [
        { onPress: dismiss, style: 'cancel', text: 'Not now' },
        {
          onPress: () => {
            // Write to the session that raised the prompt, even if the user
            // switched servers while the alert was open.
            setFollowRequestCount((count) => {
              return count + 1;
            });
            activeSession?.write(`${shellHistoryUtil.toHistorySafeLine({ line: installCommand })}\r`);
            dismiss();
          },
          text: 'Install',
        },
      ]
    );
  }, [activeSession, sessionState.tmuxPrompt]);

  const handleDisconnect = () => {
    if (terminalTarget === null) {
      return;
    }
    const profileId = terminalTarget.profileId;
    Alert.alert(
      'Disconnect',
      `Close the connection to ${terminalTarget.connectOptions.host}?`,
      [
        { style: 'cancel', text: 'Cancel' },
        {
          onPress: () => {
            supersedeFocusLinksOf({ profileId });
            registry.disconnect(profileId);
          },
          style: 'destructive',
          text: 'Disconnect',
        },
      ]
    );
  };

  const rememberLastTmuxSession = useCallback(
    (targetProfileId: string, sessionName: string | null) => {
      if (sessionName === null) {
        void lastSessionStore.clear({ id: targetProfileId });
        return;
      }
      void lastSessionStore.save({ id: targetProfileId, sessionName });
    },
    [lastSessionStore]
  );

  const applyTmuxListResult = useCallback(
    (targetProfileId: string, result: TmuxSessionListResult) => {
      setTmuxListings((previous) => {
        if (result.kind === 'error') {
          return {
            ...previous,
            [targetProfileId]: {
              ...(previous[targetProfileId] ?? EMPTY_TMUX_LISTING),
              sessionNames: [],
              currentSessionName: null,
              error: result.message,
            },
          };
        }
        return {
          ...previous,
          [targetProfileId]: {
            ...(previous[targetProfileId] ?? EMPTY_TMUX_LISTING),
            sessionNames: result.sessionNames,
            currentSessionName: result.currentSessionName,
            error: null,
          },
        };
      });
      if (result.kind === 'sessions' && result.sessionNames.length > 0) {
        rememberLastTmuxSession(targetProfileId, result.currentSessionName);
      }
    },
    [rememberLastTmuxSession]
  );

  const refreshTmuxListing = useCallback(
    async (targetProfileId: string): Promise<void> => {
      const entry = registry.find(targetProfileId);
      if (entry === null) {
        return;
      }
      setTmuxListings((previous) => {
        return {
          ...previous,
          [targetProfileId]: {
            ...(previous[targetProfileId] ?? EMPTY_TMUX_LISTING),
            isLoading: true,
          },
        };
      });
      await entry.session
        .listTmuxSessions()
        .then((result) => {
          applyTmuxListResult(targetProfileId, result);
        })
        .finally(() => {
          setTmuxListings((previous) => {
            const listing = previous[targetProfileId];
            if (listing === undefined) {
              return previous;
            }
            return { ...previous, [targetProfileId]: { ...listing, isLoading: false } };
          });
        });
    },
    [applyTmuxListResult, registry]
  );

  // tmux auto-attaches in the shell right after connect; refresh the active
  // listing once so the top bar shows the attached session name.
  useEffect(() => {
    if (sessionState.status !== 'connected' || terminalTarget === null || activeSession === null) {
      return;
    }
    void activeSession.listTmuxSessions().then((result) => {
      applyTmuxListResult(terminalTarget.profileId, result);
    });
  }, [applyTmuxListResult, terminalTarget, activeSession, sessionState.status]);

  // Session switches made inside tmux (prefix keys) are invisible to the app,
  // and killing the app from the app switcher always passes through the
  // background state first: re-list then so the remembered session matches
  // where the user actually was on the next launch.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState !== 'background') {
        return;
      }
      if (terminalTarget === null || activeSession === null || activeSession.status !== 'connected') {
        return;
      }
      void activeSession.readTmuxSessions().then((result) => {
        if (result !== null) {
          applyTmuxListResult(terminalTarget.profileId, result);
        }
      });
    });
    return () => {
      subscription.remove();
    };
  }, [applyTmuxListResult, terminalTarget, activeSession]);

  // A socket that died while the app was in the background stays silent until
  // the ssh keepalive gives up, up to a minute later, so every connection is
  // probed on return. iOS also passes through 'inactive' for Control Center
  // and the like; only a real background visit is worth a probe.
  const wasInBackgroundRef = useRef(false);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'background') {
        wasInBackgroundRef.current = true;
        return;
      }
      if (nextAppState !== 'active' || !wasInBackgroundRef.current) {
        return;
      }
      wasInBackgroundRef.current = false;
      // Dead sessions end in probe order. The displayed one goes last, so it
      // cannot fall back to a server that is about to be found dead as well.
      const displayedProfileId = terminalTargetRef.current?.profileId;
      const entries = registry.list();
      const backgroundEntries = entries.filter((entry) => {
        return entry.profileId !== displayedProfileId;
      });
      const displayedEntries = entries.filter((entry) => {
        return entry.profileId === displayedProfileId;
      });
      [...backgroundEntries, ...displayedEntries].forEach((entry) => {
        void entry.session.verifyConnection();
      });
    });
    return () => {
      subscription.remove();
    };
  }, [registry]);

  const handleOpenDrawer = () => {
    setIsDrawerOpen(true);
    void reloadProfiles();
    registry.list().forEach((entry) => {
      if (entry.session.status === 'connected') {
        void refreshTmuxListing(entry.profileId);
      }
    });
  };

  const handleDrawerRefreshServer = (targetProfileId: string) => {
    void refreshTmuxListing(targetProfileId);
  };

  const handleCloseDrawer = () => {
    setIsDrawerOpen(false);
  };

  const handleOpenSettings = () => {
    setIsDrawerOpen(false);
    router.navigate('/settings');
  };

  const handleOpenAbout = () => {
    setIsDrawerOpen(false);
    router.navigate('/about');
  };

  const handleAddServer = () => {
    setIsDrawerOpen(false);
    router.push('/connect');
  };

  const handleDrawerEditServer = (targetProfileId: string) => {
    setIsDrawerOpen(false);
    router.push({ params: { id: targetProfileId }, pathname: '/connect' });
  };

  // Selecting a connected instance shows its detached terminal: tmux is
  // detached to the raw shell. One that is not connected is only connected,
  // and the drawer stays open on its sessions for the user to pick one.
  const handleDrawerSelectServer = (targetProfileId: string) => {
    const entry = registry.find(targetProfileId);
    if (entry === null) {
      void connectServerFromDrawer(targetProfileId);
      return;
    }
    if (entry.session.status === 'connecting') {
      return;
    }
    selectServerEntry(entry);
  };

  // The terminal keeps showing what it showed until a session is picked. Only
  // a connection that needs the user (a host key to accept, a failure to
  // repair) takes over, since the terminal is where both are handled.
  const connectServerFromDrawer = async (targetProfileId: string): Promise<void> => {
    supersedeFocusLinksOf({ profileId: targetProfileId });
    const connectOptions = await loadConnectOptions({ id: targetProfileId });
    if (connectOptions === null) {
      const profile = savedProfiles.find((candidate) => {
        return candidate.id === targetProfileId;
      });
      Alert.alert(
        'Cannot connect',
        toNoCredentialMessage({ label: profile === undefined ? targetProfileId : toServerDisplayNameOf(profile) }),
        [{ text: 'OK' }]
      );
      return;
    }
    const entry = await registry
      .ensureStarted({ connectOptions, profileId: targetProfileId, shouldAttachTmux: false })
      .catch(() => {
        return null;
      });
    if (entry === null) {
      return;
    }
    switch (entry.session.status) {
      case 'connected': {
        await refreshTmuxListing(targetProfileId);
        // The terminal may still hold the closed connection of this very
        // instance; it moves on to the live one.
        if (terminalTargetRef.current?.profileId === targetProfileId) {
          setTerminalTarget(entry);
        }
        return;
      }
      case 'error':
      case 'host-key-changed':
      case 'host-key-unknown': {
        if (isDrawerOpenRef.current) {
          setIsDrawerOpen(false);
          setTerminalTarget(entry);
          supersedeFocusLinks();
        }
        return;
      }
      default: {
        return;
      }
    }
  };

  const selectServerEntry = (entry: TerminalScreenRegistryEntry) => {
    setIsDrawerOpen(false);
    setTerminalTarget(entry);
    setIsSetupNeeded(false);
    supersedeFocusLinks();
    // The instance row is the "machine" view: detach tmux and show the raw shell.
    void (async () => {
      const wasDetached = await entry.session.detachTmuxSession();
      if (!wasDetached) {
        return;
      }
      setTmuxListings((previous) => {
        const listing = previous[entry.profileId];
        if (listing === undefined) {
          return previous;
        }
        return { ...previous, [entry.profileId]: { ...listing, currentSessionName: null } };
      });
      rememberLastTmuxSession(entry.profileId, null);
    })();
  };

  const setCurrentTmuxSession = useCallback((targetProfileId: string, sessionName: string) => {
    setTmuxListings((previous) => {
      const listing = previous[targetProfileId];
      if (listing === undefined) {
        return previous;
      }
      return { ...previous, [targetProfileId]: { ...listing, currentSessionName: sessionName } };
    });
  }, []);

  const handleDrawerSelectSession = (targetProfileId: string, sessionName: string) => {
    setIsDrawerOpen(false);
    supersedeFocusLinks();
    const entry = registry.find(targetProfileId);
    if (entry === null) {
      return;
    }
    setTerminalTarget(entry);
    void entry.session.focusTmuxSession({ sessionName }).then((wasFocused) => {
      if (wasFocused) {
        setCurrentTmuxSession(targetProfileId, sessionName);
        rememberLastTmuxSession(targetProfileId, sessionName);
      }
    });
  };

  const handleDrawerDeleteSession = (targetProfileId: string, sessionName: string) => {
    const entry = registry.find(targetProfileId);
    if (entry === null) {
      return;
    }
    void entry.session.killTmuxSession({ sessionName }).then((wasKilled) => {
      if (wasKilled) {
        void refreshTmuxListing(targetProfileId);
      }
    });
  };

  const handleDrawerRenameSession = (
    targetProfileId: string,
    sessionName: string,
    nextSessionName: string
  ) => {
    const entry = registry.find(targetProfileId);
    if (entry === null) {
      return;
    }
    void entry.session.renameTmuxSession({ nextSessionName, sessionName }).then((wasRenamed) => {
      if (wasRenamed) {
        void refreshTmuxListing(targetProfileId);
      }
    });
  };

  const handleDrawerCloneSession = (
    targetProfileId: string,
    sessionName: string,
    nextSessionName: string,
    remotePath: string
  ) => {
    const entry = registry.find(targetProfileId);
    if (entry === null) {
      return;
    }
    const startPath = remotePath === '' ? undefined : remotePath;
    void entry.session.cloneTmuxSession({ nextSessionName, sessionName, startPath }).then((wasCloned) => {
      if (wasCloned) {
        void refreshTmuxListing(targetProfileId);
      }
    });
  };

  const handleDrawerCreateSession = (
    targetProfileId: string,
    sessionName: string,
    remotePath: string
  ) => {
    setIsDrawerOpen(false);
    supersedeFocusLinks();
    const entry = registry.find(targetProfileId);
    if (entry === null) {
      return;
    }
    setTerminalTarget(entry);
    void entry.session
      .createTmuxSession({ sessionName, startPath: remotePath })
      .then((wasCreated) => {
        if (!wasCreated) {
          return false;
        }
        return entry.session.focusTmuxSession({ sessionName });
      })
      .then((wasFocused) => {
        if (wasFocused) {
          setCurrentTmuxSession(targetProfileId, sessionName);
          rememberLastTmuxSession(targetProfileId, sessionName);
        }
      });
  };

  const handleDrawerDisconnectServer = (targetProfileId: string) => {
    if (terminalTarget !== null && targetProfileId === terminalTarget.profileId) {
      setIsDrawerOpen(false);
    }
    supersedeFocusLinksOf({ profileId: targetProfileId });
    registry.disconnect(targetProfileId);
  };

  // Removing an instance deletes the profile and its credentials; a live
  // connection is closed first, and when the active instance is removed the
  // terminal re-resolves to the next remaining one.
  const handleDrawerRemoveServer = (targetProfileId: string) => {
    const wasActive = terminalTarget !== null && targetProfileId === terminalTarget.profileId;
    if (wasActive) {
      setIsDrawerOpen(false);
    }
    supersedeFocusLinksOf({ profileId: targetProfileId });
    registry.disconnect(targetProfileId);
    void removeProfile({ id: targetProfileId })
      .then(async () => {
        const activeId = await activeServerStore.find();
        if (activeId === targetProfileId) {
          await activeServerStore.clear();
        }
        await reloadProfiles();
        if (wasActive) {
          await resolveActiveServer();
        }
      })
      .catch(() => {
        return;
      });
  };

  const openTmuxBrowseSession = useCallback(
    (targetProfileId: string) => {
      return Promise.resolve({
        listDirectories: (params: { path: string }) => {
          const entry = registry.find(targetProfileId);
          if (entry === null) {
            return Promise.resolve([]);
          }
          return entry.session.listRemoteDirectories({ path: params.path });
        },
        disconnect: () => {
          return;
        },
      });
    },
    [registry]
  );

  const readDrawerSessionPath = async (targetProfileId: string, sessionName: string): Promise<string | null> => {
    return (await registry.find(targetProfileId)?.session.readTmuxSessionPath({ sessionName })) ?? null;
  };

  const handleReconnect = () => {
    if (terminalTarget === null) {
      return;
    }
    const { profileId, connectOptions } = terminalTarget;
    // The old entry left the registry when it closed; ensureStarted re-adds it
    // (on a fresh session) and hands back the live entry.
    void registry
      .ensureStarted({ profileId, connectOptions })
      .then((entry) => {
        setTerminalTarget(entry);
      })
      .catch(() => {
        return;
      });
  };

  const handleEdit = () => {
    if (terminalTarget === null) {
      return;
    }
    router.push({ params: { id: terminalTarget.profileId }, pathname: '/connect' });
  };

  const persistAcceptedHostKeyToStore = async (hostKeyLine: string) => {
    if (terminalTarget === null) {
      return;
    }
    const profile = await serverProfileStore.findById({ id: terminalTarget.profileId });
    if (profile === null) {
      return;
    }
    await serverProfileStore.save({
      profile: {
        ...profile,
        acceptedHostKeys: mergeAcceptedHostKey(profile.acceptedHostKeys, hostKeyLine),
      },
    });
  };

  const handleAcceptHostKey = () => {
    const pendingHostKey = sessionState.pendingHostKey;
    if (pendingHostKey === undefined) {
      return;
    }
    void (persistAcceptedHostKey ?? persistAcceptedHostKeyToStore)(pendingHostKey.hostKeyLine);
    activeSession?.acceptHostKey();
  };

  const handleRejectHostKey = () => {
    activeSession?.rejectHostKey();
  };

  // A focus link (relay://?...) is handled once per arrival: its key names it
  // by its parameters, so neither a re-render that hands over the same link
  // nor the same link arriving again runs it a second time. Each arrival also
  // starts a new run, which drops whatever a previous link was still doing.
  const handledFocusLinkKeyRef = useRef<string | null>(null);
  const focusRunRef = useRef(0);
  // The instance the focus link in flight acts on. It stays set once that link
  // has ended: superseding a link that is gone changes nothing.
  const focusTargetProfileIdRef = useRef<string | null>(null);

  const isFocusRunCurrent = useCallback((params: { runId: number }): boolean => {
    const { runId } = params;

    return focusRunRef.current === runId;
  }, []);

  // Ends every focus link still acting. A new arrival calls it, and so does
  // anything the user picks in the drawer that changes what the terminal
  // shows: each of them says what the user wants now, and a link switching a
  // session after that would undo it. An unmount calls it too. Reconnect is
  // not among them: it is how a parked link completes.
  const supersedeFocusLinks = useCallback((): void => {
    focusRunRef.current += 1;
  }, []);

  // Ends the focus links only when `profileId` is the instance they act on.
  // Closing another instance from the drawer changes nothing the link waits
  // for, so a link parked on its own instance stays parked.
  const supersedeFocusLinksOf = (params: { profileId: string }): void => {
    const { profileId } = params;

    if (focusTargetProfileIdRef.current === profileId) {
      supersedeFocusLinks();
    }
  };

  // Waits for the terminal to settle. The on-connect attach is typed while the
  // interactive shell may still be running its rc, so a read that answers
  // null means no client is up yet: it is not an answer, and the terminal is
  // read again after the interval, at most until the timeout. Then one
  // login-shell listing, which waits out a shell startup, decides. The run is
  // checked before every read and after every wait, so a superseded link
  // reads no more and stops.
  const waitForSettledTerminal = useCallback(
    async (params: { entry: TerminalScreenRegistryEntry; runId: number }): Promise<FocusSettle> => {
      const { entry, runId } = params;
      const { pollIntervalMs, timeoutMs } = constant.tmux.focusSettle;
      const deadlineAtMs = Date.now() + timeoutMs;
      while (isFocusRunCurrent({ runId })) {
        const read = await entry.session.readTmuxSessions();
        if (!isFocusRunCurrent({ runId })) {
          return { kind: 'superseded' };
        }
        if (read !== null) {
          return { kind: 'listing', listed: read };
        }
        if (Date.now() >= deadlineAtMs) {
          break;
        }
        await pauseFocusPoll({ delayMs: pollIntervalMs });
      }
      if (!isFocusRunCurrent({ runId })) {
        return { kind: 'superseded' };
      }
      const listed = await entry.session.listTmuxSessions();
      if (!isFocusRunCurrent({ runId })) {
        return { kind: 'superseded' };
      }

      return { kind: 'listing', listed };
    },
    [isFocusRunCurrent]
  );

  // Points the terminal at an entry chosen outside the drawer, as a drawer
  // selection does: the drawer closes. The target ref is written at once, so
  // a launch resolution still opening the remembered instance sees the
  // choice and keeps it.
  const selectTerminalEntry = useCallback(
    (params: { entry: TerminalScreenRegistryEntry }): void => {
      const { entry } = params;

      terminalTargetRef.current = entry;
      setTerminalTarget(entry);
      setIsDrawerOpen(false);
      setIsSetupNeeded(false);
      setHasCheckedProfile(true);
    },
    []
  );

  const fetchHostnamesById = useCallback(
    async (params: { profiles: TerminalScreenProfile[] }): Promise<Map<string, string>> => {
      const { profiles } = params;
      const entries = await Promise.all(
        profiles.map(async (profile): Promise<[string, string | null]> => {
          return [profile.id, await hostnameStore.find({ id: profile.id })];
        })
      );

      return new Map(
        entries.filter((entry): entry is [string, string] => {
          return entry[1] !== null;
        })
      );
    },
    [hostnameStore]
  );

  // The link wants tmux attached, unlike the drawer's instance row, so that
  // the focus which follows can switch this shell's client. An instance whose
  // connection failed earlier is started once more, the way Reconnect starts
  // it through ensureStarted; any other running instance is taken as it is.
  // As with the drawer, an instance that cannot be started is left alone; one
  // without a usable credential is reported, since the link named it.
  const startFocusEntry = useCallback(
    async (params: { profileId: string }): Promise<FocusEntryStart> => {
      const { profileId } = params;
      const runningEntry = registry.find(profileId);
      if (runningEntry !== null && runningEntry.session.status !== 'error') {
        return { entry: runningEntry, kind: 'started' };
      }
      try {
        const connectOptions = await loadConnectOptions({ id: profileId });
        if (connectOptions === null) {
          return { kind: 'no-credentials' };
        }
        const entry = await registry.ensureStarted({ connectOptions, profileId, shouldAttachTmux: true });

        return { entry, kind: 'started' };
      } catch {
        return { kind: 'failed' };
      }
    },
    [loadConnectOptions, registry]
  );

  // A switched session becomes the current and the remembered one, as it does
  // after a session pick in the drawer.
  const markTmuxSessionCurrent = useCallback(
    (params: { profileId: string; sessionName: string }): void => {
      const { profileId, sessionName } = params;

      setCurrentTmuxSession(profileId, sessionName);
      rememberLastTmuxSession(profileId, sessionName);
    },
    [rememberLastTmuxSession, setCurrentTmuxSession]
  );

  // Switches to the session and marks it current. For a connection the link
  // opened, the terminal is read once the switch was made: the on-connect
  // attach is typed into the shell, so on a loaded machine it can land after
  // the switch and put the shell back on the previous session. Only a listing
  // that settled decides; a second switch corrects that, and marks the session
  // once more since the screen's own on-connect listing may have landed stale
  // meanwhile. Every step is awaited, so the run is checked after each one: a
  // newer link or a drawer selection in such a window owns the terminal, and
  // a superseded link neither switches nor marks.
  const focusAndSettleSession = useCallback(
    async (params: {
      entry: TerminalScreenRegistryEntry;
      isConnectionSettled: boolean;
      runId: number;
      sessionName: string;
    }): Promise<FocusSwitch> => {
      const { entry, isConnectionSettled, runId, sessionName } = params;
      const isFocused = await entry.session.focusTmuxSession({ sessionName });
      if (!isFocusRunCurrent({ runId })) {
        return 'superseded';
      }
      if (!isFocused) {
        return 'refused';
      }
      markTmuxSessionCurrent({ profileId: entry.profileId, sessionName });
      if (isConnectionSettled) {
        return 'focused';
      }
      const settle = await waitForSettledTerminal({ entry, runId });
      if (settle.kind === 'superseded') {
        return 'superseded';
      }
      // Only a listing with a client shows another session. One that failed,
      // or names none, says nothing about the switch: the session counts as
      // shown, and there is nothing to tell.
      if (!focusLinkUtil.isFocusOverridden({ listed: settle.listed, sessionName })) {
        markTmuxSessionCurrent({ profileId: entry.profileId, sessionName });

        return 'focused';
      }
      const isFocusedAgain = await entry.session.focusTmuxSession({ sessionName });
      if (!isFocusRunCurrent({ runId })) {
        return 'superseded';
      }
      if (!isFocusedAgain) {
        return 'refused';
      }
      markTmuxSessionCurrent({ profileId: entry.profileId, sessionName });

      return 'focused';
    },
    [isFocusRunCurrent, markTmuxSessionCurrent, waitForSettledTerminal]
  );

  // The outcome of a located session: focused, or the user told that the
  // switch was refused, which happens when the typed attach meets a foreground
  // program or the exec fails. A link superseded meanwhile comes back as
  // superseded, and says nothing.
  const focusFoundSession = useCallback(
    async (params: {
      entry: TerminalScreenRegistryEntry;
      isConnectionSettled: boolean;
      runId: number;
      sessionName: string;
    }): Promise<void> => {
      const { entry, isConnectionSettled, runId, sessionName } = params;
      const focusSwitch = await focusAndSettleSession({ entry, isConnectionSettled, runId, sessionName });
      if (focusSwitch === 'refused') {
        Alert.alert('Could not switch session', toSwitchFailedMessage({ sessionName }), [{ text: 'OK' }]);
      }
    },
    [focusAndSettleSession]
  );

  const focusLocatedSession = useCallback(
    async (params: {
      entry: TerminalScreenRegistryEntry;
      isConnectionSettled: boolean;
      located: TmuxLocatedSession;
      request: FocusRequest;
      runId: number;
    }): Promise<void> => {
      const { entry, isConnectionSettled, located, request, runId } = params;
      // A pid that only the folder fallback placed is a guess, so it is said
      // before the session opens. A link without a pid uses the folder as its
      // locator and opens silently.
      if (request.pid !== undefined && located.matchedBy === 'cwd') {
        Alert.alert(
          'Located by folder',
          toLocatedByFolderMessage({ cwd: request.cwd ?? '', pid: request.pid, sessionName: located.sessionName }),
          [
            {
              onPress: () => {
                // Said before the session opens, so the user may have moved
                // on meanwhile: a newer link or a drawer selection owns the
                // terminal, and this one must not switch.
                if (!isFocusRunCurrent({ runId })) {
                  return;
                }
                void focusFoundSession({ entry, isConnectionSettled, runId, sessionName: located.sessionName }).catch(() => {
                  return undefined;
                });
              },
              text: 'OK',
            },
          ],
          { cancelable: false }
        );
        return;
      }
      await focusFoundSession({ entry, isConnectionSettled, runId, sessionName: located.sessionName });
    },
    [focusFoundSession, isFocusRunCurrent]
  );

  const focusRequestedSession = useCallback(
    async (params: {
      entry: TerminalScreenRegistryEntry;
      isConnectionSettled: boolean;
      request: FocusRequest;
      runId: number;
    }): Promise<void> => {
      const { entry, isConnectionSettled, request, runId } = params;
      // A link that names only the machine opens its instance and stops:
      // there is no session to look for.
      if (request.pid === undefined && request.cwd === undefined) {
        return;
      }
      // The terminal settles first, whatever the age of the connection: an
      // instance that connected a moment ago is still typing its on-connect
      // attach. The switch then meets a client that is up and switches it,
      // instead of typing a second attach into the pane. Nothing settled by
      // the timeout: the switch is tried all the same.
      const settle = await waitForSettledTerminal({ entry, runId });
      if (settle.kind === 'superseded') {
        return;
      }
      const located = await entry.session.locateTmuxSession({ cwd: request.cwd, pid: request.pid });
      if (!isFocusRunCurrent({ runId })) {
        return;
      }
      switch (located.kind) {
        case 'found': {
          await focusLocatedSession({ entry, isConnectionSettled, located, request, runId });
          return;
        }
        case 'not-found': {
          // The instance stays on the session it attached to on connect.
          Alert.alert(
            'Session not found',
            toSessionNotFoundMessage({
              cwd: request.cwd,
              label: toServerDisplayNameOf(entry.connectOptions),
              pid: request.pid,
            })
          );
          return;
        }
        default: {
          // The lookup itself failed: said with its message. The instance
          // stays open, on whatever session it attached to.
          Alert.alert('Could not locate the session', located.message, [{ text: 'OK' }]);
          return;
        }
      }
    },
    [focusLocatedSession, isFocusRunCurrent, waitForSettledTerminal]
  );

  const runFocusRequest = useCallback(
    async (params: { request: FocusRequest; runId: number }): Promise<void> => {
      const { request, runId } = params;
      const [activeProfileId, profiles] = await Promise.all([activeServerStore.find(), listProfiles()]);
      const hostnamesById = await fetchHostnamesById({ profiles });
      if (!isFocusRunCurrent({ runId })) {
        return;
      }
      const profile = focusLinkUtil.toMatchedProfile({
        activeProfileId,
        hostnamesById,
        hostname: request.hostname,
        profiles,
      });
      if (profile === null) {
        Alert.alert(
          `No instance for "${request.hostname}"`,
          `Open that machine as an instance once so Relay learns its name, or rename an instance to "${request.hostname}".`
        );
        return;
      }
      focusTargetProfileIdRef.current = profile.id;
      const runningEntry = registry.find(profile.id);
      // Only a connection that was live before this link has its on-connect
      // attach long settled; one this link opens or restarts has not.
      const isConnectionSettled = runningEntry !== null && runningEntry.session.status === 'connected';
      const start = await startFocusEntry({ profileId: profile.id });
      if (!isFocusRunCurrent({ runId })) {
        return;
      }
      switch (start.kind) {
        case 'no-credentials': {
          Alert.alert(
            'Cannot connect',
            toNoCredentialMessage({ label: toServerDisplayNameOf({ host: profile.host, label: profile.label }) }),
            [{ text: 'OK' }]
          );
          return;
        }
        case 'failed': {
          return;
        }
      }
      const { entry } = start;
      selectTerminalEntry({ entry });
      const isConnected = await parkFocusLinkUntilConnected({ session: entry.session });
      if (!isConnected || !isFocusRunCurrent({ runId })) {
        return;
      }
      await focusRequestedSession({ entry, isConnectionSettled, request, runId });
    },
    [
      activeServerStore,
      fetchHostnamesById,
      focusRequestedSession,
      isFocusRunCurrent,
      listProfiles,
      registry,
      selectTerminalEntry,
      startFocusEntry,
    ]
  );

  useEffect(() => {
    if (focusLink.kind === 'none' || handledFocusLinkKeyRef.current === focusLink.key) {
      return;
    }
    handledFocusLinkKeyRef.current = focusLink.key;
    if (focusLink.kind === 'invalid') {
      Alert.alert('Invalid link', 'This Relay link is incomplete.');
      return;
    }
    focusRunRef.current += 1;
    void runFocusRequest({ request: focusLink.request, runId: focusRunRef.current }).catch(() => {
      return undefined;
    });
  }, [focusLink, runFocusRequest]);

  // A screen that unmounts takes its pending link with it.
  useEffect(() => {
    return () => {
      supersedeFocusLinks();
    };
  }, [supersedeFocusLinks]);

  if (!hasCheckedProfile) {
    return null;
  }

  if (isSetupNeeded) {
    return (
      <View style={[styles.screen, styles.setupScreen, { paddingTop: safeAreaInsets.top }]} testID="terminal-setup">
        <Text style={styles.statusText}>No instances configured</Text>
        <Text style={styles.setupHint}>Add an instance to start an SSH terminal session.</Text>
        <Pressable
          accessibilityLabel="Add instance"
          accessibilityRole="button"
          onPress={() => {
            router.push('/connect');
          }}
          style={[styles.statusButton, styles.reconnectButton]}
          testID="terminal-setup-add-server"
        >
          <Text style={styles.statusButtonText}>Add instance</Text>
        </Pressable>
      </View>
    );
  }

  const isTerminalActive = sessionState.status === 'connected';
  // The drawer's first level is every saved instance; registry entries without
  // a saved profile (removed elsewhere) keep their row while the connection lives.
  const drawerProfileById = new Map<string, TerminalScreenProfile>(
    savedProfiles.map((profile) => {
      return [profile.id, profile];
    })
  );
  registryEntries.forEach((entry) => {
    if (!drawerProfileById.has(entry.profileId)) {
      drawerProfileById.set(entry.profileId, {
        host: entry.connectOptions.host,
        id: entry.profileId,
        label: toServerDisplayNameOf(entry.connectOptions),
        remotePath: entry.connectOptions.remotePath,
      });
    }
  });
  const drawerServers: ServersDrawerServer[] = [...drawerProfileById.values()].map((profile) => {
    const entry = registryEntries.find((candidate) => {
      return candidate.profileId === profile.id;
    });
    const listing = tmuxListings[profile.id] ?? EMPTY_TMUX_LISTING;
    return {
      profileId: profile.id,
      displayName: profile.label === '' ? profile.host : profile.label,
      status:
        entry === undefined
          ? 'disconnected'
          : toDrawerServerStatus(entry.session.currentState.status),
      sessionNames: listing.sessionNames,
      currentSessionName: listing.currentSessionName,
      defaultPath: profile.remotePath ?? '',
      isLoading: listing.isLoading,
      listError: listing.error,
      sessionStatuses: statusesByProfileId[profile.id],
    };
  });

  return (
    <View style={[styles.screen, keyboardInsetStyle, landscapeInsetStyle]} testID="terminal-screen">
      {!isFullscreen && (
        <View style={[styles.topBar, { paddingTop: safeAreaInsets.top }]}>
          <Pressable
            accessibilityLabel="Instances"
            accessibilityRole="button"
            onPress={handleOpenDrawer}
            style={styles.menuButton}
          >
            <MaterialCommunityIcons color={colors.foreground} name="menu" size={24} />
          </Pressable>
          <View style={[styles.statusDot, { backgroundColor: statusDotColorOf(sessionState.status) }]} />
          <Text numberOfLines={1} style={styles.hostText}>
            {terminalTarget === null
              ? ''
              : topBarTitleOf(
                  terminalTarget.connectOptions,
                  tmuxListings[terminalTarget.profileId]?.currentSessionName ?? null
                )}
          </Text>
          <Pressable
            accessibilityLabel="Disconnect"
            accessibilityRole="button"
            onPress={handleDisconnect}
            style={styles.disconnectButton}
          >
            <Text style={styles.disconnectText}>X</Text>
          </Pressable>
        </View>
      )}
      <View style={[styles.content, isLandscape && styles.contentLandscape]} testID="terminal-content">
        <View style={styles.terminalArea} testID="terminal-area" {...pinchPanHandlers}>
          {isTerminalActive ? (
            <TerminalView
              boldFontFamily={boldFontFamily}
              charWidthPx={charWidthPx}
              composedText={keyboardDraft === '' ? null : keyboardDraft}
              onSurfaceLayout={handleViewportLayout}
              onTap={handleTap}
              followRequestCount={followRequestCount}
              fontFamily={fontFamily}
              fontSize={fontSize}
              isCursorVisible
              isRemoteScrollEnabled={
                selectionDocument === null && (activeSession?.isRemoteScrollEnabled ?? false)
              }
              lineHeight={lineHeight}
              onScrollRows={handleScrollRows}
              onSelectionLongPress={terminalSelection.startAtPosition}
              onSelectionMarkerSwitch={terminalSelection.switchActiveMarker}
              onSelectionMove={terminalSelection.moveActiveMarkerTo}
              pinnedTopLine={selectionDocument?.screenTopLine}
              selection={terminalSelection.selection}
              selectionMoveMode={
                preference.isSelectionFollowFingerEnabled ? 'follow' : 'relative'
              }
              snapshot={selectionDocument?.snapshot ?? snapshot}
            />
          ) : (
            <TerminalStatusView
              onAcceptHostKey={handleAcceptHostKey}
              onEdit={handleEdit}
              onRejectHostKey={handleRejectHostKey}
              onReconnect={handleReconnect}
              state={sessionState}
            />
          )}
          <Text
            allowFontScaling={false}
            key={`${fontFamily}-${fontSize}`}
            onTextLayout={handleProbeTextLayout}
            style={[styles.probe, { fontFamily, fontSize }]}
            testID="terminal-probe"
          >
            {constant.terminal.gridProbe.text}
          </Text>
          {preference.isFloatingButtonEnabled && (
            <FloatingButton
              isFullscreen={isFullscreen}
              onToggle={handleToggleFullscreen}
              opacityPercent={preference.floatingButtonOpacityPercent}
            />
          )}
        </View>
        {!isFullscreen && (
          <ExtraKeysRow
            armedModifiers={armedModifiers}
            isSelectionAcceptable={terminalSelection.isAcceptable}
            isApplicationCursorMode={activeSession?.isApplicationCursorKeys ?? false}
            isConnected={isTerminalActive}
            isKeyboardVisible={isKeyboardVisible}
            isLandscape={isLandscape}
            onModifierLongPress={handleModifierLongPress}
            onModifierTap={handleModifierTap}
            onModifierUsed={handleModifierUsed}
            onSelectionAccept={terminalSelection.accept}
            onSelectionMarkerTap={terminalSelection.setActiveMarker}
            onSelectionToggle={handleSelectionToggle}
            onToggleKeyboard={handleToggleKeyboard}
            onWrite={handleExtraKeysWrite}
            selection={terminalSelection.selection}
          />
        )}
      </View>
      <HiddenKeyboardInput
        armedModifiers={armedModifiers}
        bufferRef={keyboardBufferRef}
        inputRef={inputRef}
        isKeyboardCompatibilityEnabled={preference.isKeyboardCompatibilityEnabled}
        onDraftChange={setKeyboardDraft}
        onModifierUsed={handleModifierUsed}
        onWrite={handleWrite}
      />
      <ServersDrawer
        currentProfileId={terminalTarget?.profileId ?? null}
        isOpen={isDrawerOpen}
        onClose={handleCloseDrawer}
        onAddServer={handleAddServer}
        onCloneSession={handleDrawerCloneSession}
        onCreateSession={handleDrawerCreateSession}
        onDeleteSession={handleDrawerDeleteSession}
        onDisconnectServer={handleDrawerDisconnectServer}
        onEditServer={handleDrawerEditServer}
        onOpenAbout={handleOpenAbout}
        onOpenSettings={handleOpenSettings}
        onRefreshServer={handleDrawerRefreshServer}
        onRemoveServer={handleDrawerRemoveServer}
        onRenameSession={handleDrawerRenameSession}
        onSelectServer={handleDrawerSelectServer}
        onSelectSession={handleDrawerSelectSession}
        openBrowseSession={openTmuxBrowseSession}
        readSessionPath={readDrawerSessionPath}
        servers={drawerServers}
      />
    </View>
  );
}

const createStyles = (colors: TerminalThemeColors) => {
  return StyleSheet.create({
    screen: {
      backgroundColor: colors.background,
      flex: 1,
    },
    topBar: {
      alignItems: 'center',
      backgroundColor: colors.barBackground,
      flexDirection: 'row',
      gap: 8,
      minHeight: 40,
      paddingHorizontal: 12,
    },
    menuButton: {
      paddingVertical: 6,
    },
    statusDot: {
      borderRadius: 5,
      height: 10,
      width: 10,
    },
    hostText: {
      color: colors.foreground,
      flex: 1,
      fontFamily: 'monospace',
      fontSize: 13,
    },
    disconnectButton: {
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    disconnectText: {
      color: colors.foreground,
      fontSize: 15,
      fontWeight: '700',
    },
    content: {
      flex: 1,
    },
    contentLandscape: {
      flexDirection: 'row',
    },
    terminalArea: {
      flex: 1,
    },
    probe: {
      left: 0,
      opacity: 0,
      position: 'absolute',
      top: 0,
    },
    statusContainer: {
      alignItems: 'center',
      flex: 1,
      justifyContent: 'center',
      padding: 24,
    },
    setupScreen: {
      alignItems: 'center',
      flex: 1,
      justifyContent: 'center',
      padding: 24,
    },
    setupHint: {
      color: colors.muted,
      fontSize: 13,
      marginTop: 8,
      textAlign: 'center',
    },
    statusText: {
      color: colors.foreground,
      fontSize: 15,
      textAlign: 'center',
    },
    statusDetail: {
      color: colors.muted,
      fontFamily: 'monospace',
      fontSize: 12,
      marginTop: 8,
      textAlign: 'center',
    },
    statusActions: {
      flexDirection: 'row',
      gap: 12,
      marginTop: 16,
    },
    statusButton: {
      borderColor: colors.foreground,
      borderRadius: 8,
      borderWidth: 1,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    reconnectButton: {
      borderWidth: 2,
    },
    statusButtonText: {
      color: colors.foreground,
      fontSize: 14,
    },
  });
};

const stylesByScheme = terminalThemeUtil.createStylesByScheme(createStyles);
