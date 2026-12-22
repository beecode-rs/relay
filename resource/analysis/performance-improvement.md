# Relay: battery, CPU and memory efficiency analysis

Scope: the Expo / React Native app in this repo (Android and iOS), version 0.6.1 (`package.json`). Analysis is static (code reading only, no on-device profiling yet). Every finding cites `file:line`. Where a behaviour depends on the OS or a library and was not verified on a device, it is marked "unverified".

## 1. Summary

| # | Finding | Impact | Effort |
|---|---|---|---|
| P1 | 32 ms output tick runs forever, even when idle, backgrounded on Android, or under another screen | High | S |
| P2 | tmux status poll: one SSH exec per connected server every 2 s while foreground | High | S to M |
| P3 | Status poll re-renders the whole terminal screen every 2 s whenever any session prints output (`lastOutputAtMs` defeats the equality check) | Medium to High | S |
| P4 | Each output tick serialises the terminal twice and renders up to ~1000 scrollback rows in a non-virtualised ScrollView | Medium | M to L |
| P5 | Blink timer (already discrete, 600 ms) keeps ticking while the app is backgrounded with the drawer open | Low | S |
| P6 | No resume handling: no connection health check on `active`, no low-power adaptation | Medium (UX) / Low (power) | S to M |
| P7 | Poly1305 MAC implemented with JS BigInt (only matters if chacha20-poly1305 is negotiated) | Low to Medium (unverified) | M |

Good news first: the app has no keep-awake, no background tasks, no location/sensors, no push notifications, no auto-reconnect loop, no update polling (one GitHub fetch at startup only, `src/components/update-check-context.tsx:107-125`), and debug logging is development-only (`src/lib/ssh2-debug.ts:44-54`). The "pulse" animation was already converted from a smooth animation to a discrete blink on a shared timer.

## 2. Animations

### 2.1 Session status dot blink (the "pulse")

- `src/features/terminal/use-blink-phase.ts:15-57`: a single shared `BlinkStore` with one `setInterval` that flips a boolean and notifies subscribers. It starts when the first blinking dot subscribes (`:28-30`) and stops when the last unsubscribes (`:34-36`).
- Interval: `blinkIntervalMs: 600` (`src/constants/constant.ts:81`).
- Consumer: `src/features/terminal/session-status-dot.tsx:27-33`. Blink only for fill `bell` or `working` (`src/features/terminal/session-status-dot-util.ts:63-64`), and disabled when the OS "reduce motion" setting is on (`session-status-dot.tsx:28,31`, `src/hooks/use-reduced-motion.ts:6-31`).
- Rendering: two plain `View`s with a color swap (`session-status-dot.tsx:36-52`), no Animated, no Reanimated, no Lottie, no webview.
- Mount scope: dots are only rendered inside the servers drawer (`src/features/terminal/servers-drawer.tsx:628`) and its legend (`src/features/terminal/session-dot-legend.tsx:32`, mounted at `servers-drawer.tsx:777`). The drawer is a `Modal` with `visible={isOpen}` (`servers-drawer.tsx:738`), so when the drawer is closed the dots unmount and the blink interval stops.

Cost estimate: about 1.67 JS wakeups per second while the drawer is open and at least one session is `working`/`bell`, each re-rendering only the subscribed dot components (a few `View` style updates, one native commit). A smooth 60 fps color animation would cost roughly 36x more frames (and a JS-driven one would not be eligible for the native driver because `backgroundColor` animation with `useNativeDriver` is limited). So the "replace smooth pulsing with discrete blinking" proposal is already implemented, and it does save power compared with a frame-by-frame loop.

Remaining opportunities (small):
- Interval 600 ms to 1000 ms would cut wakeups by 40%. Pure visual trade-off (slower blink).
- The interval is not tied to `AppState`. If the user backgrounds the app with the drawer open, the Modal stays mounted and the timer keeps firing on Android until the process is frozen (unverified how quickly the OS freezer kicks in). See P5.

### 2.2 Other animations

