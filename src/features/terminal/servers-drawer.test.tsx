import { act, fireEvent, render } from '@testing-library/react-native';
import type { RenderResult } from '@testing-library/react-native';
import { Alert, ScrollView, StyleSheet } from 'react-native';

import { appInfo } from '@/constants/app';
import { ServersDrawer } from '@/features/terminal/servers-drawer';
import type { ServersDrawerProps, ServersDrawerServer } from '@/features/terminal/servers-drawer';

jest.mock('react-native-safe-area-context', () => {
  return {
    useSafeAreaInsets: () => {
      return { bottom: 0, left: 0, right: 0, top: 0 };
    },
  };
});

const SERVER_A: ServersDrawerServer = {
  profileId: 'profile-a',
  displayName: 'alpha',
  status: 'connected',
  sessionNames: ['work', 'play'],
  currentSessionName: 'work',
  defaultPath: '/srv/app',
  isLoading: false,
  listError: null,
};

const SERVER_B: ServersDrawerServer = {
  profileId: 'profile-b',
  displayName: 'beta',
  status: 'connected',
  sessionNames: ['solo'],
  currentSessionName: null,
  defaultPath: '/opt/data',
  isLoading: false,
  listError: null,
};

const SERVER_C: ServersDrawerServer = {
  profileId: 'profile-c',
  displayName: 'gamma',
  status: 'disconnected',
  sessionNames: [],
  currentSessionName: null,
  defaultPath: '/var/www',
  isLoading: false,
  listError: null,
};

const createProps = (overrides: Partial<ServersDrawerProps> = {}): ServersDrawerProps => {
  return {
    isOpen: true,
    servers: [SERVER_A, SERVER_B, SERVER_C],
    currentProfileId: 'profile-a',
    onClose: jest.fn(),
    onAddServer: jest.fn(),
    onOpenSettings: jest.fn(),
    onOpenAbout: jest.fn(),
    onSelectServer: jest.fn(),
    onSelectSession: jest.fn(),
    onCreateSession: jest.fn(),
    onRenameSession: jest.fn(),
    onCloneSession: jest.fn(),
    onDeleteSession: jest.fn(),
    onDisconnectServer: jest.fn(),
    onRefreshServer: jest.fn(),
    onEditServer: jest.fn(),
    onRemoveServer: jest.fn(),
    ...overrides,
  };
};

const openServerMenu = async (props: ServersDrawerProps, profileId: string) => {
  const renderResult = await render(<ServersDrawer {...props} />);
  await fireEvent.press(renderResult.getByTestId(`servers-drawer-menu-${profileId}`));

  return renderResult;
};

const openSessionMenu = async (
  props: ServersDrawerProps,
  profileId: string,
  sessionName: string
) => {
  const renderResult = await render(<ServersDrawer {...props} />);
  await fireEvent.press(renderResult.getByTestId(`servers-drawer-session-menu-${profileId}-${sessionName}`));

  return renderResult;
};

const layoutEvent = (height: number, top: number) => {
  return { nativeEvent: { layout: { height, width: 288, x: 0, y: top } } };
};

type LaidOutRect = { height: number; testID: string; top: number };

type ListLayout = { contentHeight: number; rects: LaidOutRect[] };

type ListFrame = { contentHeight: number; viewportHeight: number };

// Reports the ScrollView's viewport and content size, the way native layout
// does.
const reportListFrame = async (view: RenderResult, frame: ListFrame) => {
  const list = view.getByTestId('servers-drawer-list');
  await fireEvent(list, 'layout', layoutEvent(frame.viewportHeight, 0));
  await act(async () => {
    list.props.onContentSizeChange(288, frame.contentHeight);
  });
};

// Reports every group, body and row with its top inside its parent.
const layoutRects = async (view: RenderResult, rects: LaidOutRect[]) => {
  for (const rect of rects) {
    await fireEvent(view.getByTestId(rect.testID), 'layout', layoutEvent(rect.height, rect.top));
  }
};

// Reports the whole open list the way native layout does, all at once.
const layoutOpenedList = async (view: RenderResult, params: ListLayout & ListFrame) => {
  await reportListFrame(view, params);
  await layoutRects(view, params.rects);
};

const toSessionNames = (count: number): string[] => {
  return Array.from({ length: count }, (_, index) => {
    return `s-${String(index + 1).padStart(2, '0')}`;
  });
};

