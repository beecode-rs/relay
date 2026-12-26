import { constant } from '@/constants/constant';
import { tmuxLocateUtil } from '@/services/terminal/tmux-locate';
import type { TmuxLocatePaneRow, TmuxLocateSnapshot } from '@/services/terminal/tmux-locate';

const EMPTY_SNAPSHOT: TmuxLocateSnapshot = { paneRows: [], parentByPid: new Map() };

const toPaneRow = (overrides: Partial<TmuxLocatePaneRow> = {}): TmuxLocatePaneRow => {
  return { activity: 0, currentPath: '/home/user/app', pid: 4101, sessionName: 'work', ...overrides };
};

// A process table as the script tags it: each pair is a pid and its parent.
const toSnapshot = (paneRows: TmuxLocatePaneRow[], processRows: [number, number][]): TmuxLocateSnapshot => {
  return { paneRows, parentByPid: new Map(processRows) };
};

describe('tmuxLocateUtil.toLocateScript', () => {
  it('lists panes and the process table in one sh -c run with the tmux PATH prelude', () => {
    const script = tmuxLocateUtil.toLocateScript();

    expect(script.startsWith(`sh -c '${constant.tmux.pathPrelude} `)).toBe(true);
    expect(script.endsWith("'")).toBe(true);
    expect(script).toContain(
      'tmux list-panes -a -F "P:#{pane_pid}:#{session_activity}:#{pane_current_path}:#{session_name}"'
    );
    expect(script).toContain('ps ax -o pid=,ppid= 2>/dev/null | sed "s/^ */R:/"; true');
  });

  it('takes no argument, so no pid or cwd can reach the remote shell', () => {
    // The signature takes nothing; should a parameter sneak in, whatever is passed must not change the string.
    const scriptWithArguments = (tmuxLocateUtil.toLocateScript as (...args: unknown[]) => string)(4101, '/home/user/app');

    expect(tmuxLocateUtil.toLocateScript).toHaveLength(0);
    expect(scriptWithArguments).toBe(tmuxLocateUtil.toLocateScript());
  });

  it('keeps the inner script free of single quotes', () => {
    const script = tmuxLocateUtil.toLocateScript();

    expect(script.slice("sh -c '".length, -1).includes("'")).toBe(false);
  });
});

describe('tmuxLocateUtil.parse', () => {
  it('parses tagged pane rows and process rows', () => {
    const snapshot = tmuxLocateUtil.parse({
      stdout:
        'P:4101:1700000002:/home/user/app:work\r\nP:4201:1700000090:/opt/a:b/app:my session\n' +
        'R:1     0\nR:4101  80088\nR:5001 4101\n',
    });

    expect(snapshot.paneRows).toEqual([
      { activity: 1700000002, currentPath: '/home/user/app', pid: 4101, sessionName: 'work' },
      { activity: 1700000090, currentPath: '/opt/a:b/app', pid: 4201, sessionName: 'my session' },
    ]);
    expect(snapshot.parentByPid).toEqual(
      new Map([
        [1, 0],
        [4101, 80088],
        [5001, 4101],
      ])
    );
  });

  it('reads an empty run, as when no tmux server is running, as no panes and no parents', () => {
    expect(tmuxLocateUtil.parse({ stdout: '' })).toEqual(EMPTY_SNAPSHOT);
  });

  it('drops banner noise, short pane rows and panes without a usable pid', () => {
    const snapshot = tmuxLocateUtil.parse({
      stdout:
        'Welcome to Ubuntu\nS:1:work\nP:9:1700000000:work\nP:0:1700000000:/srv:work\n' +
        'P:none:1700000000:/srv:work\nP:4101:1700000000::work\n',
    });

    expect(snapshot.paneRows).toEqual([{ activity: 1700000000, currentPath: '', pid: 4101, sessionName: 'work' }]);
    expect(snapshot.parentByPid).toEqual(new Map());
  });

  it('keeps only rows of exactly two numbers, so a ps that cannot print pid and ppid yields no parents', () => {
    const snapshot = tmuxLocateUtil.parse({
      stdout:
        'R:\nR:PID   USER   PPID   COMMAND\nR:12644 milos  80088  sh\n' +
        'R:ps: unrecognized option: a\nR:12644 80088 sleep 301\nR:4101 80088\n',
    });

    expect(snapshot.parentByPid).toEqual(new Map([[4101, 80088]]));
  });

  it('keeps a parent of 0 (launchd) but drops a process row whose own pid is 0', () => {
    const snapshot = tmuxLocateUtil.parse({ stdout: 'R:1     0\nR:0     1\n' });

    expect(snapshot.parentByPid).toEqual(new Map([[1, 0]]));
  });
});

