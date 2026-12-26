import { constant } from '@/constants/constant';
import { tmuxStatusUtil } from '@/services/terminal/tmux-status';
import type { TmuxStatusPaneRow, TmuxStatusSnapshot } from '@/services/terminal/tmux-status';

const EMPTY_SNAPSHOT: TmuxStatusSnapshot = { clientRows: [], paneRows: [], parentPids: null, sessionRows: [] };

describe('tmuxStatusUtil.toStatusScript', () => {
  it('lists sessions, panes and clients in one sh -c run with the tmux PATH prelude', () => {
    const script = tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded: false });

    expect(script.startsWith(`sh -c '${constant.tmux.pathPrelude} `)).toBe(true);
    expect(script.endsWith("'")).toBe(true);
    expect(script).toContain('tmux list-sessions -F "S:#{session_windows}:#{session_name}"');
    expect(script).toContain(
      'tmux list-panes -a -F ' +
        '"P:#{window_activity}:#{window_bell_flag}:#{pane_pid}:#{pane_dead}:#{pane_current_command}:#{session_name}"'
    );
    expect(script).toContain('tmux list-clients -F "C:#{client_activity}:#{client_tty}:#{client_session}"');
    expect(script).not.toContain('ps -A');
  });

  it('samples the process tree only when asked', () => {
    const script = tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded: true });

    expect(script).toContain('ps -A -o ppid= 2>/dev/null | sed "s/^ */R:/";');
  });

  it('keeps the inner script free of single quotes', () => {
    const script = tmuxStatusUtil.toStatusScript({ isProcessTreeIncluded: true });

    expect(script.slice("sh -c '".length, -1).includes("'")).toBe(false);
  });
});

describe('tmuxStatusUtil.parse', () => {
  it('parses each tagged section', () => {
    const snapshot = tmuxStatusUtil.parse({
      isProcessTreeIncluded: true,
      stdout:
        'S:2:work\r\nS:1:play\nP:1700000002:0:4101:0:zsh:work\nP:1700000090:1:4102:1:/opt/a:b/bash:work\n' +
        'C:1700000099:/dev/pts/3:work\nR:1\nR:4101\nR:junk\n',
    });

    expect(snapshot).toEqual({
      clientRows: [{ activity: 1700000099, session: 'work', tty: '/dev/pts/3' }],
      paneRows: [
        { activity: 1700000002, commandName: 'zsh', hasBell: false, isDead: false, pid: 4101, sessionName: 'work' },
        {
          activity: 1700000090,
          commandName: '/opt/a:b/bash',
          hasBell: true,
          isDead: true,
          pid: 4102,
          sessionName: 'work',
        },
      ],
      parentPids: [1, 4101],
      sessionRows: [
        { name: 'work', windows: 2 },
        { name: 'play', windows: 1 },
      ],
    });
  });

  it('reads an empty run, as when no tmux server is running, as empty lists', () => {
    expect(tmuxStatusUtil.parse({ isProcessTreeIncluded: false, stdout: '' })).toEqual(EMPTY_SNAPSHOT);
  });

  it('reports no process sample when ps was not part of the run', () => {
    expect(tmuxStatusUtil.parse({ isProcessTreeIncluded: false, stdout: 'R:4101\n' }).parentPids).toBeNull();
  });

  it('reports an empty process sample when ps printed nothing', () => {
    expect(tmuxStatusUtil.parse({ isProcessTreeIncluded: true, stdout: 'S:1:work\n' }).parentPids).toEqual([]);
  });

  it('drops control-mode clients, which have no tty', () => {
    const snapshot = tmuxStatusUtil.parse({
      isProcessTreeIncluded: false,
      stdout: 'C:1700000100::work\nC:1700000099:/dev/pts/3:work\n',
    });

    expect(snapshot.clientRows).toEqual([{ activity: 1700000099, session: 'work', tty: '/dev/pts/3' }]);
  });

  it('skips rows with too few fields and login banner noise', () => {
    const snapshot = tmuxStatusUtil.parse({
      isProcessTreeIncluded: false,
      stdout: 'Welcome to Ubuntu\nS:1\nP:9:0:4101\nC:9:/dev/pts/3\nS:1:ok\n',
    });

    expect(snapshot).toEqual({ ...EMPTY_SNAPSHOT, sessionRows: [{ name: 'ok', windows: 1 }] });
  });
});