describe('ServersDrawer rendering', () => {
  it('renders nothing while closed', async () => {
    const { queryByTestId } = await render(<ServersDrawer {...createProps({ isOpen: false })} />);
    expect(queryByTestId('servers-drawer')).toBeNull();
  });

  it('shows the app icon and name in the header', async () => {
    const { getByTestId, getByText } = await render(<ServersDrawer {...createProps()} />);
    expect(getByTestId('servers-drawer-app-icon')).toBeTruthy();
    expect(getByText(appInfo.name)).toBeTruthy();
  });

  it('renders every instance group with its sessions', async () => {
    const { getByText, getByTestId } = await render(<ServersDrawer {...createProps()} />);
    expect(getByTestId('servers-drawer-server-profile-a')).toBeTruthy();
    expect(getByTestId('servers-drawer-server-profile-b')).toBeTruthy();
    expect(getByTestId('servers-drawer-server-profile-c')).toBeTruthy();
    expect(getByText('work')).toBeTruthy();
    expect(getByText('play')).toBeTruthy();
    expect(getByText('solo')).toBeTruthy();
  });

  it('lists nothing under an instance that is not connected', async () => {
    const { getByTestId, queryByText } = await render(<ServersDrawer {...createProps()} />);
    expect(queryByText('Not connected')).toBeNull();
    expect(getByTestId('servers-drawer-body-profile-c').props.children).toBeNull();
  });

  it('shows an empty hint when no instances are saved', async () => {
    const { getByText } = await render(<ServersDrawer {...createProps({ servers: [] })} />);
    expect(getByText('No instances yet')).toBeTruthy();
  });

  it('marks only the current session of the current instance as selected', async () => {
    const { getByTestId } = await render(<ServersDrawer {...createProps()} />);
    expect(getByTestId('tmux-session-row-profile-a-work').props.accessibilityState).toEqual({ selected: true });
    expect(getByTestId('tmux-session-row-profile-a-play').props.accessibilityState).toEqual({ selected: false });
    expect(getByTestId('tmux-session-row-profile-b-solo').props.accessibilityState).toEqual({ selected: false });
  });

  it('styles the current session row with the accent marker', async () => {
    const { getByTestId } = await render(<ServersDrawer {...createProps()} />);
    const rowStyle = StyleSheet.flatten(getByTestId('tmux-session-row-profile-a-work').props.style);
    expect(rowStyle.backgroundColor).toBe('#1a241a');
    expect(rowStyle.borderLeftColor).toBe('#00cd00');
  });

  it('shows per-instance loading, error, and empty hints', async () => {
    const { getByText, getByTestId } = await render(
      <ServersDrawer
        {...createProps({
          servers: [
            { ...SERVER_A, sessionNames: [], currentSessionName: null, isLoading: true },
            { ...SERVER_B, sessionNames: [], currentSessionName: null, listError: 'listing failed' },
            { ...SERVER_C, status: 'connected' },
          ],
        })}
      />
    );
    expect(getByText('Loading…')).toBeTruthy();
    expect(getByTestId('servers-drawer-loading-profile-a')).toBeTruthy();
    expect(getByText('listing failed')).toBeTruthy();
    expect(getByText('No tmux sessions')).toBeTruthy();
  });

  it('keeps loaded sessions visible while reloading and spins on the instance row', async () => {
    const { getByTestId, getByText, queryByTestId, queryByText } = await render(
      <ServersDrawer
        {...createProps({
          servers: [{ ...SERVER_A, isLoading: true }, SERVER_B, SERVER_C],
        })}
      />
    );
    expect(getByTestId('servers-drawer-loading-profile-a')).toBeTruthy();
    expect(getByText('work')).toBeTruthy();
    expect(getByText('play')).toBeTruthy();
    expect(queryByText('Loading…')).toBeNull();
    expect(queryByTestId('servers-drawer-loading-profile-b')).toBeNull();
  });
});

describe('ServersDrawer instance selection', () => {
  it('selects the detached instance terminal on instance name press', async () => {
    const onSelectServer = jest.fn();
    const { getByTestId } = await render(<ServersDrawer {...createProps({ onSelectServer })} />);
    await fireEvent.press(getByTestId('servers-drawer-server-profile-b'));
    expect(onSelectServer).toHaveBeenCalledWith('profile-b');
  });

  it('collapses and expands an instance group from the chevron', async () => {
    const { getByTestId, getByText, queryByText } = await render(<ServersDrawer {...createProps()} />);
    expect(getByText('work')).toBeTruthy();
    await fireEvent.press(getByTestId('servers-drawer-chevron-profile-a'));
    expect(queryByText('work')).toBeNull();
    expect(getByText('solo')).toBeTruthy();
    await fireEvent.press(getByTestId('servers-drawer-chevron-profile-a'));
    expect(getByText('work')).toBeTruthy();
  });

  it('offers no fold for an instance that is not connected', async () => {
    const { getByLabelText, getByTestId, queryByLabelText, queryByTestId } = await render(
      <ServersDrawer {...createProps()} />
    );
    expect(queryByTestId('servers-drawer-chevron-profile-c')).toBeNull();
    expect(queryByLabelText('Collapse sessions for gamma')).toBeNull();
    expect(getByTestId('servers-drawer-chevron-profile-a')).toBeTruthy();
    expect(getByLabelText('Collapse sessions for alpha')).toBeTruthy();
    expect(getByTestId('servers-drawer-chevron-profile-b')).toBeTruthy();
  });

  it('offers no fold for an instance that is still connecting', async () => {
    const { getByTestId, queryByLabelText, queryByTestId } = await render(
      <ServersDrawer {...createProps({ servers: [SERVER_A, { ...SERVER_B, status: 'connecting' }, SERVER_C] })} />
    );
    expect(queryByTestId('servers-drawer-chevron-profile-b')).toBeNull();
    expect(queryByLabelText('Collapse sessions for beta')).toBeNull();
    expect(getByTestId('servers-drawer-chevron-profile-a')).toBeTruthy();
  });

  it('connects an instance that is not connected from its name', async () => {
    const onSelectServer = jest.fn();
    const { getByTestId } = await render(<ServersDrawer {...createProps({ onSelectServer })} />);
    await fireEvent.press(getByTestId('servers-drawer-server-profile-c'));
    expect(onSelectServer).toHaveBeenCalledWith('profile-c');
  });

  it('marks the name of a disconnected instance as a button', async () => {
    const { getAllByLabelText } = await render(<ServersDrawer {...createProps()} />);
    const connectTargets = getAllByLabelText('Connect instance gamma');
    expect(connectTargets.map((target) => { return target.props.accessibilityRole; })).toEqual(['button']);
  });

  it('labels a disconnected instance as connect and a connected one as select', async () => {
    const { getAllByLabelText, getByLabelText, queryByLabelText } = await render(<ServersDrawer {...createProps()} />);
    // The name of gamma carries the connect label, and nothing else does.
    expect(getAllByLabelText('Connect instance gamma')).toHaveLength(1);
    expect(getByLabelText('Select instance alpha')).toBeTruthy();
    expect(queryByLabelText('Select instance gamma')).toBeNull();
    expect(queryByLabelText('Connect instance alpha')).toBeNull();
  });

  it('shows the body again of a group folded while it was connected', async () => {
    const props = createProps({ servers: [SERVER_A, SERVER_B] });
    const view = await render(<ServersDrawer {...props} />);
    await fireEvent.press(view.getByTestId('servers-drawer-chevron-profile-a'));
    expect(view.queryByText('work')).toBeNull();

    await view.rerender(
      <ServersDrawer
        {...createProps({ servers: [{ ...SERVER_A, sessionNames: [], status: 'disconnected' }, SERVER_B] })}
      />
    );
    expect(view.queryByTestId('servers-drawer-chevron-profile-a')).toBeNull();
    // Unfolded again, its body is back.
    expect(view.getByTestId('servers-drawer-body-profile-a')).toBeTruthy();

    // The fold is remembered, so it returns with the connection.
    await view.rerender(<ServersDrawer {...props} />);
    expect(view.queryByText('work')).toBeNull();
    expect(view.getByLabelText('Expand sessions for alpha')).toBeTruthy();
  });

  it('selects a session on press', async () => {
    const onSelectSession = jest.fn();
    const { getByTestId } = await render(<ServersDrawer {...createProps({ onSelectSession })} />);
    await fireEvent.press(getByTestId('tmux-session-row-profile-b-solo'));
    expect(onSelectSession).toHaveBeenCalledWith('profile-b', 'solo');
  });
});

