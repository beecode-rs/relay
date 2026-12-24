# tmux session status: handoff from tmux-companion to Relay

Reference implementation: `tmux-companion` at `/Users/milos/code/tmux-companion` (uncommitted working tree, December 2026).
This document is the input for bringing the same session status dots to Relay.

Status in Relay: the dots shipped in v0.6.0 and the legend (section 4.4) was added after that. Sections 2 to 5 are now reference material for both apps: Relay keeps its thresholds in `constant.tmux.sessionStatus`, uses `:` separated rows with a section prefix instead of tabs and tags, and runs each tmux list as its own invocation.

Verified against tmux 3.8a on macOS (local) and tmux 3.6 on Linux (`ai-box.lan`). Source of tmux 3.3a through 3.8a was read for every tmux behavior listed below.

## 1. Requests and what was done

| # | Request | Outcome |
|---|---|---|
| 1 | Explain the green dot next to a session | It was `session_attached > 0`. It also counted the app's own background tmux client, so one session per server was always green. |
| 2 | List which states can be tracked | Delivered a list of exact facts, time based facts, and heuristics. |
| 3 | Track 7 states: attached here, attached elsewhere, both, program in foreground, bell, idle, open session | Done. Two clarifications were chosen by the owner: the open session gets a green fill, and idle means no output for 5 minutes. |
| 4 | Thicker ring, 1 px gap, bigger dot, half green half orange ring | Done. Dot is 16 px, ring 3 px, gap 1 px. |
| 5 | Light blue when a command runs, pulsing light blue when output is under 60 s old (setting) | Done, then changed by request 6. |
| 6 | A running shell script showed no light blue | The fill was keyed on tmux's foreground process name, which is `bash` for a script, the same as an idle prompt. The fill now follows screen output only. |
| 7 | "Sometimes I don't see any dot", asked for options | Options A to F were offered. The owner chose A, B, C. All three are done. |
| 8 | Is this a performance hit? | Measured. The status check is cheap, the pulse was not. The pulse was replaced by a timer driven blink. |
| 9 | This handoff | This document. |
| 10 | A legend for the ring and dot, place to be chosen | Done as a collapsible bar at the bottom of the session list. See section 4.4. |
| 11 | Blue and blinking dots on sessions where nothing runs | The fill followed output alone, and a shell redraws its prompt when its pane is focused or resized. Light blue now needs a running process; output only decides whether a running session blinks. Done in both apps. |

## 2. Signals read from tmux

### 2.1 One listing command per poll

tmux runs several commands in one process when they are separated by `;`. Every line is tagged by its section, so the output is trivial to split.

```
tmux list-sessions -F 'S<TAB>#{session_name}<TAB>#{session_windows}<TAB>#{session_attached}<TAB>#{session_last_attached}' ; \
    list-panes    -a -F 'P<TAB>#{session_name}<TAB>#{window_activity}<TAB>#{window_bell_flag}<TAB>#{pane_pid}<TAB>#{pane_dead}' ; \
    list-clients  -F 'C<TAB>#{client_tty}<TAB>#{client_session}<TAB>#{client_activity}'
```

`<TAB>` is a real tab character. tmux does not interpret `\t`.

| Field | Meaning |
|---|---|
| `session_name`, `session_windows` | Name and window count |
| `session_attached` | Number of attached clients, includes control mode clients |
| `session_last_attached` | Unix seconds, empty for a never attached session |
| `window_activity` | Unix seconds of the last output in that window. One second resolution. |
| `window_bell_flag` | `1` after a bell that nobody has cleared yet |
| `pane_pid` | Process id of the shell in the pane |
| `pane_dead` | `1` when that process has exited |
| `client_tty`, `client_session`, `client_activity` | One row per attached client |

Rules for the rows:

