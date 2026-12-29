import { tmuxAttachUtil } from '@/services/terminal/tmux-attach';
import { constant } from '@/constants/constant';

describe('tmuxAttachUtil.toDetachScript', () => {
  it('detaches the newest tmux client, the fallback without an own terminal', () => {
    const script = tmuxAttachUtil.toDetachScript();

    expect(script).toContain('tmux list-clients -F "#{client_tty} #{client_session}"');
    expect(script).toContain('tail -n 1');
    expect(script).toContain('tmux detach-client -t "$relay_tmux_tty"');
  });

  it('detaches only the client on the own terminal, named by tmux by path or by name', () => {
    const script = tmuxAttachUtil.toDetachScript({ tty: 'pts/7' });

    expect(script).toContain('relay_tmux_tty=$(tmux list-clients -F "#{client_tty}" 2>/dev/null | grep -x -e "/dev/pts/7" -e "pts/7")');
    expect(script).not.toContain('tail -n 1');
    expect(script).toContain('tmux detach-client -t "$relay_tmux_tty"');
    expect(script).toContain('echo tmux-detach=none');
  });

  it('echoes distinct markers for the detached and no-client outcomes', () => {
    const script = tmuxAttachUtil.toDetachScript();

    expect(script).toContain('echo tmux-detach=detached');
    expect(script).toContain('echo tmux-detach=none');
  });

  it('skips control-mode clients, which have no terminal, in the newest-client fallback', () => {
    expect(tmuxAttachUtil.toDetachScript()).toContain('grep -v "^ " | tail -n 1');
    expect(tmuxAttachUtil.toFocusScript({ sessionName: 'work' })).toContain('grep -v "^ " | tail -n 1');
    expect(tmuxAttachUtil.toScrollScript({ rows: -1 })).toContain('grep -v "^ " | tail -n 1');
    expect(tmuxAttachUtil.toCaptureScript({ historyRows: 10 })).toContain('grep -v "^ " | tail -n 1');
  });

  it('resolves tmux through the shared PATH prelude so a user-installed tmux wins', () => {
    const script = tmuxAttachUtil.toDetachScript();

    expect(script).toContain(`sh -c '${constant.tmux.pathPrelude} relay_tmux_tty=`);
  });
});

describe('tmuxAttachUtil.toDetachOutcome', () => {
  it('reads the detached marker from stdout', () => {
    const outcome = tmuxAttachUtil.toDetachOutcome({ stdout: 'tmux-detach=detached\n' });

    expect(outcome).toEqual({ kind: 'detached' });
  });

  it('reads the no-client marker from stdout', () => {
    const outcome = tmuxAttachUtil.toDetachOutcome({ stdout: 'tmux-detach=none\r\n' });

    expect(outcome).toEqual({ kind: 'none' });
  });

  it('reports unknown when no marker is printed', () => {
    const outcome = tmuxAttachUtil.toDetachOutcome({ stdout: '' });

    expect(outcome).toEqual({ kind: 'unknown' });
  });
});

describe('tmuxAttachUtil.toCommand', () => {
  it('attaches to the last used session and creates one only when none exists', () => {
    const command = tmuxAttachUtil.toCommand({});

    expect(command).toBe(
      `${constant.tmux.pathPrelude} tmux attach-session 2>/dev/null || tmux new-session -A -s s-01`
    );
  });

  it('resolves tmux through the shared PATH prelude so the running server builds the client', () => {
    const command = tmuxAttachUtil.toCommand({});

    expect(command.startsWith(constant.tmux.pathPrelude)).toBe(true);
    expect(command).toContain('tmux attach-session');
  });

  it('creates s-01 with attach fallback so a duplicate name cannot fail', () => {
    const command = tmuxAttachUtil.toCommand({});

    expect(command).toContain('tmux new-session -A -s s-01');
  });

  it('starts the created session in the given start path', () => {
    const command = tmuxAttachUtil.toCommand({ startPath: '/srv/app' });

    expect(command).toContain("tmux new-session -A -s s-01 -c '/srv/app'");
  });

  it('omits the start directory for an empty start path', () => {
    const command = tmuxAttachUtil.toCommand({ startPath: '   ' });

    expect(command).not.toContain(' -c ');
  });

  it('tries the remembered session first and falls back to the last used session', () => {
    const command = tmuxAttachUtil.toCommand({ preferredSessionName: 'work' });

    expect(command).toBe(
      `${constant.tmux.pathPrelude} tmux attach-session -t work 2>/dev/null || tmux attach-session 2>/dev/null || tmux new-session -A -s s-01`
    );
  });

  it('falls back to the last used session when the remembered session is gone', () => {
    const command = tmuxAttachUtil.toCommand({ preferredSessionName: 'work' });

    expect(command).toContain('tmux attach-session -t work 2>/dev/null || tmux attach-session 2>/dev/null');
  });

  it('shell quotes an unsafe remembered session name', () => {
    const command = tmuxAttachUtil.toCommand({ preferredSessionName: "my session's" });

    expect(command).toContain("tmux attach-session -t 'my session'\\''s' 2>/dev/null");
  });

  it('ignores a blank remembered session name', () => {
    const command = tmuxAttachUtil.toCommand({ preferredSessionName: '   ' });

    expect(command).not.toContain('attach-session -t ');
  });
});