describe('ServersDrawer dot legend', () => {
  it('starts collapsed and expands from its toggle', async () => {
    const { getByTestId, queryByTestId } = await render(<ServersDrawer {...createProps()} />);
    expect(queryByTestId('tmux-dot-legend')).toBeNull();
    expect(getByTestId('tmux-dot-legend-toggle').props.accessibilityState).toEqual({ expanded: false });

    await fireEvent.press(getByTestId('tmux-dot-legend-toggle'));

    expect(getByTestId('tmux-dot-legend')).toBeTruthy();
    expect(getByTestId('tmux-dot-legend-item-attached-by-app')).toBeTruthy();
    expect(getByTestId('tmux-dot-legend-item-working')).toBeTruthy();
    expect(getByTestId('tmux-dot-legend-item-bell')).toBeTruthy();
    expect(getByTestId('tmux-dot-legend-toggle').props.accessibilityState).toEqual({ expanded: true });
  });

  it('collapses again from its toggle', async () => {
    const { getByTestId, queryByTestId } = await render(<ServersDrawer {...createProps()} />);
    await fireEvent.press(getByTestId('tmux-dot-legend-toggle'));
    await fireEvent.press(getByTestId('tmux-dot-legend-toggle'));
    expect(queryByTestId('tmux-dot-legend')).toBeNull();
  });

  it('keeps the session list and the footer while expanded', async () => {
    const { getByTestId, getByText } = await render(<ServersDrawer {...createProps()} />);
    await fireEvent.press(getByTestId('tmux-dot-legend-toggle'));
    expect(getByTestId('tmux-session-row-profile-b-solo')).toBeTruthy();
    expect(getByText('solo')).toBeTruthy();
    expect(getByTestId('tmux-settings-row')).toBeTruthy();
    expect(getByTestId('tmux-about-row')).toBeTruthy();
  });
});