- Drawer slide: one `Animated.timing` of 200 ms with `useNativeDriver: true` (`servers-drawer.tsx:191-201`, duration from `SLIDE_DURATION_MS` at `servers-drawer.tsx:21`). One-shot, runs on the UI thread. Negligible.
- Splash overlay: one-shot Reanimated `Keyframe` of 600 ms, then the overlay unmounts (`src/components/animated-icon.tsx:8-58`). Negligible.
- No `withRepeat`, `Animated.loop`, Lottie, CSS keyframes, or `requestAnimationFrame` loops were found in `src/` (grep of non-test files).

## 3. CPU and memory hot spots

### 3.1 P1: the 32 ms output tick (highest impact)

`src/features/terminal/terminal-screen.tsx:138` sets `OUTPUT_TICK_MS = 32`; `:471-493` runs `setInterval(pullOutput, 32)`.

Current behaviour:
- About 31 JS timer wakeups per second for as long as `TerminalScreen` is mounted, whether or not any output arrived. Each tick copies the registry list (`src/services/terminal/terminal-session-registry.ts:36-38`) and drains every session batcher (`src/services/terminal/output-batcher.ts:11-18`).
- No `AppState` or focus gate. `TerminalScreen` is the `index` route of a `Stack` (`src/app/_layout.tsx:33-38`, `src/app/index.tsx`), so it stays mounted under Settings, About and Connect, and keeps ticking there. On Android JS timers keep running in the background until the OS freezes the process (unverified timing); output that arrives then (tmux status line refresh, running jobs) triggers React renders of an invisible screen.
- When output exists for the active session it calls `setSnapshot(snapshot())` and then again in a `setTimeout(..., 0)` (`terminal-screen.tsx:483-486`). `snapshot()` is a full serialisation (`src/services/terminal/terminal-session.ts:561-566`), so each tick with output serialises twice and commits twice. The second call is presumably there because xterm parses writes asynchronously; the emulator already exposes a `write(data, onComplete)` callback (`src/services/terminal/terminal-emulator.ts:42-44`) that is not used for this (`terminal-session.ts:674-680`).

Why it matters: a periodic 32 ms timer prevents the JS thread (and on Android often the CPU core) from entering deeper idle states even when nothing happens. Idle terminal time is most of the session time.

### 3.2 P2: tmux status polling

- `terminal-screen.tsx:873-884`: `setInterval(pollTmuxStatuses, 2000)` (`constant.ts:87`), skipped only when `AppState.currentState === 'background'` (`:875`). iOS `inactive` (Control Center, app switcher) still polls.
- `terminal-screen.tsx:852-867`: every connected server is polled, not only the displayed one.
- Each poll is one SSH `exec` channel (`terminal-session.ts:344-384`): channel open, remote `sh -c` running three `tmux list-*` commands plus `ps -A` every 10 s (`src/services/terminal/tmux-status.ts:54-60`, `constant.ts:89`, `terminal-session.ts:641-647`), channel close. Several encrypted packets each way per poll, plus a 10 s timeout timer per exec (`src/services/ssh/ssh2-shell-client-base.ts:393-400`).
- Guard: `isTmuxStatusPollInFlight` (`terminal-session.ts:346`) prevents pile-up when the peer is slow or asleep. Good.
- The comment at `terminal-screen.tsx:869-872` explains why polling continues with the drawer closed: a job that works and then goes quiet must be seen working to be marked finished.

Cost: with N connected servers, N radio round trips every 2 s. On cellular this keeps the radio out of its low-power state almost permanently (radio tail time is typically several seconds); on Wi-Fi it defeats power-save. This is likely the dominant battery cost in the foreground once a terminal is idle. Remote side also forks processes every 2 s.

### 3.3 P3: status poll re-renders the whole screen