- Control mode clients have an empty `client_tty`. Drop those rows.
- Per session: `lastOutputAtMs` is the maximum `window_activity` over its panes times 1000, `hasBell` is any pane with a bell flag, `panePids` are the pids of the panes that are not dead.
- A session has `isAttachedByApp` when a client row with the app's own tty sits on it, and `isAttachedElsewhere` when any other client row does.

Empty and error outputs:

| stderr | Meaning | Treat as |
|---|---|---|
| `no server running on <socket>` | Server is gone | Empty lists |
| `error connecting to <socket> (No such file or directory)` | Socket file is missing | Error |
| `no sessions`, `no clients` | Nothing to list | Empty lists |
| `no current target` | Live server with zero sessions rejects `list-panes` and `list-clients` | Empty lists |
| anything else with a non zero exit | Real failure, for example an ssh error | Error |

Only treat output as empty when stdout is also empty.

### 2.2 Process tree, for "something is running"

```
ps -A -o ppid=
```

One parent pid per line, header suppressed. A session is running when any of its live `panePids` appears in that list. In other words, the pane's shell has at least one child process.

- Works on macOS and Linux (procps). A header line or junk parses to nothing.
- Background jobs count as running. A server started with `&` keeps its session "running".
- The result is cached for 10 s per server. A failed lookup counts as "nothing running" and is retried on the next sample.

The foreground command is a second signal, read in the same `list-panes` run: `#{pane_current_command}`. A live pane whose foreground command is not a shell counts as running. The name is compared against a list of shell names (`sh`, `bash`, `dash`, `zsh`, `fish` and so on) after a leading dash (a login shell) and any directory part are removed. This covers a pane that was started with a command, such as `tmux new-session htop`: that program is the pane's own process, so it is nobody's child and the process tree alone misses it.

### 2.3 Verified tmux behavior that matters

| Finding | Evidence | Consequence |
|---|---|---|
| `session_activity` is not output. It only moves on client attach, key press and resume. | Source, `session_update_activity` call sites, 3.3a to 3.8a | Use `window_activity` for output. |
| `window_activity` is updated on every pane output. | Source, `input_parse_buffer` | This is the "text changed on screen" signal, on every version checked. |
| `pane_current_command` reports `bash` while a shell script runs, identical to an idle prompt. | Measured on macOS and on `ai-box` | Not sufficient on its own. It is kept as a second signal (section 2.2); the process tree is what finds a script. |
| A bell is flagged only when the window is not the current window of its session, or the session has no attached clients. | Source, `alerts_check_bell` | A bell in a window that someone is viewing is invisible to this method. |
| The bell flag appears 1 to 2 s after the ring, on tmux's alert timer. | Measured | Expect the bell status 1 to 3 s late. |
| The BEL byte is not forwarded to attached clients. | Measured, zero bytes in a captured client stream | Reading the app's own terminal stream cannot detect bells. |
| The bell flag stays set until the window is selected. | Measured | A second ring creates no new edge. |
| `pane_last_output_time`, `pane_output_generation` and hooks such as `pane-activity` exist only in 3.8a. | Source diff between 3.7c and 3.8a | Not portable. Not used. |

## 3. Status model

### 3.1 Settings and constants

| Name | Default | Meaning |
|---|---|---|
| `sessionWorkingMs` | 60000 | Output younger than this keeps a running session blinking |
| `sessionIdleMs` | 300000 | No output for this long means "idle" (only when nothing is running, which in practice empties the dot of the open session) |
| `sessionBellPulseMs` | 15000 | How long the bell status lasts |
| minimum working time | 2000 ms, constant | A session must work at least this long to be marked finished later |
| process tree sample | 10000 ms, constant | How often `ps` runs per server |
| blink interval | 600 ms, constant | Blink toggle rate |

### 3.2 Facts and derived statuses

Facts read from tmux (per session): `name`, `windows`, `lastOutputAtMs`, `hasBell`, `panePids`, `hasForegroundCommand`, `isAttachedByApp`, `isAttachedElsewhere`.

Statuses derived on the client side: `isWorking`, `isRunning`, `isIdle`, `isBellActive`, `isFinished`.