describe('ServersDrawer instance menu', () => {
  it('opens the menu from the kebab button', async () => {
    const { getByTestId } = await render(<ServersDrawer {...createProps()} />);
    await fireEvent.press(getByTestId('servers-drawer-menu-profile-b'));
    expect(getByTestId('servers-drawer-menu')).toBeTruthy();
  });

  it('offers session and connection actions only while connected', async () => {
    const view = await openServerMenu(createProps(), 'profile-c');
    expect(view.queryByTestId('servers-drawer-new-session-profile-c')).toBeNull();
    expect(view.queryByTestId('servers-drawer-refresh-profile-c')).toBeNull();
    expect(view.queryByTestId('servers-drawer-disconnect-profile-c')).toBeNull();
    expect(view.getByTestId('servers-drawer-edit-profile-c')).toBeTruthy();
    expect(view.getByTestId('servers-drawer-remove-profile-c')).toBeTruthy();
  });

  it('refreshes only the target instance', async () => {
    const onRefreshServer = jest.fn();
    const props = createProps({ onRefreshServer });
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-refresh-profile-b'));
    expect(onRefreshServer).toHaveBeenCalledWith('profile-b');
  });

  it('asks to confirm before disconnecting an instance', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const onDisconnectServer = jest.fn();
    const props = createProps({ onDisconnectServer });
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-disconnect-profile-b'));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Disconnect');
    expect(alertSpy.mock.calls[0]?.[1]).toContain('beta');
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    expect(buttons.map((button) => { return button.text; })).toEqual(['Cancel', 'Disconnect']);
    expect(buttons[1]?.style).toBe('destructive');
    buttons[1]?.onPress?.();
    expect(onDisconnectServer).toHaveBeenCalledWith('profile-b');
    alertSpy.mockRestore();
  });

  it('keeps the instance connected when disconnecting is cancelled', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const onDisconnectServer = jest.fn();
    const props = createProps({ onDisconnectServer });
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-disconnect-profile-b'));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    buttons[0]?.onPress?.();
    expect(onDisconnectServer).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('edits the target instance', async () => {
    const onEditServer = jest.fn();
    const props = createProps({ onEditServer });
    const view = await openServerMenu(props, 'profile-c');
    await fireEvent.press(view.getByTestId('servers-drawer-edit-profile-c'));
    expect(onEditServer).toHaveBeenCalledWith('profile-c');
  });

  it('asks to confirm before removing an instance', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const onRemoveServer = jest.fn();
    const props = createProps({ onRemoveServer });
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-remove-profile-b'));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Remove instance');
    expect(alertSpy.mock.calls[0]?.[1]).toContain('beta');
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    expect(buttons.map((button) => { return button.text; })).toEqual(['Cancel', 'Remove']);
    expect(buttons[1]?.style).toBe('destructive');
    buttons[1]?.onPress?.();
    expect(onRemoveServer).toHaveBeenCalledWith('profile-b');
    alertSpy.mockRestore();
  });

  it('keeps the instance when removing is cancelled', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const onRemoveServer = jest.fn();
    const props = createProps({ onRemoveServer });
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-remove-profile-b'));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    buttons[0]?.onPress?.();
    expect(onRemoveServer).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });
});

describe('ServersDrawer new session prompt', () => {
  it('opens the prompt from the instance menu with the instance default name and path', async () => {
    const props = createProps();
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-new-session-profile-b'));
    expect(view.getByTestId('tmux-new-session-name-input').props.placeholder).toBe('s-01');
    expect(view.getByTestId('tmux-new-session-path-input').props.placeholder).toBe('/opt/data');
  });

  it('creates a session on the target instance', async () => {
    const onCreateSession = jest.fn();
    const props = createProps({ onCreateSession });
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-new-session-profile-b'));
    await fireEvent.changeText(view.getByTestId('tmux-new-session-name-input'), 'deploy');
    await fireEvent.press(view.getByText('Create'));
    expect(onCreateSession).toHaveBeenCalledWith('profile-b', 'deploy', '/opt/data');
  });

  it('falls back to the next default name when the input is left empty', async () => {
    const onCreateSession = jest.fn();
    const props = createProps({ onCreateSession });
    const view = await openServerMenu(props, 'profile-a');
    await fireEvent.press(view.getByTestId('servers-drawer-new-session-profile-a'));
    await fireEvent.press(view.getByText('Create'));
    expect(onCreateSession).toHaveBeenCalledWith('profile-a', 's-01', '/srv/app');
  });

  it('hides the browse button without a browse session', async () => {
    const props = createProps();
    const view = await openServerMenu(props, 'profile-a');
    await fireEvent.press(view.getByTestId('servers-drawer-new-session-profile-a'));
    expect(view.queryByLabelText('Browse remote folders')).toBeNull();
  });

  it('fills the path from the folder browser on the target instance', async () => {
    const listCalls: string[] = [];
    const openBrowseSession = (profileId: string) => {
      return Promise.resolve({
        listDirectories: async (params: { path: string }) => {
          listCalls.push(`${profileId}:${params.path}`);

          return ['app'];
        },
        disconnect: () => {
          return;
        },
      });
    };
    const props = createProps({ openBrowseSession });
    const view = await openServerMenu(props, 'profile-b');
    await fireEvent.press(view.getByTestId('servers-drawer-new-session-profile-b'));
    await fireEvent.press(view.getByLabelText('Browse remote folders'));
    await fireEvent.press(view.getByText('app'));
    await fireEvent.press(view.getByText('Use this folder'));
    expect(view.getByTestId('tmux-new-session-path-input').props.value).toBe('/opt/data/app');
    expect(listCalls).toEqual(['profile-b:/opt/data', 'profile-b:/opt/data/app']);
  });
});

