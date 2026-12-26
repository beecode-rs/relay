# Features

The detail behind the [README](../../README.md) feature list — settings, edge cases, and how each part of Relay behaves.

## At a glance

- **Servers** — connect to any number of SSH servers; password, private key, or device-key auth; one-shot Test Connection; clone an existing server; per-server remote working directory picked from an SSH folder browser.
- **Device SSH key** — a key generated on the device, installable onto a server straight from the server form; rename, regenerate, remove, or copy it in settings.
- **Host keys (TOFU)** — first connect shows the key's SHA256 fingerprint for accept/reject; accepted keys are kept as known_hosts-format lines.
- **Terminal** — interactive `xterm-256color` shell; extra-keys row with special, F1–F12, and select layers; hidden-keyboard input; live PTY resize; pinch-to-zoom or settings font size; full screen from a floating button; landscape layout; text selection with copy; modifier lock; scrollback with tmux-aware remote scrolling; tap to click inside programs that track the mouse.
- **tmux sessions** — a drawer to switch, create, rename, clone, and delete sessions; sessions survive disconnects and re-attach automatically; tmux install prompt when it is missing.
- **Multi-server** — stay connected to several servers at once and switch between them from the side menu.
- **Deep links**: open `relay://?hostname=<machine>&pid=<pid>&at=<arrival>&cwd=<cwd>` from another app to land in the tmux session of a process on one of your machines.
- **Settings** — light/dark/system theming, terminal preferences, SSH key management, a biometric app lock, and an about screen.
- **Privacy** — secrets stay on the device in the OS secure store; no analytics or telemetry.

## Servers

<img src="../screenshots/add-new-instance.png" height="480" alt="Form for adding a new server" />

- Manage any number of SSH servers (host, port, username).
- Authentication per server: password, private key, or the device key.
- The server form has a one-shot **Test Connection** with host-key accept/reject.
- Clone an existing server — the copy carries its credentials and gets its own tmux session prefix.
- Pick the server's remote working directory by browsing it over SSH.
- The form is keyboard-aware — it stays reachable above the keyboard.
- Credentials and known hosts are kept per profile; leaving the secret fields blank while editing a server keeps the stored values.
- Stay connected to several servers at once and switch between them from the terminal's side menu.

## Device SSH key

- Relay generates an SSH key on the device, from Settings.
- The key can be installed onto a server straight from the server form; the install is idempotent and sets the right `authorized_keys` permissions.
- Settings lets you rename, regenerate, remove, or copy the public key to the clipboard.

## Host keys (TOFU)

- Host keys are verified trust-on-first-use: on first connect you are shown the key's SHA256 fingerprint and can accept or reject it.
- Accepted keys are stored as known_hosts-format lines.

## Terminal

<img src="../screenshots/terminal-screen.png" height="480" alt="Terminal running a remote shell" />

<img src="../screenshots/keyboard-with-extra-keys.png" height="480" alt="Keyboard with the extra keys row" />

<img src="../screenshots/keyboard-with-function-keys.png" height="480" alt="Keyboard with the function keys row" />

<img src="../screenshots/select-text-functionality.png" height="480" alt="Selecting text in the terminal" />

- Interactive `xterm-256color` PTY shell, with a 256-color palette and fallback glyphs for symbols the bundled font lacks.
- Extra keys row with three layers: the special layer (ESC, `~`, `/`, `-`, TAB, SHIFT, CTRL, ALT, HOME, END, PGUP, PGDN and the four arrows), a function key layer (F1 to F12), and a select layer.
- Tap SHIFT, CTRL or ALT to arm it for the next key only. Long-press it to make it sticky: it stays armed for every key until you tap it again, and its key carries a small dot in the corner for as long as it is sticky, whether or not the key is being pressed. Several modifiers can be armed at once, each one-shot or sticky on its own, and every key sent from then on gets all of them; tapping an armed key disarms only that key.
- SHIFT and CTRL shape the key itself. SHIFT upper-cases typed letters and swaps symbol keys to their shifted symbol (`/` sends `?`, `-` sends `_`). SHIFT with TAB sends back-tab, and with an arrow, home, end or function key sends the shifted form of that key. CTRL sends the control code of a typed character (so `c` sends `^C`), and with an arrow, home, end, paging or function key sends the standard xterm modified form of that key. ALT always puts ESC in front of the key.
- Hold an arrow key to repeat it: the key goes out as soon as you touch it, then repeats until you lift your finger.
- Hidden-keyboard input — terminal input goes through a hidden input field, so keystrokes reach the remote shell directly.
- Live PTY resize, with the terminal padded above the keyboard.
- Adjustable font size: pinch to zoom, or pick a size in settings.
- Dedicated landscape layout.
- Full screen: a floating button at the terminal's top-right corner dismisses the keyboard and hides the extra keys and the header, so the terminal fills the screen and runs under the status bar and the camera cutout, in landscape also under a cutout on the screen's edge. The button stays on screen (kept clear of the cutout) and a second tap brings the keyboard toggle, extra keys and header back. Full screen is for reading: with the extra keys gone there is no keyboard toggle, so leave it to type.
- Text selection with copy to clipboard, and optional selection-follows-finger. The markers move freely across the whole row, through the empty space next to shorter lines too, and keep their column when moved up or down; only text is copied, never the empty space.
- Around 1000 rows of local scrollback; when tmux is attached (or a program tracks the mouse), scroll gestures are forwarded to the remote side instead.
- Tap to click inside a program that tracks the mouse (opencode, vim, lazygit, tmux with mouse on): the tap reaches the remote side as a left click on the tapped cell, so collapsible sections, links and buttons react to it as they do to a mouse click on desktop. A long-press still starts a text selection and a drag still scrolls.
- Clean disconnect from the terminal's close action.
- Known behavior: typing `exit` in a detached terminal session ends the shell and leaves the screen on a Disconnected overlay with a Reconnect action — it should close the terminal screen and go back to the server list instead (see the planned list in the README).