describe('tmuxAttachUtil.toAttachSessionCommand', () => {
  it('attaches to the named session', () => {
    const command = tmuxAttachUtil.toAttachSessionCommand({ sessionName: 'work' });

    expect(command).toBe(`${constant.tmux.pathPrelude} tmux attach-session -t work`);
  });

  it('single quotes session names with shell unsafe characters', () => {
    const command = tmuxAttachUtil.toAttachSessionCommand({ sessionName: 'my session' });

    expect(command).toBe(`${constant.tmux.pathPrelude} tmux attach-session -t 'my session'`);
  });
});

describe('tmuxAttachUtil.toCreateSessionScript', () => {
  it('creates the session detached over the exec channel', () => {
    const script = tmuxAttachUtil.toCreateSessionScript({ sessionName: 's02' });

    expect(script).toBe(`sh -c '${constant.tmux.pathPrelude} tmux new-session -d -s s02'`);
  });

  it('re-escapes quoted session names so they survive the sh -c wrapper', () => {
    const script = tmuxAttachUtil.toCreateSessionScript({ sessionName: 'my session' });

    expect(script).toBe(`sh -c '${constant.tmux.pathPrelude} tmux new-session -d -s '\\''my session'\\'''`);
  });

  it('starts the session in the given start path', () => {
    const script = tmuxAttachUtil.toCreateSessionScript({ sessionName: 'work', startPath: '/home/user' });

    expect(script).toBe(
      `sh -c '${constant.tmux.pathPrelude} tmux new-session -d -s work -c '\\''/home/user'\\'''`
    );
  });

  it('re-escapes quoted start paths for the sh -c wrapper', () => {
    const script = tmuxAttachUtil.toCreateSessionScript({ sessionName: 'work', startPath: '/opt/my app' });

    expect(script).toBe(`sh -c '${constant.tmux.pathPrelude} tmux new-session -d -s work -c '\\''/opt/my app'\\'''`);
  });

  it('omits the start directory without a start path', () => {
    const script = tmuxAttachUtil.toCreateSessionScript({ sessionName: 'work' });

    expect(script).not.toContain('tmux new-session -d -s work -c');
  });
});

describe('tmuxAttachUtil.toFocusScript', () => {
  it('switches the newest tmux client to the named session, the fallback without an own terminal', () => {
    const script = tmuxAttachUtil.toFocusScript({ sessionName: 'work' });

    expect(script).toContain('relay_tmux_name=work');
    expect(script).toContain('tmux list-clients -F "#{client_tty} #{client_session}"');
    expect(script).toContain('tail -n 1');
    expect(script).toContain('tmux switch-client -c "$relay_tmux_tty" -t "$relay_tmux_name"');
  });

  it('switches only the client on the own terminal to the named session, whoever attached after it', () => {
    const script = tmuxAttachUtil.toFocusScript({ sessionName: 'work', tty: 'pts/7' });

    expect(script).toContain('relay_tmux_name=work');
    expect(script).toContain('relay_tmux_tty=$(tmux list-clients -F "#{client_tty}" 2>/dev/null | grep -x -e "/dev/pts/7" -e "pts/7")');
    expect(script).not.toContain('tail -n 1');
    expect(script).toContain('tmux switch-client -c "$relay_tmux_tty" -t "$relay_tmux_name"');
    expect(script).toContain('echo tmux-focus=detached');
  });

  it('keeps the sh -c body free of single quotes with an own terminal', () => {
    const script = tmuxAttachUtil.toFocusScript({ sessionName: 'work', tty: 'pts/7' });
    const body = script.slice(script.indexOf("sh -c '") + "sh -c '".length, -1);

    expect(script.endsWith("'")).toBe(true);
    expect(body).not.toContain("'");
  });

  it('echoes distinct markers for the switched and detached outcomes', () => {
    const script = tmuxAttachUtil.toFocusScript({ sessionName: 'work' });

    expect(script).toContain('echo tmux-focus=switched');
    expect(script).toContain('echo tmux-focus=detached');
  });

  it('shell quotes an unsafe session name as an environment assignment', () => {
    const script = tmuxAttachUtil.toFocusScript({ sessionName: 'my session' });

    expect(script).toContain("relay_tmux_name='\\''my session'\\''");
  });

  it('resolves tmux through the shared PATH prelude so a user-installed tmux wins', () => {
    const script = tmuxAttachUtil.toFocusScript({ sessionName: 'work' });

    expect(script).toContain(`sh -c '${constant.tmux.pathPrelude} relay_tmux_tty=`);
  });
});