describe('ServersDrawer session menu', () => {
  it('opens the session menu from the kebab button', async () => {
    const { getByTestId } = await render(<ServersDrawer {...createProps()} />);
    await fireEvent.press(getByTestId('servers-drawer-session-menu-profile-b-solo'));
    expect(getByTestId('servers-drawer-session-menu')).toBeTruthy();
  });

  it('renames a session with the edited name', async () => {
    const onRenameSession = jest.fn();
    const props = createProps({ onRenameSession });
    const view = await openSessionMenu(props, 'profile-b', 'solo');
    await fireEvent.press(view.getByTestId('servers-drawer-rename-profile-b-solo'));
    expect(view.getByTestId('tmux-rename-session-input').props.value).toBe('solo');
    await fireEvent.changeText(view.getByTestId('tmux-rename-session-input'), 'fresh');
    await fireEvent.press(view.getByText('Rename'));
    expect(onRenameSession).toHaveBeenCalledWith('profile-b', 'solo', 'fresh');
  });

  describe('clone', () => {
    const openClonePrompt = async (overrides: Partial<ServersDrawerProps> = {}) => {
      const onCloneSession = jest.fn();
      const props = createProps({
        onCloneSession,
        openBrowseSession: async () => {
          return {
            listDirectories: async () => {
              return ['my.app'];
            },
            disconnect: () => {
              return;
            },
          };
        },
        readSessionPath: async () => {
          return '/srv/solo';
        },
        ...overrides,
      });
      const view = await openSessionMenu(props, 'profile-b', 'solo');
      await fireEvent.press(view.getByTestId('servers-drawer-clone-profile-b-solo'));

      return { onCloneSession, view };
    };

    const chooseFolder = async (view: RenderResult) => {
      await fireEvent.press(view.getByLabelText('Browse remote folders'));
      await fireEvent.press(view.getByText('my.app'));
      await fireEvent.press(view.getByText('Use this folder'));
    };

    it('asks for the name and folder first, prefilled from the source session', async () => {
      const { onCloneSession, view } = await openClonePrompt();
      expect(onCloneSession).not.toHaveBeenCalled();
      expect(view.getByTestId('tmux-clone-session-name-input').props.value).toBe('solo-01');
      expect(view.getByTestId('tmux-clone-session-path-input').props.placeholder).toBe('/srv/solo');
      await fireEvent.press(view.getByText('Clone'));
      expect(onCloneSession).toHaveBeenCalledWith('profile-b', 'solo', 'solo-01', '');
      expect(view.queryByTestId('tmux-clone-session-name-input')).toBeNull();
    });

    it('clones nothing when cancelled', async () => {
      const { onCloneSession, view } = await openClonePrompt();
      await fireEvent.press(view.getByText('Cancel'));
      expect(onCloneSession).not.toHaveBeenCalled();
      expect(view.queryByTestId('tmux-clone-session-name-input')).toBeNull();
    });

    it('names a clone with a cleared name after the chosen folder', async () => {
      const { onCloneSession, view } = await openClonePrompt();
      await fireEvent.press(view.getByLabelText('Clear session name'));
      expect(view.getByTestId('tmux-clone-session-name-input').props.value).toBe('');
      expect(view.queryByLabelText('Clear session name')).toBeNull();
      await chooseFolder(view);
      expect(view.getByTestId('tmux-clone-session-name-input').props.value).toBe('my_app');
      await fireEvent.press(view.getByText('Clone'));
      expect(onCloneSession).toHaveBeenCalledWith('profile-b', 'solo', 'my_app', '/srv/solo/my.app');
    });

    it('keeps a name that was not cleared when a folder is chosen', async () => {
      const { onCloneSession, view } = await openClonePrompt();
      await chooseFolder(view);
      await fireEvent.press(view.getByText('Clone'));
      expect(onCloneSession).toHaveBeenCalledWith('profile-b', 'solo', 'solo-01', '/srv/solo/my.app');
    });

    it('refuses a name that is already taken', async () => {
      const { onCloneSession, view } = await openClonePrompt();
      await fireEvent.changeText(view.getByTestId('tmux-clone-session-name-input'), 'solo');
      await fireEvent.press(view.getByText('Clone'));
      expect(view.getByText('A session named "solo" already exists')).toBeTruthy();
      expect(onCloneSession).not.toHaveBeenCalled();
    });
  });

  it('asks to confirm before killing a session', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const onDeleteSession = jest.fn();
    const props = createProps({ onDeleteSession });
    const view = await openSessionMenu(props, 'profile-b', 'solo');
    await fireEvent.press(view.getByTestId('servers-drawer-kill-profile-b-solo'));
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Kill session');
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    expect(buttons.map((button) => { return button.text; })).toEqual(['Cancel', 'Kill']);
    expect(buttons[1]?.style).toBe('destructive');
    buttons[1]?.onPress?.();
    expect(onDeleteSession).toHaveBeenCalledWith('profile-b', 'solo');
    alertSpy.mockRestore();
  });

  it('keeps the session when killing is cancelled', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {
      return;
    });
    const onDeleteSession = jest.fn();
    const props = createProps({ onDeleteSession });
    const view = await openSessionMenu(props, 'profile-b', 'solo');
    await fireEvent.press(view.getByTestId('servers-drawer-kill-profile-b-solo'));
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    buttons[0]?.onPress?.();
    expect(onDeleteSession).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('rejects a duplicate name only within the same instance', async () => {
    const onRenameSession = jest.fn();
    const props = createProps({ onRenameSession });
    const view = await openSessionMenu(props, 'profile-b', 'solo');
    await fireEvent.press(view.getByTestId('servers-drawer-rename-profile-b-solo'));
    // 'work' exists on profile-a, so renaming profile-b's session to it is fine.
    await fireEvent.changeText(view.getByTestId('tmux-rename-session-input'), 'work');
    await fireEvent.press(view.getByText('Rename'));
    expect(onRenameSession).toHaveBeenCalledWith('profile-b', 'solo', 'work');

    // But renaming profile-a's session to its sibling 'play' is a duplicate.
    await fireEvent.press(view.getByTestId('servers-drawer-session-menu-profile-a-work'));
    await fireEvent.press(view.getByTestId('servers-drawer-rename-profile-a-work'));
    await fireEvent.changeText(view.getByTestId('tmux-rename-session-input'), 'play');
    await fireEvent.press(view.getByText('Rename'));
    expect(view.getByText('A session named "play" already exists')).toBeTruthy();
    expect(onRenameSession).toHaveBeenCalledTimes(1);
  });

  it('shows an error when the name contains characters tmux forbids', async () => {
    const onRenameSession = jest.fn();
    const props = createProps({ onRenameSession });
    const view = await openSessionMenu(props, 'profile-a', 'work');
    await fireEvent.press(view.getByTestId('servers-drawer-rename-profile-a-work'));
    await fireEvent.changeText(view.getByTestId('tmux-rename-session-input'), 'my.session');
    await fireEvent.press(view.getByText('Rename'));
    expect(onRenameSession).not.toHaveBeenCalled();
    expect(view.getByText("Session names cannot contain '.' or ':'")).toBeTruthy();
  });
});