Memory kept per session, on the client, between polls:

| Field | Purpose |
|---|---|
| `outputReportedAtMs` | The `lastOutputAtMs` seen on the previous poll |
| `outputChangedAtMs` | Local time when the output was last seen to change |
| `workingSinceAtMs` | Start of the current period of recent output |
| `hasBell`, `bellAtMs` | Previous bell flag and the local time of the rising edge |
| `hasRecentOutput`, `isRunning`, `isOpen`, `isFinished` | Previous values |

### 3.3 Rules, evaluated on every poll

```
outputChangedAtMs =
    previous.outputChangedAtMs            if previous.outputReportedAtMs == lastOutputAtMs
    min(now, lastOutputAtMs)              otherwise

hasRecentOutput = now - outputChangedAtMs < workingMs
isRunning  = hasForegroundCommand || panePids contains a pid that has a child process
isWorking  = isRunning && hasRecentOutput
isIdle     = !isRunning && now - outputChangedAtMs >= idleMs

bellAtMs   =
    undefined                  if hasBell is false or there is no previous poll
    previous.bellAtMs          if previous.hasBell
    now                        otherwise (rising edge)
isBellActive = bellAtMs is defined && now - bellAtMs < bellPulseMs

workingSinceAtMs =
    undefined                          if !hasRecentOutput
    previous.workingSinceAtMs          if previous.hasRecentOutput
    outputChangedAtMs                  otherwise

isFinished =
    false                              if the session is open or isWorking
    previous.isFinished                if no process was seen on either poll (output alone, a redrawn prompt)
    previous.isFinished                if nothing was printed on either poll
    true                               if the process ended after a quiet poll and printed since, and the session was not open on that poll
    outputChangedAtMs - previous.workingSinceAtMs >= 2000   otherwise (worked, then went quiet or the process stopped)
```

Notes:

- **Output is not work.** A shell redraws its prompt when its pane is focused or resized, which moves `window_activity`. `isWorking` and the finished mark therefore need a process (section 2.2), and the finished mark shows as soon as that process stops.

- **Clock skew.** The output time is only compared with the previous poll, never with the phone's clock, except through `min(now, reported)` on the first sample. A server clock that runs ahead cannot hold a session awake or put it to sleep.
- **First look.** A bell or a finish that happened before the first poll is never reported. There is nothing to show a pulse for.
- **Memory is per server and per session name.** When a session disappears its memory is dropped, so a recreated session starts fresh.
- **Open session.** The UI sends the name of the session it is displaying with every poll. "Open" means "name equals that value".

### 3.4 What each status means

| Status | Meaning |
|---|---|
| Attached by app | A client of this app is attached to the session |
| Attached elsewhere | Another terminal is attached to the session |
| Open | The session this app is displaying right now |
| Working | Something runs in the session and it printed within the working window |
| Running | A program is in the foreground of a pane, or the pane's shell has a child process |
| Idle | Nothing running and no output for the idle timeout |
| Active | Running, but not working: nothing printed within the working window. A session at a prompt is never active, whatever it printed lately. |
| Finished | Something ran, it worked for at least 2 s, then went quiet or the process stopped, and the session has not been opened since. It survives the idle timeout and clears when the session is opened or works again. |
| Bell active | A bell was flagged within the bell pulse time |

## 4. Rendering

### 4.1 Precedence

The ring and the fill are independent. Evaluate the fill top to bottom and stop at the first match.

| Order | Condition | Fill |
|---|---|---|
| 1 | Bell active | Orange, blinks. No other fill class is applied. |
| 2 | Working | Light blue, blinks |
| 3 | Finished and not open | Yellow, steady |
| 4 | Idle | Empty |
| 5 | Open | Green |
| 6 | Running | Light blue, steady |
| 7 | Otherwise | Empty |