describe('tmuxAttachUtil.toFocusOutcome', () => {
  it('reads the switched marker from stdout', () => {
    const outcome = tmuxAttachUtil.toFocusOutcome({ stdout: 'tmux-focus=switched\n' });

    expect(outcome).toEqual({ kind: 'switched' });
  });

  it('reads the detached marker from stdout', () => {
    const outcome = tmuxAttachUtil.toFocusOutcome({ stdout: 'tmux-focus=detached\r\n' });

    expect(outcome).toEqual({ kind: 'detached' });
  });

  it('reports unknown when no marker is printed', () => {
    const outcome = tmuxAttachUtil.toFocusOutcome({ stdout: '' });

    expect(outcome).toEqual({ kind: 'unknown' });
  });
});

describe('tmuxAttachUtil.toKillSessionScript', () => {
  it('kills the named session by target over the exec channel', () => {
    const script = tmuxAttachUtil.toKillSessionScript({ sessionName: 'work' });

    expect(script).toBe(`sh -c '${constant.tmux.pathPrelude} tmux kill-session -t work'`);
  });

  it('re-escapes quoted session names so they survive the sh -c wrapper', () => {
    const script = tmuxAttachUtil.toKillSessionScript({ sessionName: 'my session' });

    expect(script).toBe(`sh -c '${constant.tmux.pathPrelude} tmux kill-session -t '\\''my session'\\'''`);
  });
});

describe('tmuxAttachUtil.toRenameSessionScript', () => {
  it('renames the session by target over the exec channel', () => {
    const script = tmuxAttachUtil.toRenameSessionScript({ nextSessionName: 'play', sessionName: 'work' });

    expect(script).toBe(`sh -c '${constant.tmux.pathPrelude} tmux rename-session -t work play'`);
  });

  it('round-trips shell-quoted session names through the sh -c wrapper', () => {
    const script = tmuxAttachUtil.toRenameSessionScript({
      nextSessionName: 'my session',
      sessionName: "bob's",
    });
    const body = script.slice(script.indexOf("sh -c '") + "sh -c '".length, -1);
    const innerScript = body.replaceAll("'\\''", "'");

    expect(innerScript).toBe(`${constant.tmux.pathPrelude} tmux rename-session -t 'bob'\\''s' 'my session'`);
  });
});

describe('tmuxAttachUtil.toNextSessionName', () => {
  it('starts at s-01 when no sessions exist', () => {
    const sessionName = tmuxAttachUtil.toNextSessionName({ sessionNames: [] });

    expect(sessionName).toBe('s-01');
  });

  it('continues after the highest default-numbered session', () => {
    const sessionName = tmuxAttachUtil.toNextSessionName({ sessionNames: ['s-01', 's-02'] });

    expect(sessionName).toBe('s-03');
  });

  it('ignores custom names and gaps in the numbering', () => {
    const sessionName = tmuxAttachUtil.toNextSessionName({ sessionNames: ['work', 's-01', 's-04'] });

    expect(sessionName).toBe('s-05');
  });

  it('ignores legacy default names that lack the hyphen', () => {
    const sessionName = tmuxAttachUtil.toNextSessionName({ sessionNames: ['s01', 's02'] });

    expect(sessionName).toBe('s-01');
  });
});

