import type { ServerProfile } from '@/services/connection/server-profile';
import type { TmuxSessionListResult } from '@/services/terminal/terminal-session';

// One value of the index route's query, as useLocalSearchParams hands it
// over: absent, a string, or several strings when a parameter was repeated.
export type FocusLinkParam = string | string[] | null | undefined;

export type FocusLinkParams = {
  // Names the arrival only: the sender adds a new one on every open, so the
  // same target pressed twice is two arrivals. Its value is used nowhere else.
  at?: FocusLinkParam;
  cwd?: FocusLinkParam;
  hostname?: FocusLinkParam;
  pid?: FocusLinkParam;
};

// What a relay:// link asks for: a machine by its OS hostname, and the tmux
// session to focus, by the process it holds or by the folder it is in.
export type FocusRequest = {
  cwd?: string;
  hostname: string;
  pid?: number;
};

// What the index route makes of a relay:// link. A link that is not `none`
// carries a key that names it by its parameters, so the same link is
// recognised when a re-render or a second arrival hands it over again, while
// a link that differs only in `at` is a new arrival.
export type FocusLink =
  | { kind: 'none' }
  | { kind: 'invalid'; key: string }
  | { kind: 'request'; key: string; request: FocusRequest };

// The part of a server profile a link is matched against.
export type FocusProfile = Pick<ServerProfile, 'host' | 'id' | 'label'>;

const PID_PATTERN = /^\d+$/;

export const focusLinkUtil = {
  // hostname is required and non-empty, pid an optional positive integer and
  // cwd an optional non-empty string; at is taken as it comes. With none of
  // the four present there is no link at all, which is a plain launch.
  parse(params: FocusLinkParams): FocusLink {
    const { at, cwd, hostname, pid } = params;
    if (!focusLinkUtil._isLinkPresent({ at, cwd, hostname, pid })) {
      return { kind: 'none' };
    }
    const key = focusLinkUtil._toKey({ at, cwd, hostname, pid });
    const request = focusLinkUtil._toRequest({ at, cwd, hostname, pid });
    if (request === null) {
      return { kind: 'invalid', key };
    }

    return { kind: 'request', key, request };
  },

  // The instance a link's hostname names: first by the hostname remembered
  // for a profile, else by its host, else by its label, each compared without
  // regard to case. Inside the level that matches, the active instance wins a
  // tie and after that the first instance in label order.
  toMatchedProfile(params: {
    activeProfileId: string | null;
    hostnamesById: ReadonlyMap<string, string>;
    hostname: string;
    profiles: FocusProfile[];
  }): FocusProfile | null {
    const { activeProfileId, hostnamesById, hostname, profiles } = params;
    const needle = hostname.toLowerCase();
    const matchers = [
      (profile: FocusProfile): boolean => {
        return hostnamesById.get(profile.id)?.toLowerCase() === needle;
      },
      (profile: FocusProfile): boolean => {
        return profile.host.toLowerCase() === needle;
      },
      (profile: FocusProfile): boolean => {
        return profile.label.toLowerCase() === needle;
      },
    ];
    const matchedProfiles = matchers
      .map((isMatchingProfile) => {
        return profiles.filter(isMatchingProfile);
      })
      .find((profilesOfOneLevel) => {
        return profilesOfOneLevel.length > 0;
      });
    if (matchedProfiles === undefined) {
      return null;
    }

    return focusLinkUtil._toTieWinner({ activeProfileId, profiles: matchedProfiles });
  },

  // Whether a read taken right after the switch shows another session than
  // the one switched to. The on-connect attach is typed into the shell, so on
  // a loaded machine it can land after the switch and put the shell back on
  // the previous session. A listing that failed, or one without a client,
  // settles nothing and answers false.
  isFocusOverridden(params: { listed: TmuxSessionListResult; sessionName: string }): boolean {
    const { listed, sessionName } = params;
    if (listed.kind !== 'sessions' || listed.currentSessionName === null) {
      return false;
    }

    return listed.currentSessionName !== sessionName;
  },

  // The readers below share one vocabulary: undefined for an optional
  // parameter that is absent, null for a parameter that is present but cannot
  // be used. `at` is only checked, never used: it names the arrival and goes
  // into the key, so any single value passes and a repeated one is invalid
  // like any other parameter.
  _toRequest(params: FocusLinkParams): FocusRequest | null {
    const { at, cwd, hostname, pid } = params;
    const matchedHostname = focusLinkUtil._toHostname(hostname);
    const matchedPid = focusLinkUtil._toPid(pid);
    const matchedCwd = focusLinkUtil._toCwd(cwd);
    const isRepeatedAt = focusLinkUtil._isRepeated(at);
    if (isRepeatedAt || matchedHostname === null || matchedPid === null || matchedCwd === null) {
      return null;
    }

    return { ...matchedCwd, hostname: matchedHostname, ...matchedPid };
  },

  _toHostname(hostname: FocusLinkParam): string | null {
    if (typeof hostname !== 'string') {
      return null;
    }
    const trimmedHostname = hostname.trim();
    if (trimmedHostname === '') {
      return null;
    }

    return trimmedHostname;
  },

  _toPid(pid: FocusLinkParam): { pid: number } | null | undefined {
    if (focusLinkUtil._isAbsent(pid)) {
      return undefined;
    }
    if (typeof pid !== 'string' || !PID_PATTERN.test(pid)) {
      return null;
    }
    const parsedPid = Number(pid);
    if (!Number.isSafeInteger(parsedPid) || parsedPid < 1) {
      return null;
    }

    return { pid: parsedPid };
  },

  // An empty cwd is no locator at all, the same way the sender leaves it out.
  _toCwd(cwd: FocusLinkParam): { cwd: string } | null | undefined {
    if (focusLinkUtil._isAbsent(cwd) || cwd === '') {
      return undefined;
    }
    if (typeof cwd !== 'string') {
      return null;
    }

    return { cwd };
  },

  _isLinkPresent(params: FocusLinkParams): boolean {
    const { at, cwd, hostname, pid } = params;

    return (
      !focusLinkUtil._isAbsent(at) ||
      !focusLinkUtil._isAbsent(cwd) ||
      !focusLinkUtil._isAbsent(hostname) ||
      !focusLinkUtil._isAbsent(pid)
    );
  },

  _isAbsent(value: FocusLinkParam): boolean {
    return value === undefined || value === null;
  },

  // A parameter the URL repeated arrives as several values, and no reader
  // can say which one was meant.
  _isRepeated(value: FocusLinkParam): boolean {
    return Array.isArray(value);
  },

  _toTieWinner(params: { activeProfileId: string | null; profiles: FocusProfile[] }): FocusProfile | null {
    const { activeProfileId, profiles } = params;
    const activeProfile = profiles.find((profile) => {
      return profile.id === activeProfileId;
    });
    if (activeProfile !== undefined) {
      return activeProfile;
    }
    const profilesByLabel = [...profiles].sort((left, right) => {
      return left.label.localeCompare(right.label);
    });

    return profilesByLabel[0] ?? null;
  },

  _toKey(params: FocusLinkParams): string {
    const { at, cwd, hostname, pid } = params;

    return JSON.stringify([at ?? null, cwd ?? null, hostname ?? null, pid ?? null]);
  },
};