describe('tmuxStatusUtil._isProgramInForeground', () => {
  const toPaneRow = (commandName: string, isDead = false): TmuxStatusPaneRow => {
    return { activity: 0, commandName, hasBell: false, isDead, pid: 4101, sessionName: 'work' };
  };

  it('counts a program in the foreground of a live pane, wherever it was started from', () => {
    expect(tmuxStatusUtil._isProgramInForeground({ paneRow: toPaneRow('opencode') })).toBe(true);
    expect(tmuxStatusUtil._isProgramInForeground({ paneRow: toPaneRow('/opt/homebrew/bin/htop') })).toBe(true);
  });

  it('never counts a shell, a login shell, a dead pane or an unknown command', () => {
    for (const commandName of ['zsh', '-zsh', '/bin/bash', 'sh', 'fish', 'nu', 'pwsh', '']) {
      expect(tmuxStatusUtil._isProgramInForeground({ paneRow: toPaneRow(commandName) })).toBe(false);
    }
    expect(tmuxStatusUtil._isProgramInForeground({ paneRow: toPaneRow('htop', true) })).toBe(false);
  });
});

describe('tmuxStatusUtil.toOwnClient', () => {
  it('takes the newest client without an own terminal, since zombie clients from dropped connections come first', () => {
    const own = tmuxStatusUtil.toOwnClient({
      clientRows: [
        { activity: 900, session: 'old', tty: '/dev/pts/1' },
        { activity: 100, session: 'work', tty: '/dev/pts/7' },
      ],
      ownTty: null,
    });

    expect(own).toEqual({ activity: 100, session: 'work', tty: '/dev/pts/7' });
  });

  it('is null without clients', () => {
    expect(tmuxStatusUtil.toOwnClient({ clientRows: [], ownTty: null })).toBeNull();
  });

  it('takes the client on the own terminal, whoever attached after it', () => {
    const own = tmuxStatusUtil.toOwnClient({
      clientRows: [
        { activity: 900, session: 'old', tty: '/dev/pts/7' },
        { activity: 950, session: 'elsewhere', tty: '/dev/pts/9' },
      ],
      ownTty: 'pts/7',
    });

    expect(own).toEqual({ activity: 900, session: 'old', tty: '/dev/pts/7' });
  });

  it('is null when no client sits on the own terminal, whatever else is attached', () => {
    const own = tmuxStatusUtil.toOwnClient({
      clientRows: [{ activity: 950, session: 'elsewhere', tty: '/dev/pts/9' }],
      ownTty: 'pts/7',
    });

    expect(own).toBeNull();
  });
});

describe('tmuxStatusUtil.toSessionFacts', () => {
  it('rolls pane facts up per session and splits clients into this app and elsewhere', () => {
    const facts = tmuxStatusUtil.toSessionFacts({
      ownClientTty: '/dev/pts/7',
      snapshot: {
        clientRows: [
          { activity: 1, session: 'work', tty: '/dev/pts/7' },
          { activity: 2, session: 'work', tty: '/dev/pts/2' },
          { activity: 3, session: 'play', tty: '/dev/pts/3' },
        ],
        paneRows: [
          { activity: 1700000040, commandName: 'zsh', hasBell: false, isDead: false, pid: 4101, sessionName: 'work' },
          {
            activity: 1700000050,
            commandName: 'opencode',
            hasBell: true,
            isDead: false,
            pid: 4102,
            sessionName: 'work',
          },
          { activity: 1700000060, commandName: 'htop', hasBell: false, isDead: true, pid: 4199, sessionName: 'work' },
          { activity: 1700000020, commandName: '-bash', hasBell: false, isDead: false, pid: 4201, sessionName: 'play' },
        ],
        parentPids: null,
        sessionRows: [
          { name: 'work', windows: 2 },
          { name: 'play', windows: 1 },
          { name: 'empty', windows: 1 },
        ],
      },
    });

    expect(facts).toEqual([
      {
        hasBell: true,
        hasForegroundCommand: true,
        isAttachedByApp: true,
        isAttachedElsewhere: true,
        lastOutputAtMs: 1700000060000,
        name: 'work',
        panePids: [4101, 4102],
        windows: 2,
      },
      {
        hasBell: false,
        hasForegroundCommand: false,
        isAttachedByApp: false,
        isAttachedElsewhere: true,
        lastOutputAtMs: 1700000020000,
        name: 'play',
        panePids: [4201],
        windows: 1,
      },
      {
        hasBell: false,
        hasForegroundCommand: false,
        isAttachedByApp: false,
        isAttachedElsewhere: false,
        lastOutputAtMs: 0,
        name: 'empty',
        panePids: [],
        windows: 1,
      },
    ]);
  });

  it('counts every client as elsewhere when this app has no client', () => {
    const facts = tmuxStatusUtil.toSessionFacts({
      ownClientTty: null,
      snapshot: {
        ...EMPTY_SNAPSHOT,
        clientRows: [{ activity: 1, session: 'work', tty: '/dev/pts/7' }],
        sessionRows: [{ name: 'work', windows: 1 }],
      },
    });

    expect(facts[0]?.isAttachedByApp).toBe(false);
    expect(facts[0]?.isAttachedElsewhere).toBe(true);
  });
});