## tmux sessions

<img src="../screenshots/side-menu-multi-sessions-multi-instances.png" height="480" alt="Side menu with multiple tmux sessions" />

- A sessions drawer to switch, create, rename, clone, and delete sessions.
- The drawer opens with the session you are in already on screen, even when the list is long.
- Long-running remote programs (e.g. Claude Code in tmux) survive disconnects.
- Reconnecting re-attaches automatically, to the last session you had open on that server.
- If the server has no tmux installed, Relay offers the install command for its package manager.
- Selecting an instance row detaches tmux and drops you into the server's raw shell.
- An instance that is not connected lists nothing under its name and has no sessions to fold, so its group shows no chevron; tapping its name connects it.
- Every session row has a status dot, refreshed every 2 seconds for each connected server while the app is in the foreground:
  - **Ring** (who is attached): green when Relay is attached, orange when another terminal is, half green and half orange for both, grey for nobody.
  - **Fill** (what it is doing), first match wins: blinking orange after a bell (15 s), blinking light blue while something runs in the session and output is younger than 60 s, yellow when something ran for at least 2 s and then went quiet or stopped and you have not opened the session since, green for the session you are looking at, steady light blue while something runs in it without printing, empty otherwise. The green dot also empties after 5 minutes without output and with nothing running.
  - "Running" means a program is in the foreground of one of the session's panes, or the shell of a pane has a child process (sampled with `ps` every 10 s); background jobs are included. Output alone never turns the dot blue: a shell redraws its prompt when its pane is focused or resized.
  - tmux only flags a bell in a window nobody is viewing, and the flag shows up 1 to 3 s late. A second bell does not re-trigger until the window is selected.
  - The dots stay steady when the system asks for reduced motion.
- A **Dot legend** row sits under the session list, collapsed to one line. Tapping it expands the ring and fill meanings above, each with a sample dot, and tapping again hides it.

## Deep links

Another app can bring Relay straight to a tmux session with a link of the form `relay://?hostname=<machine>&pid=<pid>&at=<arrival>&cwd=<cwd>`, for example a notification about a finished agent session. The link has four parameters, all URL-encoded:

- `hostname` (required): the OS hostname of the machine the session runs on, as `hostname` prints it there. Relay matches it to an instance: first by the hostname it learned when that instance last connected, else by the instance's host, else by the instance's name, each without regard to case. When several match, the active instance wins and then the first in name order.
- `pid` (optional): the process id of the session's process on that machine. Relay opens the tmux session whose pane holds that process.
- `at` (optional): added by the sender on every open, so a repeated press is a new arrival; Relay does not use its value. It comes before `cwd` because everything after a folder path expo-router cannot read is lost.
- `cwd` (optional): the working directory of the session. Without a `pid` it is the locator, and Relay opens the most recently used session in that folder.

Relay opens the instance when it is not connected yet (a first connection still asks you to accept its host key) and switches to the session. When the connection fails, the link waits: reconnect that instance, and Relay opens the session once it is connected. When a `pid` is gone but a session is in that folder, Relay says so and opens that one; when nothing matches, it says so and leaves you on the instance's last session. When no instance is that machine, Relay says so: open that machine as an instance once so Relay learns its name, or rename an instance to the hostname. A folder path that contains `+`, `&` or `#`, or a `%` followed by two hex digits, cannot be matched by the folder fallback, because expo-router decodes query values twice; the pid locator is unaffected.

## Settings

- Light/dark/system theming.
- Terminal preferences: font size; the floating full screen button, whether it is shown at all and how see-through it is (20% to 100%); keyboard compatibility mode; selection-follows-finger.
- Device SSH key management (rename, regenerate, remove, copy).
- An about screen.

## App lock

- Optional biometric app lock (Face ID / fingerprint), off by default; enable it in Settings → Security.
- When enabled, Relay asks for biometric unlock once per app launch.
- Devices without biometric hardware or enrollment bypass the lock.

## Where secrets live

Passwords, private keys, and the device key stay on the device, stored in the OS secure store (`expo-secure-store`), and are sent only to the server they belong to. Accepted host keys are stored with their server profile in local app storage. The app has no analytics or telemetry dependencies.
