export const constant = {
  app: {
    beecodeWebsiteUrl: 'https://beecode.rs',
    githubRepositoryUrl: 'https://github.com/beecode-rs/relay',
  },
  deviceKey: {
    accessGroup: 'com.beecode.devicekeys',
    itemKey: 'beecode-device-key',
    keychainService: 'com.beecode.devicekey',
  },
  font: {
    monoBoldFamily: 'jetBrainsMonoBold',
    monoRegularFamily: 'jetBrainsMonoRegular',
  },
  keyboard: {
    repeat: {
      // A held key waits this long before it repeats, so a slow tap stays one key.
      initialDelayMs: 400,
      intervalMs: 80,
    },
    sentinel: '\u200b',
  },
  server: {
    // No answer to the resume probe for this long means the connection died.
    connectionProbeTimeoutMs: 5000,
    defaultPort: 22,
  },
  terminal: {
    bg: '#000000',
    columns: {
      max: 500,
      min: 10,
    },
    fg: '#eeeeee',
    gridProbe: {
      charCount: 20,
      text: 'MMMMMMMMMMMMMMMMMMMM',
    },
    gesture: {
      autoScrollIntervalMs: 50,
      doubleTapMs: 300,
      doubleTapSlopPx: 10,
      longPressMs: 450,
      longPressSlopPx: 10,
      pinch: {
        stepInRatio: 1.2,
        stepOutRatio: 0.8,
      },
    },
    initialSize: {
      cols: 80,
      rows: 24,
    },
    rows: {
      max: 200,
      min: 4,
    },
    // Streaming output refreshes the screen at most once per this window.
    refreshIntervalMs: 32,
    // Rows are rendered in memoised groups of this many lines, so unchanged
    // scrollback is skipped as a group.
    rowsPerChunk: 50,
    selection: {
      // tmux history rows captured above the visible pane when a selection
      // starts; the cap bounds the exec payload and the scratch emulator.
      tmuxHistoryRows: 1000,
      bg: '#2b4a6f',
      fromActiveBg: '#57d95c',
      fromBg: '#2e6b32',
      toActiveBg: '#d98a57',
      toBg: '#7a4a2e',
    },
  },
  tmux: {
    // A focus link waits for the terminal to settle before it switches a
    // session, and after the switch on a connection it opened: the on-connect
    // attach is typed while the shell may still be running its rc. The
    // terminal is read this often, for at most this long, before the link
    // falls back to one login-shell listing.
    focusSettle: {
      pollIntervalMs: 250,
      timeoutMs: 8000,
    },
    locate: {
      // Parent hops followed upwards from a pid before its ancestry is given
      // up, so a process table that loops cannot keep the walk running.
      maxParentHops: 12,
    },
    ownClient: {
      // A typed attach takes a moment before tmux lists its client; a status
      // poll inside this window must not take the missing client for a shell
      // that left tmux.
      attachGraceMs: 5000,
      // Parent hops followed upwards before an ancestry is given up, so a
      // process table that loops cannot keep the walk running.
      maxParentHops: 12,
    },
    // Exec channels run a non-interactive shell whose PATH often lacks user-installed
    // tmux (Linuxbrew, Homebrew), so a bare `tmux` resolves to an older system build
    // that cannot talk to the running server ("server exited unexpectedly"). Login
    // shells have the opposite problem: their PATH resolves a user-installed tmux
    // newer than the running server, and a version-skewed client fails the terminal
    // handshake ("open terminal failed: not a terminal"). Every tmux invocation -
    // exec, login shell, or interactive - must prefer the running server's own
    // binary, then common package-manager dirs, then the system PATH. Must stay free
    // of single quotes - it is embedded in `sh -c '...'`.
    pathPrelude:
      'PATH=/home/linuxbrew/.linuxbrew/bin:/opt/homebrew/bin:/usr/local/bin:/opt/local/bin:${PATH:-/usr/bin:/bin}; ' +
      'relay_tmux_exe=$(readlink "/proc/$(pgrep -u "$(id -u)" -x "tmux: server" 2>/dev/null | head -n 1)/exe" 2>/dev/null); ' +
      'if [ -x "$relay_tmux_exe" ]; then PATH=$(dirname "$relay_tmux_exe"):$PATH; fi; export PATH;',
    sessionStatus: {
      // How long a bell keeps its session dot blinking orange.
      bellPulseMs: 15000,
      // Blink toggle rate; a timer toggles two fixed styles instead of
      // animating a color, which would repaint every frame.
      blinkIntervalMs: 1000,
      // No output for this long, and nothing running, empties the dot of the
      // open session; every other session without a process is already empty.
      idleMs: 300000,
      // A session must work at least this long to be marked finished later.
      minWorkingMs: 2000,
      // A server with nothing working is polled at the slowest rate after this
      // many polls in a row changed nothing.
      pollBackoffAfterUnchangedCount: 3,
      // Servers due within this window share one wakeup of the radio.
      pollCoalesceMs: 250,
      // Poll rates per connected server while the app is active: the drawer is
      // open, it is closed, and it is closed over a quiet server.
      pollIntervalBackoffMs: 15000,
      pollIntervalClosedMs: 5000,
      pollIntervalMs: 2000,
      // The remote process tree (`ps`) is sampled at most this often.
      processTreeSampleMs: 10000,
      // Output younger than this keeps a session with a running process blinking.
      workingMs: 60000,
    },
  },
  update: {
    apkAssetNameSuffix: '.apk',
    github: {
      latestReleaseApiUrl: 'https://api.github.com/repos/beecode-rs/relay/releases/latest',
      rateLimitRemainingHeader: 'x-ratelimit-remaining',
      rateLimitResetHeader: 'x-ratelimit-reset',
    },
  },
} as const;