- `terminal-screen.tsx:831-850`: `applyTmuxStatuses` keeps the previous object only if `JSON.stringify(previous) === JSON.stringify(next)` (`:844`).
- `TmuxSessionStatus` includes `TmuxSessionFacts` (`src/services/terminal/tmux-session-status.ts:22-29`), which contains `lastOutputAtMs` and `panePids` (`src/services/terminal/tmux-status.ts:38-46`). Whenever any session on any server prints output between two polls, `lastOutputAtMs` changes, so the equality fails and `setTmuxStatuses` triggers a re-render of `TerminalScreen` (1466 lines, `drawerServers` rebuilt at `terminal-screen.tsx:1219-1238`) and of `TerminalView` (row map below), even with the drawer closed.
- The dots only consume booleans (`session-status-dot.tsx:29-34`).
- `JSON.stringify` of both sides runs every poll per server (minor CPU).
- Mitigation already present: React Compiler is enabled (`app.json` `experiments.reactCompiler: true`), which auto-memoises some children, but the state change still re-runs the screen component.

### 3.4 P4: terminal rendering and memory

- Serialisation: `src/services/terminal/terminal-serializer.ts:233-248` builds a new `rows` array of `scrollbackRows + viewportRows` on each call (`:242`). Scrollback rows are cached and reused by reference (`:186-231`), viewport rows are rebuilt cell by cell on every call (`:240`, `serializeRow` at `:139-166`, per-cell style objects at `:100-109`). Allocation churn per tick with output: one array of up to ~1000+rows entries, plus viewport segment objects.
- Rendering: `src/features/terminal/terminal-view.tsx:821-845` maps every snapshot row to a `TerminalRow` inside a plain `ScrollView` (`:885-905`), not virtualised. With a full scrollback that is ~1000 mounted `Text` trees. `TerminalRow` is memoised with a custom comparator (`:108-128`) that compares segments field by field, so unchanged rows skip rendering, but the comparator itself still runs for every row on every snapshot update (O(rows x segments)).
- `scrollEventThrottle={16}` (`terminal-view.tsx:899`) with a cheap handler (`:739-745`). Fine.
- Memory bounds (good): xterm scrollback 1000 per session (`terminal-emulator.ts:27`), serializer cache capped at 1000 rows (`terminal-serializer.ts:38`), output batcher drained every tick for all sessions (`terminal-screen.tsx:473-479`). With several servers connected, each holds one emulator plus one cache. No unbounded arrays, caches or logs were found.
- Listener and timer hygiene (good): blink store unsubscribes (`use-blink-phase.ts:32-37`), keyboard listeners removed (`terminal-screen.tsx:507-510`), AppState subscription removed (`:826-828`), intervals cleared (`:490-492`, `:881-883`), selection auto-scroll cleared on unmount (`terminal-view.tsx:553-555`), port subscriptions removed on teardown (`terminal-session.ts:663-672`), reduce-motion listener removed (`use-reduced-motion.ts:24-27`).

### 3.5 P7: Poly1305 in BigInt

`src/lib/ssh2-poly1305.ts:1-120` replaces the ssh2 WASM Poly1305 module with a JS BigInt implementation (`:80-86` loop, wired via `metro.config.js:59`). The native client does not pin cipher algorithms (`ssh2-shell-client-base.ts:266-282`; only the web client sets `algorithms`, `src/services/ssh/ssh2-shell-client.web.ts:8-20`), so whether chacha20-poly1305 is negotiated depends on ssh2 defaults and the server (unverified). If it is, every SSH packet (including every 2 s poll and every keystroke) pays BigInt modular arithmetic per 16-byte block. Worth measuring with the CPU profiler before acting.

### 3.6 Items checked with nothing to report

- Images: two static `Image` uses of bundled icons (`servers-drawer.tsx:753`, `src/features/about/about-screen.tsx:60`), plus the splash (`animated-icon.tsx:35`). No large remote images.
- Network: GitHub release check once at startup (`update-check-context.tsx:107-125`) and on manual request (`:81-93`). No polling.
- Background fetch / tasks, notifications, location, sensors, wake locks / keep-awake: none found in `src/` or `app.json` plugins (`app.json` plugins list: expo-router, expo-splash-screen, expo-secure-store, expo-local-authentication).

## 4. Device sleep, background and peer sleep