| Ring condition | Ring |
|---|---|
| Attached by app and elsewhere | Half green, half orange (diagonal split) |
| Attached by app | Green |
| Attached elsewhere | Orange |
| Neither | Grey, always drawn so the dot stays visible |

The working fill wins over the open fill on purpose: a script printing in the open session shows as working.

### 4.2 Colors and geometry (desktop values)

| Part | Value |
|---|---|
| Green (attached here, open) | `#5fbf87` |
| Orange (attached elsewhere, bell) | `#e9a04a` |
| Light blue (working, active) | `#8fc5f0` |
| Pale blue (working, bright blink phase) | `#e4f3fd` |
| Lighter orange (bell, bright blink phase) | `#ffc27a` |
| Yellow (finished) | `#e5cf6e` |
| Grey (no ring state) | `#44444a` |
| Dot | 16 px, ring 3 px, gap 1 px, fill 8 px |

Each dot has a hover text with its states, for example "attached in this app, working".

### 4.3 Blink

- One shared timer flips a phase every 600 ms. It runs only while at least one dot needs to blink, and only those dots re-render.
- Working dot: light blue and pale blue. Bell dot: orange and lighter orange plus a glow.
- If the operating system asks for reduced motion, the dots stay steady.

### 4.4 Legend

- A one-line "Dot legend" bar sits at the bottom of the session list, collapsed by default. A click expands the legend above it and pushes the session list up, a second click hides it.
- Two groups, each row a sample dot drawn with the real dot styles plus a label.
- Ring: attached in this app, attached elsewhere, attached here and elsewhere, not attached.
- Dot: running with recent output (working), running without recent output, finished, the session you have open, idle, bell. The labels use the current settings values, for example "Running, output in last 60 s".
- The blinking samples are drawn in their bright phase and do not blink themselves, so the legend costs nothing.
- It never takes more than 70% of the list height and scrolls internally in a short window.
- Every dot also has a hover text with its own states, for example "attached in this app, working".

## 5. Polling

- Every server is polled every 2 s, also when its group is collapsed. Expanding a group refreshes it at once.
- The response is compared with the previous one and the UI is only re-rendered when something changed.
- Thresholds are evaluated on the polling side, so a transition (for example working to steady at 60 s) produces a changed response and a re-render by itself. The UI needs no timers of its own.
- Polling stays the mechanism: tmux offers no push notification for output activity before 3.8a.

## 6. Performance

Measured on a MacBook with 1 local and 3 ssh servers. CPU numbers are percentages of one core.

### 6.1 Status check

| Part | CPU |
|---|---|
| App main process | about 1.5% |
| Processes it spawns | about 1% |
| Memory | nothing measurable |

Cost per call on this machine: local tmux listing about 4 ms, ssh call about 3 ms, `ps` about 5 to 12 ms.

### 6.2 Dot animation

Measured in Electron with the real stylesheet.

| Animation | 1 dot | 12 dots |
|---|---|---|
| None | 0% | 0% |
| Animating the fill color at 60 frames per second (the first version) | 41% | 49% |
| Bell with an animated glow (the first version) | 58% | |
| Opacity animation | 12% | 12% |
| Two step CSS blink | 39% | 49% |
| Timer driven blink (current) | 2% | 2.6% |
| Bell with timer driven blink (current) | 2.4% | |

- One animated dot is enough to cost about 40% of a core, for as long as it animates. The count barely matters.
- Cause: a color animation repaints 60 times per second. A CSS blink does not help, Chromium keeps repainting while a color animation is active.
- Animations add 5 to 10 MB to the renderer and GPU processes.

### 6.3 Improvements made

| Change | Effect |
|---|---|
| Three tmux commands merged into one invocation | One tmux or ssh process per poll instead of 2 or 3 |
| `ps` sampled every 10 s and cached | About a tenth of the process tree cost |
| Poll interval unified to 2 s (control mode used 10 s) | Transitions show within about 3 s |
| Timer driven blink instead of CSS animations | About 41% to about 2% of a core |