describe('tmuxLocateUtil.toLocatedSession', () => {
  // The pane's shell (4101) runs node (70077), which runs the agent (80088),
  // which runs a helper (9001); tmux itself is 3900.
  const DEEP_TREE: [number, number][] = [
    [9001, 80088],
    [80088, 70077],
    [70077, 4101],
    [4101, 3900],
    [3900, 1],
  ];
  const WORK_PANE = toPaneRow({ activity: 10 });
  const OTHER_PANE = toPaneRow({ activity: 30, pid: 4201, sessionName: 'other' });

  it('names the pane whose process tree holds the pid, however deep it sits', () => {
    const snapshot = toSnapshot([WORK_PANE], DEEP_TREE);

    expect(tmuxLocateUtil.toLocatedSession({ pid: 9001, snapshot })).toEqual({ matchedBy: 'pid', sessionName: 'work' });
  });

  it('names the pane whose own process is the pid', () => {
    const snapshot = toSnapshot([WORK_PANE], [[4101, 3900]]);

    expect(tmuxLocateUtil.toLocatedSession({ pid: 4101, snapshot })).toEqual({ matchedBy: 'pid', sessionName: 'work' });
  });

  it('prefers the pane nearest to the pid when tmux runs inside tmux', () => {
    const snapshot = toSnapshot(
      [toPaneRow({ pid: 100, sessionName: 'outer' }), toPaneRow({ pid: 200, sessionName: 'inner' })],
      [
        [300, 200],
        [200, 100],
        [100, 1],
      ]
    );

    expect(tmuxLocateUtil.toLocatedSession({ pid: 300, snapshot })).toEqual({ matchedBy: 'pid', sessionName: 'inner' });
  });

  it('stops at a pid of 1 or less, which is never a pane', () => {
    const snapshot = toSnapshot([toPaneRow({ pid: 1, sessionName: 'init' })], [[9001, 1]]);

    expect(tmuxLocateUtil.toLocatedSession({ pid: 9001, snapshot })).toBeNull();
    expect(tmuxLocateUtil.toLocatedSession({ pid: 1, snapshot })).toBeNull();
    expect(tmuxLocateUtil.toLocatedSession({ pid: 0, snapshot })).toBeNull();
  });

  it('walks at most maxParentHops parents upwards', () => {
    // The same bound as the desktop's own focus walk.
    expect(constant.tmux.locate.maxParentHops).toBe(12);
    const startPid = 5000;
    const maxHops = constant.tmux.locate.maxParentHops;
    const chainRows: [number, number][] = Array.from({ length: maxHops + 2 }, (_, hop) => {
      return [startPid - hop, startPid - hop - 1];
    });
    const paneAtLastHop = toSnapshot([toPaneRow({ pid: startPid - maxHops })], chainRows);
    const paneOneHopFurther = toSnapshot([toPaneRow({ pid: startPid - maxHops - 1 })], chainRows);

    expect(tmuxLocateUtil.toLocatedSession({ pid: startPid, snapshot: paneAtLastHop })).toEqual({
      matchedBy: 'pid',
      sessionName: 'work',
    });
    expect(tmuxLocateUtil.toLocatedSession({ pid: startPid, snapshot: paneOneHopFurther })).toBeNull();
  });

  it('ends a walk through a process table that loops', () => {
    const snapshot = toSnapshot([], [
      [700, 800],
      [800, 700],
    ]);

    expect(tmuxLocateUtil.toLocatedSession({ pid: 700, snapshot })).toBeNull();
  });

  it('falls back to the most recently active pane in the cwd when the pid sits under no pane', () => {
    const snapshot = toSnapshot(
      [WORK_PANE, OTHER_PANE, toPaneRow({ activity: 20, pid: 4301, sessionName: 'third' })],
      [[9001, 3900]]
    );

    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', pid: 9001, snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'other',
    });
  });

  it('falls back to the cwd when the pid already exited', () => {
    const snapshot = toSnapshot([WORK_PANE, OTHER_PANE], DEEP_TREE);

    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', pid: 9999, snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'other',
    });
    expect(tmuxLocateUtil.toLocatedSession({ pid: 9999, snapshot })).toBeNull();
  });

  it('uses the cwd as the locator when the link carries no pid', () => {
    const snapshot = toSnapshot([WORK_PANE], []);

    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'work',
    });
    // A pid the URL could not turn into a whole number is no pid.
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', pid: Number.NaN, snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'work',
    });
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', pid: 4101.5, snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'work',
    });
  });

  it('keeps the first listed pane when two in the cwd are equally active', () => {
    const snapshot = toSnapshot(
      [toPaneRow({ activity: 5, sessionName: 'first' }), toPaneRow({ activity: 5, pid: 4201, sessionName: 'second' })],
      []
    );

    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'first',
    });
  });

  it('matches the cwd as the exact string, without symlink or trailing-slash normalisation', () => {
    const snapshot = toSnapshot([toPaneRow({ currentPath: '/private/tmp/app' })], []);

    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/private/tmp/app', snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'work',
    });
    // tmux resolves pane_current_path through symlinks, so the same directory
    // named through its symlink does not match.
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/tmp/app', snapshot })).toBeNull();
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/private/tmp/app/', snapshot })).toBeNull();
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/private/tmp/ap', snapshot })).toBeNull();
  });

  it('names nothing when no pane matches', () => {
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/srv/elsewhere', snapshot: toSnapshot([WORK_PANE], DEEP_TREE) })).toBeNull();
    expect(tmuxLocateUtil.toLocatedSession({ pid: 9001, snapshot: EMPTY_SNAPSHOT })).toBeNull();
    // An empty cwd is no cwd: a pane whose directory is unknown does not match it.
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '', pid: 9001, snapshot: toSnapshot([toPaneRow({ currentPath: '' })], []) })).toBeNull();
  });

  it('lets the pid answer even when a more recently active pane sits in the cwd', () => {
    const snapshot = toSnapshot([WORK_PANE, OTHER_PANE], DEEP_TREE);

    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', pid: 70077, snapshot })).toEqual({
      matchedBy: 'pid',
      sessionName: 'work',
    });
  });

  it('never names a session by pid from an unusable process table', () => {
    // busybox: ps printed nothing usable, so nobody has a parent.
    const snapshot = toSnapshot([WORK_PANE, OTHER_PANE], []);

    expect(tmuxLocateUtil.toLocatedSession({ pid: 9001, snapshot })).toBeNull();
    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', pid: 9001, snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'other',
    });
    // The pane's own process needs no table.
    expect(tmuxLocateUtil.toLocatedSession({ pid: 4101, snapshot })).toEqual({ matchedBy: 'pid', sessionName: 'work' });
  });

  it('stops at a pid whose parent is unknown and answers by the cwd instead', () => {
    // A table that hides other users' processes (hidepid) ends at the first hidden ancestor.
    const snapshot = toSnapshot([WORK_PANE, OTHER_PANE], [[9001, 80088]]);

    expect(tmuxLocateUtil.toLocatedSession({ cwd: '/home/user/app', pid: 9001, snapshot })).toEqual({
      matchedBy: 'cwd',
      sessionName: 'other',
    });
    expect(tmuxLocateUtil.toLocatedSession({ pid: 9001, snapshot })).toBeNull();
  });
});