### 4.1 What the code does today

- Background: one listener (`terminal-screen.tsx:814-829`) re-lists tmux sessions on `background` to remember the last session. It opens a login shell (`terminal-session.ts:307-336`, timeout 20 s at `ssh2-shell-client-base.ts:27`). On iOS this may be cut short by suspension (unverified).
- Status poll is skipped in `background` (`terminal-screen.tsx:875`), but the 2 s interval itself keeps firing (cheap early return).
- The 32 ms output tick and the blink timer are not gated (P1, P5).
- SSH keepalive: `keepaliveInterval: 15000`, `keepaliveCountMax: 3` (`ssh2-shell-client-base.ts:32-34,273-274`). These ssh2 timers keep running in the background on Android while the process is alive.
- Resume: there is no `active` handler. No health check, no forced snapshot refresh, no reconnect. Timer bursts on resume are unlikely to be harmful: polls are guarded by the in-flight flag (`terminal-session.ts:346`) and RN does not replay missed interval ticks one by one (unverified per platform).
- Low-power mode / battery state: not consulted anywhere (no battery or power API usage found). Only reduce-motion is respected.

### 4.2 Peer (laptop/server) goes to sleep

- Detection: ssh2 declares the connection dead after `keepaliveCountMax` unanswered keepalives at 15 s intervals, so roughly 45 to 60 s (`ssh2-shell-client-base.ts:32-33`). The failure surfaces as a client `error` then `close` (`:202-226`), the session becomes `error`/`closed` (`terminal-session.ts:682-690`), and a `closed` session is removed from the registry (`terminal-session-registry.ts:65-74`).
- Retry behaviour: there is no automatic reconnect anywhere; reconnect is manual (comments at `terminal-screen.tsx:427-429`). So there is no retry storm and no battery drain loop while the peer is asleep. Trade-off: the user has to tap reconnect.
- During the 45 to 60 s detection window: the status poll keeps issuing one exec at a time; each hangs until the 10 s exec timeout (`ssh2-shell-client-base.ts:24,393-400`), so about one exec attempt every 10 to 12 s per dead server, plus keepalives every 15 s. Writes go to a TCP socket whose kernel retransmissions keep the radio busy. Small, bounded cost.
- Phone sleeps (screen lock): on iOS the app is suspended shortly after backgrounding and the socket is usually lost; on return the dead connection is only discovered by the next failing write, poll, or keepalive (worst case about 45 to 60 s). On Android the connection may survive until Doze or the app freezer stops the process (unverified).

```plantuml
@startuml
title Relay app lifecycle vs timers (current)
state Foreground {
  [*] --> Idle
  Idle : output tick 32 ms (always)
  Idle : status poll 2 s per server
  Idle : ssh keepalive 15 s
  Idle : blink 600 ms (drawer open and working/bell)
}
state Background {
  [*] --> Running
  Running : output tick 32 ms (still firing on Android)
  Running : status poll skipped (timer still fires)
  Running : ssh keepalive 15 s
  Running --> Frozen : OS freezes or suspends process
}
Foreground --> Background : AppState background\n(one tmux re-list)
Background --> Foreground : AppState active\n(no handler)
@enduml
```

## 5. Proposals (prioritised)

Each proposal preserves current functionality unless a trade-off is stated.

### High impact

**H1. Make the output tick event-driven and pause it when not visible** (P1). Effort: S (half a day plus tests).
- Where: `terminal-screen.tsx:471-493`, `terminal-session.ts:674-680`, `terminal-emulator.ts:42-44`.
- Current: unconditional 32 ms interval; double serialisation per tick with output.
- Proposed: have `TerminalSession` expose an `onOutput` notification (or a dirty flag) fired from `emulator.write(chunk, onComplete)`. The screen schedules one `setTimeout(flush, 32)` only when the first chunk arrives after a flush and no flush is pending; the flush calls `setSnapshot(snapshot())` once. Skip scheduling while `AppState` is not `active` or the screen is not focused (`useIsFocused` from expo-router / react-navigation), and do a single catch-up `setSnapshot` on return to `active` or focus. Background sessions still drain their batcher (keep the drain inside `handleData` or in the same flush) so nothing grows unbounded.
- Expected savings: idle JS wakeups drop from ~31/s to 0; one serialisation per frame instead of two; no React renders while backgrounded or under Settings.
- Functionality: preserved. Same 32 ms coalescing window while output streams; the screen still shows the latest state when it becomes visible.