### 6.4 Rules worth keeping on mobile

- Never animate a color or a shadow in a loop. Toggle between two fixed styles on a timer.
- Keep one shared timer, and let only the dots that blink re-render.
- Spawn as few remote commands as possible per poll. On Relay every poll is traffic over the phone's ssh connection, so this matters more than on desktop.
- Sample the process tree less often than the tmux listing.

## 7. Porting notes for Relay

Relay does not use the tmux-companion API. It runs tmux in the remote login shell, so everything in sections 2 and 3 has to be implemented in Relay.

Current code:

| File | What it does today |
|---|---|
| `src/services/terminal/tmux-check.ts` | `loginListScript` writes `tmux list-sessions -F "ts=#S"`, `rc=$?`, env details and `tmux list-clients -F "cs=#{client_session}"` into `$HOME/.cmh-tmux-sessions`. `parseListOutcome` reads the `ts=`, `rc=`, `tmuxenv` and `cs=` lines. |
| `src/services/terminal/terminal-session.ts` | `listTmuxSessions` runs the script and reads the file, with a sequence guard. `toTmuxListResult` picks the current session. |
| `src/features/terminal/servers-drawer.tsx` | Renders the session rows |
| `src/features/terminal/terminal-screen.tsx` | Calls `listTmuxSessions` |

Suggested steps:

1. **Extend the listing script.** Run the three tmux commands from section 2.1 into the same file, plus `ps -A -o ppid=`. Relay's line prefix style (`ts=`, `cs=`) works well here: use one prefix per section and a delimiter such as `|`. Session names cannot contain `.` or `:` in tmux, so those are safe delimiters too.
2. **Keep the process tree sample separate.** Run `ps` from its own script on a 10 s cadence, or in the same script with a flag, so the heavier part does not run on every poll.
3. **Add a pure status module.** Take `{ nowMs, previous, session, settings }` and return the new memory plus the statuses, exactly as in section 3.3. It needs no timers and tests well in the existing jest setup.
4. **Keep the memory per server profile.** Relay already keeps one `TerminalSession` per profile. Drop the memory of a session when it disappears.
5. **Define "open" in Relay.** It is the session Relay is attached to, which is today's `currentSessionName`.
6. **Define "attached by app" and "attached elsewhere".** Relay needs its own client tty. The tmux-companion approach is to take the client with the highest `client_activity` among the clients on the attached session. Every other client row is "elsewhere".
7. **Render with the precedence from section 4.1.** Respect the platform's reduced motion setting. This repository's `AGENTS.md` asks to confirm the exact React Native or Expo API against the current docs before using it, so do that for the reduced motion check.
8. **Poll only when it is visible.** On mobile, poll while the terminal screen or the drawer is mounted and the app is in the foreground, and stop in the background.

Differences to account for:

- The phone clock and the server clock are not synchronized. Use the change detection from section 3.3 and never compare a server timestamp with the phone time directly.
- `ps -A -o ppid=` needs procps or a BSD `ps`. On a server with only BusyBox it may fail. Treat a failure as "nothing running" and retry later.
- tmux-companion sends the open session name with every poll. In Relay the session object already knows the attached session, so this can be a field instead of a request parameter.

## 8. Known limits and open ideas

- A bell in a window that a client is currently viewing is never flagged by tmux. Bells work for detached sessions and background windows, which is the usual "agent finished elsewhere" case.
- A second bell does not re-trigger while the first flag is still set.
- A command that runs 2 s or more in another terminal also marks its session finished until it is opened here.
- A session with a background job counts as running and never goes idle.
- A job that starts and ends between two process samples and shows only its interpreter in the foreground, a shell script, is never seen running. Its session is not marked finished.
- A shell that is not in the list of shell names reads as a program, so its sessions stay light blue.
- The 2 s minimum working time and the 10 s process sample are constants, not settings.
- Not built: a system notification when a session finishes, and a more visible ring for the idle state.