describe('tmuxAttachUtil.toScrollScript', () => {
  it('builds a scroll-up script that enters copy mode with exit-at-bottom and scrolls N lines', () => {
    const script = tmuxAttachUtil.toScrollScript({ rows: -3 });

    expect(script).toContain('tmux list-clients -F "#{client_tty} #{client_session}"');
    expect(script).toContain('tail -n 1');
    expect(script).toContain('cut -d" " -f2');
    expect(script).toContain("tmux copy-mode -e -t \"$relay_tmux_session\"");
    expect(script).toContain("tmux send-keys -t \"$relay_tmux_session\" -X -N 3 scroll-up");
    expect(script).toContain('echo tmux-scroll=scrolled');
  });

  it('builds a scroll-down script that only scrolls while the pane is in copy mode', () => {
    const script = tmuxAttachUtil.toScrollScript({ rows: 2 });

    expect(script).not.toContain('copy-mode');
    expect(script).toContain("tmux send-keys -t \"$relay_tmux_session\" -X -N 2 scroll-down");
    expect(script).toContain('echo tmux-scroll=live');
  });

  it.each([-3, 2])('keeps the sh -c body free of single quotes that would end it early (rows %i)', (rows) => {
    const script = tmuxAttachUtil.toScrollScript({ rows });
    const body = script.slice(script.indexOf("sh -c '") + "sh -c '".length, -1);

    expect(script.endsWith("'")).toBe(true);
    expect(body).not.toContain("'");
  });

  it('resolves tmux through the shared PATH prelude so a user-installed tmux wins', () => {
    const script = tmuxAttachUtil.toScrollScript({ rows: -1 });

    expect(script).toContain(`sh -c '${constant.tmux.pathPrelude} relay_tmux_line=`);
  });

  it('echoes the no-client marker when no client is attached', () => {
    const script = tmuxAttachUtil.toScrollScript({ rows: -1 });

    expect(script).toContain('echo tmux-scroll=none');
  });

  it('scrolls the session of the client on the own terminal, not the newest client', () => {
    const script = tmuxAttachUtil.toScrollScript({ rows: -3, tty: 'pts/7' });

    expect(script).toContain(
      'relay_tmux_line=$(tmux list-clients -F "#{client_tty} #{client_session}" 2>/dev/null | grep -e "^/dev/pts/7 " -e "^pts/7 ");'
    );
    expect(script).not.toContain('tail -n 1');
    expect(script).toContain('echo tmux-scroll=none');
  });
});

describe('tmuxAttachUtil.toScrollOutcome', () => {
  it('maps the scrolled, live, and missing markers', () => {
    expect(tmuxAttachUtil.toScrollOutcome({ stdout: 'tmux-scroll=scrolled' })).toEqual({ kind: 'scrolled' });
    expect(tmuxAttachUtil.toScrollOutcome({ stdout: 'tmux-scroll=live' })).toEqual({ kind: 'live' });
    expect(tmuxAttachUtil.toScrollOutcome({ stdout: '' })).toEqual({ kind: 'none' });
  });
});

describe('tmuxAttachUtil.toSessionPathScript', () => {
  it('reads the working directory of the target session pane', () => {
    const script = tmuxAttachUtil.toSessionPathScript({ sessionName: 'work' });

    expect(script).toBe(
      `${constant.tmux.pathPrelude} tmux display-message -p -t work '#{pane_current_path}'`
    );
  });

  it('quotes session names that are not shell-safe', () => {
    const script = tmuxAttachUtil.toSessionPathScript({ sessionName: 'my session' });

    expect(script).toContain(`-t 'my session' '#{pane_current_path}'`);
  });
});

describe('tmuxAttachUtil.toSessionPathOf', () => {
  it('trims the first stdout line', () => {
    expect(tmuxAttachUtil.toSessionPathOf({ stdout: '/srv/app\r\n' })).toBe('/srv/app');
  });

  it('skips leading empty lines', () => {
    expect(tmuxAttachUtil.toSessionPathOf({ stdout: '\n/srv/app\n' })).toBe('/srv/app');
  });

  it('returns null without any output', () => {
    expect(tmuxAttachUtil.toSessionPathOf({ stdout: '' })).toBeNull();
    expect(tmuxAttachUtil.toSessionPathOf({ stdout: '\n \n' })).toBeNull();
  });
});

describe('tmuxAttachUtil.toFolderSessionName', () => {
  it.each([
    { name: 'relay', path: '/home/user/relay' },
    { name: 'relay', path: '/home/user/relay/' },
    { name: 'my_app_v2', path: '/srv/my.app:v2' },
    { name: null, path: '/' },
  ])('names $path as $name', ({ name, path }) => {
    expect(tmuxAttachUtil.toFolderSessionName({ path })).toBe(name);
  });
});