describe('ServersDrawer footer and header', () => {
  it('adds an instance from the header plus button', async () => {
    const onAddServer = jest.fn();
    const { getByLabelText } = await render(<ServersDrawer {...createProps({ onAddServer })} />);
    await fireEvent.press(getByLabelText('Add instance'));
    expect(onAddServer).toHaveBeenCalledTimes(1);
  });

  it('closes from the header close button', async () => {
    const onClose = jest.fn();
    const { getAllByLabelText } = await render(<ServersDrawer {...createProps({ onClose })} />);
    await fireEvent.press(getAllByLabelText('Close instances drawer')[0]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens settings on press', async () => {
    const onOpenSettings = jest.fn();
    const { getByLabelText } = await render(<ServersDrawer {...createProps({ onOpenSettings })} />);
    await fireEvent.press(getByLabelText('Open settings'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('opens about on press', async () => {
    const onOpenAbout = jest.fn();
    const { getByLabelText } = await render(<ServersDrawer {...createProps({ onOpenAbout })} />);
    await fireEvent.press(getByLabelText('Open about'));
    expect(onOpenAbout).toHaveBeenCalledTimes(1);
  });
});

describe('ServersDrawer open scroll', () => {
  // Rows are 36 high, a group header 40, a hint such as "No tmux sessions"
  // 50, and a body ends with 4 of padding, so a group of n sessions is
  // 40 + 36n + 4. An instance that is not connected lists nothing: its body
  // is the padding alone, and its group 44.
  const VIEWPORT_HEIGHT = 400;
  const ROW_HEIGHT = 36;
  const HEADER_HEIGHT = 40;
  const HINT_HEIGHT = 50;
  const BODY_BOTTOM_PADDING = 4;
  const LONG_SERVER_A: ServersDrawerServer = {
    ...SERVER_A,
    currentSessionName: 's-12',
    sessionNames: toSessionNames(20),
  };
  // Enough sessions below another group to keep a centered header off the end of the list.
  const TAIL_SERVER: ServersDrawerServer = {
    ...SERVER_B,
    currentSessionName: null,
    displayName: 'delta',
    profileId: 'profile-d',
    sessionNames: toSessionNames(6),
  };

  // The React Native test setup already replaces ScrollView.scrollTo with a
  // jest.fn, so this is that same function in every test; mockRestore clears
  // its record of calls between them.
  const scrollToSpy = jest.spyOn(ScrollView.prototype, 'scrollTo');

  afterEach(() => {
    scrollToSpy.mockRestore();
  });

  // Stacks the groups of the given servers top to bottom, the way the list
  // lays them out, and reports the content height with them.
  const toListLayout = (servers: ServersDrawerServer[]): ListLayout => {
    const rects: LaidOutRect[] = [];
    let groupTop = 0;
    for (const server of servers) {
      const isConnected = server.status !== 'disconnected';
      const isListingRows = isConnected && server.sessionNames.length > 0;
      const bodyHeight = isListingRows
        ? server.sessionNames.length * ROW_HEIGHT + BODY_BOTTOM_PADDING
        : isConnected
          ? HINT_HEIGHT
          : BODY_BOTTOM_PADDING;
      rects.push({
        height: HEADER_HEIGHT + bodyHeight,
        testID: `servers-drawer-group-${server.profileId}`,
        top: groupTop,
      });
      rects.push({ height: bodyHeight, testID: `servers-drawer-body-${server.profileId}`, top: HEADER_HEIGHT });
      if (isListingRows) {
        server.sessionNames.forEach((sessionName, index) => {
          rects.push({
            height: ROW_HEIGHT,
            testID: `tmux-session-row-${server.profileId}-${sessionName}`,
            top: index * ROW_HEIGHT,
          });
        });
      }
      groupTop += HEADER_HEIGHT + bodyHeight;
    }

    return { contentHeight: groupTop, rects };
  };

  it('scrolls once to the current session when the drawer opens', async () => {
    const servers = [LONG_SERVER_A, SERVER_B, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ servers })} />);
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });

    // s-12 is the 12th row: it starts at 40 + 11 x 36 = 436 and its middle
    // (454) moves to the middle of the viewport (200).
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 254 });
  });

  it('waits for the listing to deliver a session it does not name yet', async () => {
    // Creating a session names it before the listing refreshes, and opening
    // the drawer starts a refresh: the new session is named but not listed.
    const creatingServer: ServersDrawerServer = {
      ...SERVER_A,
      currentSessionName: 's-19',
      isLoading: true,
      sessionNames: toSessionNames(18),
    };
    const servers = [creatingServer, TAIL_SERVER, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ servers })} />);
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // The listing lands with the new row, last of its instance.
    const listedServers = [{ ...creatingServer, sessionNames: toSessionNames(19) }, TAIL_SERVER, SERVER_C];
    await view.rerender(<ServersDrawer {...createProps({ servers: listedServers })} />);
    await fireEvent(
      view.getByTestId('tmux-session-row-profile-a-s-19'),
      'layout',
      layoutEvent(ROW_HEIGHT, 18 * ROW_HEIGHT)
    );

    // s-19 starts at 40 + 18 x 36 = 688; its middle (706) moves to the middle
    // of the viewport (200).
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 506 });
  });

  it('waits for the list to be measured before scrolling', async () => {
    const servers = [LONG_SERVER_A, SERVER_B, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ servers })} />);
    const { contentHeight, rects } = toListLayout(servers);
    await layoutRects(view, rects);
    expect(scrollToSpy).not.toHaveBeenCalled();

    await reportListFrame(view, { contentHeight, viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 254 });
  });

  it('does not scroll without a current instance, nor when one becomes current later', async () => {
    const servers = [LONG_SERVER_A, SERVER_B, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ currentProfileId: null, servers })} />);
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // An instance that becomes current while the drawer is open must not move
    // the list under the user.
    await view.rerender(<ServersDrawer {...createProps({ servers })} />);

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('treats an omitted current instance like none at all', async () => {
    const servers = [LONG_SERVER_A, SERVER_B, SERVER_C];
    const props = createProps({ servers });
    delete props.currentProfileId;
    const view = await render(<ServersDrawer {...props} />);
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).not.toHaveBeenCalled();

    await view.rerender(<ServersDrawer {...createProps({ servers })} />);

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('stays at the top while the current session is on the first screen', async () => {
    const servers = [{ ...LONG_SERVER_A, currentSessionName: 's-02' }, SERVER_B, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ servers })} />);
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('stays at the top while the whole list fits the viewport', async () => {
    const servers = [SERVER_A, SERVER_B, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ servers })} />);
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('clamps to the end of the content for the last session of the last instance', async () => {
    const servers = [LONG_SERVER_A, SERVER_C, { ...SERVER_B, currentSessionName: 'solo' }];
    const view = await render(
      <ServersDrawer {...createProps({ currentProfileId: 'profile-b', servers })} />
    );
    const { contentHeight, rects } = toListLayout(servers);
    await layoutOpenedList(view, { contentHeight, rects, viewportHeight: VIEWPORT_HEIGHT });

    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: contentHeight - VIEWPORT_HEIGHT });
    expect(contentHeight - VIEWPORT_HEIGHT).toBe(488);
  });

  it('centers the group header when the current instance has no current session', async () => {
    const servers = [
      LONG_SERVER_A,
      { ...SERVER_B, currentSessionName: null, sessionNames: toSessionNames(12) },
      SERVER_C,
    ];
    const view = await render(
      <ServersDrawer {...createProps({ currentProfileId: 'profile-b', servers })} />
    );
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });

    // The beta header starts at 764, under alpha's 20 sessions, and its
    // middle (784) moves to the middle of the viewport (200).
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 584 });
  });

  it('centers the group header when the current session is no longer listed', async () => {
    const servers = [
      LONG_SERVER_A,
      { ...SERVER_B, currentSessionName: 'gone', sessionNames: toSessionNames(12) },
      SERVER_C,
    ];
    const view = await render(
      <ServersDrawer {...createProps({ currentProfileId: 'profile-b', servers })} />
    );
    await layoutOpenedList(view, { ...toListLayout(servers), viewportHeight: VIEWPORT_HEIGHT });

    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 584 });
  });

  it('opens on the header when the current session name is stale', async () => {
    // A name a finished listing does not know has no row coming, as on an
    // instance that is not connected: the header is the closest to it.
    const servers = [
      LONG_SERVER_A,
      { ...SERVER_C, currentSessionName: 'stale' },
      { ...SERVER_B, sessionNames: toSessionNames(12) },
    ];
    const view = await render(<ServersDrawer {...createProps({ currentProfileId: 'profile-c', servers })} />);
    const { contentHeight, rects } = toListLayout(servers);
    await layoutOpenedList(view, {
      contentHeight,
      rects: rects.filter((rect) => {
        return !rect.testID.startsWith('tmux-session-row-');
      }),
      viewportHeight: VIEWPORT_HEIGHT,
    });

    // gamma's header starts at 764, under alpha's 20 sessions, and its middle
    // (784) moves to the middle of the viewport (200).
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 584 });
  });

  it('opens on the header of the current instance when its group is folded', async () => {
    const servers = [LONG_SERVER_A, { ...SERVER_B, currentSessionName: 'solo' }, SERVER_C, TAIL_SERVER];
    const view = await render(<ServersDrawer {...createProps({ currentProfileId: 'profile-b', servers })} />);
    await fireEvent.press(view.getByTestId('servers-drawer-chevron-profile-b'));
    expect(view.queryByTestId('servers-drawer-body-profile-b')).toBeNull();

    // A folded group is no more than its header. Under alpha's 764 it is 40
    // high, and gamma (44) and delta (260) follow: 1108 in all.
    await reportListFrame(view, { contentHeight: 1108, viewportHeight: VIEWPORT_HEIGHT });
    await fireEvent(view.getByTestId('servers-drawer-group-profile-b'), 'layout', layoutEvent(HEADER_HEIGHT, 764));

    // The header's middle (784) moves to the middle of the viewport (200).
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 584 });
  });

  it('counts a collapsed group as folded only while its instance is connected', async () => {
    const currentServer = { ...SERVER_B, currentSessionName: 'solo' };
    const servers = [LONG_SERVER_A, currentServer, SERVER_C, TAIL_SERVER];
    const view = await render(<ServersDrawer {...createProps({ currentProfileId: 'profile-b', servers })} />);
    await fireEvent.press(view.getByTestId('servers-drawer-chevron-profile-b'));
    expect(view.queryByTestId('servers-drawer-body-profile-b')).toBeNull();

    // Disconnected, the same instance is not folded any more: its body is
    // drawn, and the header is measured down to that body.
    const disconnectedServers: ServersDrawerServer[] = [
      LONG_SERVER_A,
      { ...currentServer, currentSessionName: null, status: 'disconnected' },
      SERVER_C,
      TAIL_SERVER,
    ];
    await view.rerender(
      <ServersDrawer {...createProps({ currentProfileId: 'profile-b', servers: disconnectedServers })} />
    );
    expect(view.getByTestId('servers-drawer-body-profile-b')).toBeTruthy();
    await layoutOpenedList(view, { ...toListLayout(disconnectedServers), viewportHeight: VIEWPORT_HEIGHT });

    // beta's header starts at 764 and reaches down to its body at 40: its
    // middle (784) moves to the middle of the viewport (200). Taken for
    // folded, the whole 44 high group would be centered instead (586).
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 584 });

    // Connected again, it is folded as before.
    await view.rerender(<ServersDrawer {...createProps({ currentProfileId: 'profile-b', servers })} />);
    expect(view.queryByTestId('servers-drawer-body-profile-b')).toBeNull();
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('never scrolls again after the open scroll', async () => {
    const servers = [LONG_SERVER_A, SERVER_B, SERVER_C];
    const props = createProps({ servers });
    const view = await render(<ServersDrawer {...props} />);
    const layout = toListLayout(servers);
    await layoutOpenedList(view, { ...layout, viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    // A listing refresh moves rows and grows the list, and the dot legend
    // toggle then shrinks the viewport: the user's list stays where it is.
    const grownServers = [LONG_SERVER_A, { ...SERVER_B, sessionNames: toSessionNames(5) }, SERVER_C];
    await view.rerender(<ServersDrawer {...createProps({ servers: grownServers })} />);
    await layoutOpenedList(view, { ...toListLayout(grownServers), viewportHeight: VIEWPORT_HEIGHT });
    await fireEvent.press(view.getByTestId('tmux-dot-legend-toggle'));
    await fireEvent(view.getByTestId('servers-drawer-list'), 'layout', layoutEvent(300, 0));

    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('does not chase the current session when later layouts move it off the first screen', async () => {
    const currentServer = { ...LONG_SERVER_A, currentSessionName: 's-02' };
    const firstServers = [SERVER_B, currentServer, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ servers: firstServers })} />);
    await layoutOpenedList(view, { ...toListLayout(firstServers), viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // A listing refresh adds sessions to the instance above: s-02 now starts
    // at 404 + 40 + 36 = 480, past the 400 high viewport.
    const grownServers = [{ ...SERVER_B, sessionNames: toSessionNames(10) }, currentServer, SERVER_C];
    await view.rerender(<ServersDrawer {...createProps({ servers: grownServers })} />);
    await layoutOpenedList(view, { ...toListLayout(grownServers), viewportHeight: VIEWPORT_HEIGHT });

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('scrolls again on the next open, to the session current then', async () => {
    const firstServers = [LONG_SERVER_A, SERVER_B, SERVER_C];
    const view = await render(<ServersDrawer {...createProps({ servers: firstServers })} />);
    await layoutOpenedList(view, { ...toListLayout(firstServers), viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    await view.rerender(<ServersDrawer {...createProps({ isOpen: false, servers: firstServers })} />);
    expect(view.queryByTestId('servers-drawer-list')).toBeNull();

    // gamma now sits above alpha, and the user is in another of alpha's
    // sessions.
    const nextServers = [SERVER_C, { ...LONG_SERVER_A, currentSessionName: 's-15' }, SERVER_B];
    await view.rerender(<ServersDrawer {...createProps({ servers: nextServers })} />);
    await layoutOpenedList(view, { ...toListLayout(nextServers), viewportHeight: VIEWPORT_HEIGHT });

    // s-15 of alpha starts at 44 + 40 + 14 x 36 = 588; its middle (606)
    // moves to the middle of the viewport (200).
    expect(scrollToSpy).toHaveBeenCalledTimes(2);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ animated: false, y: 406 });
  });

  it('waits for the list frame of the new open after a reopen', async () => {
    const servers = [LONG_SERVER_A, SERVER_B, SERVER_C];
    const { contentHeight, rects } = toListLayout(servers);
    const view = await render(<ServersDrawer {...createProps({ servers })} />);
    await layoutOpenedList(view, { contentHeight, rects, viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    await view.rerender(<ServersDrawer {...createProps({ isOpen: false, servers })} />);
    expect(view.queryByTestId('servers-drawer-list')).toBeNull();
    await view.rerender(<ServersDrawer {...createProps({ servers })} />);

    // The rows report before the list does: the frame of the previous open
    // must not be used for this one.
    await layoutRects(view, rects);
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    await reportListFrame(view, { contentHeight, viewportHeight: VIEWPORT_HEIGHT });
    expect(scrollToSpy).toHaveBeenCalledTimes(2);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ animated: false, y: 254 });
  });
});