**H2. Adaptive status polling** (P2). Effort: S to M.
- Where: `terminal-screen.tsx:873-884`, `constant.ts:86-87`.
- Current: fixed 2 s for every connected server, gated only by `background`.
- Proposed (pick a subset):
  1. Gate on `AppState.currentState === 'active'` (also skip `inactive`) and clear/recreate the interval on AppState change instead of firing and returning.
  2. 2 s while the drawer is open; 5 to 10 s while closed. Because `lastOutputAtMs` comes from tmux on the server, a slower poll still sees "working" for any job that runs longer than the interval and still marks it finished later.
  3. Back off further (for example 15 to 30 s) when no session on that server is `working` and nothing changed for several polls; reset to fast on any change, on drawer open (already polls once at `:886-888`), or on user input.
  4. Optional: back off further in OS low-power mode (would need a battery/power API; none is installed today, so this adds a dependency).
- Expected savings: 60 to 90% fewer exec round trips when the drawer is closed; the radio can reach its low-power state between polls.
- Trade-off: jobs that work for less than the poll interval and then go quiet may not be marked "finished" (`minWorkingMs: 2000`, `constant.ts:85`), and dot updates lag by up to the interval while the drawer is closed. State this in the product decision.

**H3. Only store dot-relevant status fields** (P3). Effort: S.
- Where: `terminal-screen.tsx:831-850` (equality at `:844`), `tmux-session-status.ts:22-29`.
- Current: `lastOutputAtMs` and `panePids` change on any output, so every poll re-renders the full screen while anything prints.
- Proposed: map statuses to the booleans the dot and drawer use (`isBellActive`, `isFinished`, `isIdle`, `isOpen`, `isRunning`, `isWorking`, attachment flags, `windows` if shown) before storing, and compare those with a small field-by-field function instead of `JSON.stringify`. The full facts stay inside `TerminalSession.tmuxStatusMemory` (`terminal-session.ts:94,373`) where the rules need them.
- Expected savings: removes a full `TerminalScreen` + `TerminalView` re-render every 2 s per busy server; removes two `JSON.stringify` calls per poll.
- Functionality: preserved (the UI never displays the timestamp). Verify `servers-drawer.tsx` does not read `lastOutputAtMs` or `panePids` before changing.

### Medium impact

**M1. Pause timers in background and resume cleanly** (P5, P6). Effort: S.
- Where: `use-blink-phase.ts:40-57`, `terminal-screen.tsx:814-829`.
- Proposed: `BlinkStore` listens to `AppState` and stops its interval while not `active` (restart if listeners remain). Add an `active` handler on the terminal screen that (a) triggers one snapshot refresh, (b) runs one immediate status poll, (c) optionally sends a cheap liveness probe (one `exec` of `true` with a short timeout) to surface a dead socket in seconds instead of up to 60 s.
- Savings: small power saving; mostly faster and clearer UX after a phone or peer sleep.
- Functionality: preserved; reconnect stays manual.

**M2. Reduce per-update render work** (P4). Effort: M to L.
- Where: `terminal-view.tsx:821-845,885-905`, `terminal-serializer.ts:233-248`.
- Options, cheapest first:
  1. Render the viewport rows as one memoised list and the scrollback as a separate memoised block that only re-renders when `scrollbackRows` reference changes (the cache already keeps references stable when nothing scrolled, `terminal-serializer.ts:218-231`). Cuts the per-tick comparator pass to the viewport rows.
  2. Return the cached scrollback array unchanged plus a separate viewport array instead of concatenating them each call (`:242`), to avoid one large allocation per update.
  3. Virtualise scrollback (FlatList / inverted list). Larger change because tail-follow, pinning and selection mapping (`terminal-view.tsx:271-293,415-466,735-786`) depend on the current ScrollView geometry.