describe('tmuxAttachUtil.toCloneSessionName', () => {
  it('numbers the first clone of a session without a number', () => {
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'work', sessionNames: [] })).toBe('work-01');
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'my-work', sessionNames: ['my-work'] })).toBe(
      'my-work-01'
    );
  });

  it('continues the number run of the source session', () => {
    expect(
      tmuxAttachUtil.toCloneSessionName({ sessionName: 'work-01', sessionNames: ['work-01', 'work-02'] })
    ).toBe('work-03');
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 's-01', sessionNames: ['s-01', 's-02'] })).toBe('s-03');
  });

  it('takes the smallest free number above the source number', () => {
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'work', sessionNames: ['work', 'work-01'] })).toBe(
      'work-02'
    );
    expect(
      tmuxAttachUtil.toCloneSessionName({ sessionName: 'work-01', sessionNames: ['work-01', 'work-03'] })
    ).toBe('work-02');
  });

  it('never suggests a number below the source number', () => {
    expect(
      tmuxAttachUtil.toCloneSessionName({ sessionName: 'work-05', sessionNames: ['work-01', 'work-02'] })
    ).toBe('work-06');
  });

  it('keeps the width of the source number and grows it only when needed', () => {
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'work-05', sessionNames: [] })).toBe('work-06');
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'work-9', sessionNames: ['work-9'] })).toBe('work-10');
  });

  it('treats a digit run without a hyphen as part of the name', () => {
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'work01', sessionNames: [] })).toBe('work01-01');
  });

  it('ignores unrelated session names and non-numeric suffixes', () => {
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'work', sessionNames: ['other-01'] })).toBe('work-01');
    expect(tmuxAttachUtil.toCloneSessionName({ sessionName: 'work', sessionNames: ['work-7x'] })).toBe('work-01');
  });
});

describe('tmuxAttachUtil.toCaptureScript', () => {
  it('captures the newest client pane with SGR codes from above the copy-mode window', () => {
    const script = tmuxAttachUtil.toCaptureScript({ historyRows: 1000 });
    expect(script).toContain('tail -n 1');
    expect(script).toContain('#{pane_id} #{pane_top} #{pane_left} #{pane_width} #{pane_height} #{scroll_position}');
    expect(script).toContain('capture-pane -p -e -t "$1" -S -$((${6:-0} + 1000))');
  });

  it('captures the pane of the client on the own terminal, not the newest client', () => {
    const script = tmuxAttachUtil.toCaptureScript({ historyRows: 1000, tty: 'pts/7' });
    expect(script).toContain('grep -e "^/dev/pts/7 " -e "^pts/7 "');
    expect(script).not.toContain('tail -n 1');
    expect(script).toContain('capture-pane -p -e -t "$1" -S -$((${6:-0} + 1000))');
  });

  it('keeps the inner script free of single quotes with an own terminal', () => {
    const script = tmuxAttachUtil.toCaptureScript({ historyRows: 10, tty: 'pts/7' });
    const inner = script.slice("sh -c '".length, -1);
    expect(inner).not.toContain("'");
  });

  it('keeps the inner script free of single quotes that would end the sh -c wrapper', () => {
    const script = tmuxAttachUtil.toCaptureScript({ historyRows: 10 });
    const inner = script.slice("sh -c '".length, -1);
    expect(inner).not.toContain("'");
  });
});

describe('tmuxAttachUtil.toCaptureOutcome', () => {
  it('parses the geometry and the captured rows', () => {
    expect(
      tmuxAttachUtil.toCaptureOutcome({ stdout: 'tmux-capture=1 2 40 2 5\nh-1\nlive-1\nlive-2\n' })
    ).toEqual({
      historyRowCount: 1,
      lines: ['h-1', 'live-1', 'live-2'],
      paneHeight: 2,
      paneLeft: 2,
      paneTop: 1,
      paneWidth: 40,
      scrollPosition: 5,
    });
  });

  it('reads an empty scroll position as a pane outside copy-mode', () => {
    const capture = tmuxAttachUtil.toCaptureOutcome({ stdout: 'tmux-capture=0 0 40 1 \nlive-1\n' });
    expect(capture?.scrollPosition).toBe(0);
    expect(capture?.lines).toEqual(['live-1']);
  });

  it('keeps blank rows inside the capture', () => {
    const capture = tmuxAttachUtil.toCaptureOutcome({ stdout: 'tmux-capture=0 0 40 3\na\n\n\n' });
    expect(capture?.lines).toEqual(['a', '', '']);
  });

  it('returns null without a marker, with broken geometry, or with fewer rows than the pane', () => {
    expect(tmuxAttachUtil.toCaptureOutcome({ stdout: '' })).toBeNull();
    expect(tmuxAttachUtil.toCaptureOutcome({ stdout: 'tmux-capture=x 0 40 1\nrow\n' })).toBeNull();
    expect(tmuxAttachUtil.toCaptureOutcome({ stdout: 'tmux-capture=0 0 40 3\nrow\n' })).toBeNull();
  });
});
