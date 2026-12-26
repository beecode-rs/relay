import { constant } from '@/constants/constant';
import { tmuxClientUtil } from '@/services/terminal/tmux-client';
import type { TmuxProcessSnapshot } from '@/services/terminal/tmux-client';

// The asking exec (510) under the connection's sshd (801), next to this
// app's interactive shell (300) and its tmux client (310). Another
// connection (802) holds another device's terminal, a dropped connection's
// shell (350) was reparented to init, and a desktop terminal (900) hangs
// under init as well.
const OWN_TTY_TABLE = [
  'self=510',
  'R:1 0 ?',
  'R:800 1 ?',
  'R:801 800 ?',
  'R:802 800 ?',
  'R:300 801 pts/7',
  'R:310 300 pts/7',
  'R:510 500 ?',
  'R:500 801 ?',
  'R:400 802 pts/3',
  'R:350 1 pts/5',
  'R:900 1 pts/9',
].join('\n');

const toSnapshot = (stdout: string): TmuxProcessSnapshot => {
  return tmuxClientUtil.parse({ stdout });
};

describe('tmuxClientUtil.toOwnTtyScript', () => {
  it('names the asking shell and lists the process table with terminals in one posix shell run', () => {
    const script = tmuxClientUtil.toOwnTtyScript();

    expect(script).toBe(
      `sh -c '${constant.tmux.pathPrelude} echo self=$$; ps ax -o pid=,ppid=,tty= 2>/dev/null | sed "s/^ */R:/"; true'`
    );
  });

  it('keeps the inner script free of single quotes', () => {
    const inner = tmuxClientUtil.toOwnTtyScript().slice("sh -c '".length, -1);

    expect(inner).not.toContain("'");
  });
});

describe('tmuxClientUtil.parse', () => {
  it('reads the asking pid and every process with its parent and terminal', () => {
    expect(toSnapshot('self=510\r\nR:510 500 ?\r\nR:300 801 pts/7\r\n')).toEqual({
      processRows: [
        { parentPid: 500, pid: 510, tty: '' },
        { parentPid: 801, pid: 300, tty: 'pts/7' },
      ],
      selfPid: 510,
    });
  });

  it('reads every spelling of "no terminal" as none, on macOS too', () => {
    const { processRows } = toSnapshot('R:1 0 ??\nR:2 1 -\nR:3 1 ?\nR:4 1 ttys003\n');

    expect(processRows.map((row) => row.tty)).toEqual(['', '', '', 'ttys003']);
  });

  it('drops rows that are not a pid, a parent and a terminal, as a busybox ps prints', () => {
    const { processRows, selfPid } = toSnapshot('self=510\nPID USER TIME COMMAND\nR:usage: ps\nR:300 801\n');

    expect(processRows).toEqual([]);
    expect(selfPid).toBe(510);
  });

  it('drops a terminal name that would not be safe inside a shell script', () => {
    const { processRows } = toSnapshot('R:300 801 pts/7;rm\n');

    expect(processRows).toEqual([{ parentPid: 801, pid: 300, tty: '' }]);
  });

  it('reports no asking pid when the run did not name itself', () => {
    expect(toSnapshot('').selfPid).toBeNull();
    expect(toSnapshot('R:300 801 pts/7\n').selfPid).toBeNull();
  });
});

describe('tmuxClientUtil.toOwnTty', () => {
  it("names the terminal of this connection's shell, not another connection's or a desktop's", () => {
    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot(OWN_TTY_TABLE) })).toBe('pts/7');
  });

  it('prefers the shell over a pseudo terminal some program started below it, whatever the table order', () => {
    const table = [
      'self=510',
      'R:510 500 ?',
      'R:500 801 ?',
      'R:320 300 pts/12',
      'R:330 320 pts/12',
      'R:300 801 pts/7',
    ].join('\n');

    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot(table) })).toBe('pts/7');
  });

  it('finds it through an exec that runs several shells deep', () => {
    const table = ['self=511', 'R:511 510 ?', 'R:510 509 ?', 'R:509 801 ?', 'R:300 801 pts/7'].join('\n');

    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot(table) })).toBe('pts/7');
  });

  it('still finds it when a login wrapper sits between the connection and the shell', () => {
    const table = ['self=510', 'R:510 801 ?', 'R:801 800 ?', 'R:700 801 ?', 'R:300 700 pts/7'].join('\n');

    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot(table) })).toBe('pts/7');
  });

  it('names none when the run did not name itself', () => {
    const snapshot = toSnapshot(OWN_TTY_TABLE.replace('self=510\n', ''));

    expect(tmuxClientUtil.toOwnTty({ snapshot })).toBeNull();
  });

  it('names none from an unusable process table', () => {
    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot('self=510\nps: unrecognized option\n') })).toBeNull();
  });

  it('names none when the connection has no process with a terminal', () => {
    const table = ['self=510', 'R:510 500 ?', 'R:500 801 ?', 'R:400 802 pts/3', 'R:900 1 pts/9'].join('\n');

    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot(table) })).toBeNull();
  });

  it('still finds it when the connection\'s sshd has no row of its own, as under a ps that hides other users', () => {
    const table = ['self=510', 'R:510 500 ?', 'R:500 801 ?', 'R:300 801 pts/7', 'R:900 1 pts/9'].join('\n');

    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot(table) })).toBe('pts/7');
  });

  it('ends a walk through a process table that loops', () => {
    const table = ['self=510', 'R:510 500 ?', 'R:500 510 ?', 'R:300 900 pts/7', 'R:900 300 pts/7'].join('\n');

    expect(tmuxClientUtil.toOwnTty({ snapshot: toSnapshot(table) })).toBeNull();
  });
});

describe('tmuxClientUtil terminal names', () => {
  it('reads a tmux path and a ps name as the same terminal', () => {
    expect(tmuxClientUtil.isSameTty('/dev/pts/7', 'pts/7')).toBe(true);
    expect(tmuxClientUtil.isSameTty('/dev/pts/7', '/dev/pts/7')).toBe(true);
    expect(tmuxClientUtil.isSameTty('/dev/pts/7', 'pts/3')).toBe(false);
  });

  it('strips and adds the device prefix once', () => {
    expect(tmuxClientUtil.toTtyName('/dev/ttys003')).toBe('ttys003');
    expect(tmuxClientUtil.toTtyName('ttys003')).toBe('ttys003');
    expect(tmuxClientUtil.toTtyPath('ttys003')).toBe('/dev/ttys003');
    expect(tmuxClientUtil.toTtyPath('/dev/tty1')).toBe('/dev/tty1');
  });
});