- Savings: lower JS time per frame while output streams (for example during builds or `tail -f`), less GC pressure.
- Functionality: preserved for options 1 and 2; option 3 needs careful regression testing of selection and scrolling.

**M3. Measure, then decide on Poly1305** (P7). Effort: S to measure, M to change.
- Log the negotiated cipher in development (ssh2 `handshake` event) and profile. If chacha20-poly1305 is chosen and shows up in the CPU profile, prefer `aes128-gcm@openssh.com` / `aes256-gcm@openssh.com` first in the native `algorithms.cipher` list (as the web client already pins algorithms) or use a native Poly1305 via `react-native-quick-crypto` if it offers one (verify first).
- Trade-off: changes cipher preference order; still standard, secure ciphers.

### Low impact

**L1. Blink interval 600 ms to 1000 ms** (`constant.ts:81`). Effort: XS. Saves 40% of blink wakeups while the drawer is open. Purely visual.
- Note on "smooth vs discrete": already discrete. A smooth native-driver opacity loop would move work to the UI thread at display refresh rate (60 to 120 frames per second) and would cost more power than the current 1.67 toggles per second, so do not switch back.

**L2. Skip `inactive` too in the poll gate** (`terminal-screen.tsx:875`). Covered by H2.1 if H2 is done.

**L3. Background tmux re-list** (`terminal-screen.tsx:814-829`) opens a login shell at the moment of backgrounding. Consider a lighter `exec`-based read of the current client session (like the status script) to reduce work at a time when iOS may suspend the app. Effort: S. Functionality preserved if the exec reads the same value.

## 6. Phased plan

1. Phase 0, baseline (0.5 day): record the measurements in section 7 on one Android and one iOS device: idle terminal 5 min, drawer open with a `working` session 2 min, streaming output 1 min, background 5 min, peer laptop asleep 2 min.
2. Phase 1, quick wins (1 to 2 days): H1, H3, M1, L1. Re-measure.
3. Phase 2, polling policy (1 to 2 days): H2 with the agreed trade-off on short-job detection. Re-measure radio/network activity.
4. Phase 3, render path (2 to 4 days): M2 options 1 and 2; evaluate option 3 only if profiles still show TerminalView dominating.
5. Phase 4, crypto (1 day investigation): M3.

Run `pnpm lint`, `pnpm typecheck`, `pnpm test` after each phase (per `AGENTS.md`); existing tests such as `src/features/terminal/terminal-screen.test.tsx` and `use-blink-phase` tests cover timer behaviour and will need updates for H1 and M1.

## 7. How to measure before and after

- Android Studio Profiler (debug or profileable build):
  - CPU: record a System Trace while idle on the terminal; count wakeups on the `mqt_js` thread (React Native JS thread) and timer callbacks. H1 should make the idle trace nearly flat.
  - Energy / Power Profiler (on supported devices) and Network inspector: count bytes and requests over 5 min idle; H2 should show far fewer bursts.
  - Memory: heap snapshots with 1 and 3 servers connected after a long scrolling session to confirm the 1000-row caps.
  - `adb shell dumpsys batterystats --reset`, use the app, then `adb shell dumpsys batterystats com.milos.becode.rs.relay` for CPU time and wakeups attributed to the app.
- Xcode Instruments: Energy Log (or Power Profiler on recent Xcode), Time Profiler for the JS thread, Network instrument for SSH traffic cadence. Compare foreground idle and background-then-resume.
- React Native: Perf Monitor (dev menu) for JS and UI FPS while output streams; React DevTools Profiler (via React Native DevTools) to confirm H3 removes the 2 s `TerminalScreen` commits and M2 reduces `TerminalRow` work.
- Peer sleep test: connect, put the laptop to sleep, measure time until the app shows the disconnected state (expect 45 to 60 s today, less with M1 probe on resume) and network activity during that window.
