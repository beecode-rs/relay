import { focusLinkUtil } from '@/features/terminal/focus-link-util';
import type {
  FocusLink,
  FocusLinkParam,
  FocusLinkParams,
  FocusProfile,
  FocusRequest,
} from '@/features/terminal/focus-link-util';
import type { TmuxSessionListResult } from '@/services/terminal/terminal-session';

const toProfile = (overrides: Partial<FocusProfile> = {}): FocusProfile => {
  return { host: 'example.com', id: 'profile-1', label: 'work', ...overrides };
};

const toHostnamesById = (entries: [string, string][]): ReadonlyMap<string, string> => {
  return new Map(entries);
};

const INVALID_HOSTNAME_CASES: { params: FocusLinkParams; title: string }[] = [
  { params: { pid: '1' }, title: 'is an invalid link when the hostname is missing' },
  { params: { hostname: '', pid: '1' }, title: 'is an invalid link when the hostname is present but empty' },
  { params: { hostname: '   ', pid: '1' }, title: 'is an invalid link when the hostname is whitespace only' },
  { params: { cwd: '/home/milos' }, title: 'is an invalid link when only a cwd is given' },
  { params: { at: '1700000000000' }, title: 'is an invalid link when only a timestamp is given' },
  { params: { hostname: ['a', 'b'], pid: '1' }, title: 'is an invalid link when the hostname is repeated' },
];

const INVALID_PID_VALUES: FocusLinkParam[] = [
  'abc',
  '',
  '0',
  '-5',
  '12.5',
  '1e3',
  ' 5',
  '5 ',
  '+5',
  '9007199254740993',
  ['1'],
];

const toKeyOf = (focusLink: FocusLink): string | null => {
  if (focusLink.kind === 'none') {
    return null;
  }

  return focusLink.key;
};

const toRequestOf = (focusLink: FocusLink): FocusRequest | null => {
  if (focusLink.kind !== 'request') {
    return null;
  }

  return focusLink.request;
};

const toSessionListing = (currentSessionName: string | null): TmuxSessionListResult => {
  return { currentSessionName, kind: 'sessions', sessionNames: [] };
};

describe('focusLinkUtil.parse', () => {
  it('is no link at all when none of the three parameters is present', () => {
    expect(focusLinkUtil.parse({})).toEqual({ kind: 'none' });
    expect(focusLinkUtil.parse({ cwd: null, hostname: null, pid: null })).toEqual({ kind: 'none' });
    expect(focusLinkUtil.parse({ cwd: undefined, hostname: undefined, pid: undefined })).toEqual({ kind: 'none' });
  });

  it('parses the hostname, the pid as a positive integer and the cwd', () => {
    const focusLink = focusLinkUtil.parse({ cwd: '/home/milos/code/app', hostname: 'mbp.local', pid: '4242' });

    expect(focusLink).toEqual({
      kind: 'request',
      key: expect.any(String),
      request: { cwd: '/home/milos/code/app', hostname: 'mbp.local', pid: 4242 },
    });
  });

  it('leaves an optional parameter that is absent out of the request', () => {
    const request = toRequestOf(focusLinkUtil.parse({ hostname: 'mbp.local' }));

    expect(request).toEqual({ hostname: 'mbp.local' });
    expect(Object.keys(request ?? {})).toEqual(['hostname']);
  });

  it('trims the hostname and keeps the cwd exactly as given', () => {
    const request = toRequestOf(focusLinkUtil.parse({ cwd: ' /home/my app ', hostname: ' mbp.local ' }));

    expect(request).toEqual({ cwd: ' /home/my app ', hostname: 'mbp.local' });
  });

  it('reads an empty cwd as no locator, the way the sender leaves it out', () => {
    const request = toRequestOf(focusLinkUtil.parse({ cwd: '', hostname: 'mbp.local', pid: '7' }));

    expect(request).toEqual({ hostname: 'mbp.local', pid: 7 });
  });

  it('accepts a pid from 1 up to the largest safe integer', () => {
    expect(toRequestOf(focusLinkUtil.parse({ hostname: 'h', pid: '1' }))).toEqual({ hostname: 'h', pid: 1 });
    expect(toRequestOf(focusLinkUtil.parse({ hostname: 'h', pid: '007' }))).toEqual({ hostname: 'h', pid: 7 });
    expect(toRequestOf(focusLinkUtil.parse({ hostname: 'h', pid: String(Number.MAX_SAFE_INTEGER) }))).toEqual({
      hostname: 'h',
      pid: Number.MAX_SAFE_INTEGER,
    });
  });

  it.each(INVALID_HOSTNAME_CASES)('$title', ({ params }) => {
    expect(focusLinkUtil.parse(params)).toEqual({ kind: 'invalid', key: expect.any(String) });
  });

  it.each(INVALID_PID_VALUES)('is an invalid link when the pid is %p', (pid) => {
    expect(focusLinkUtil.parse({ hostname: 'mbp.local', pid })).toEqual({ kind: 'invalid', key: expect.any(String) });
  });

  it('is an invalid link when the cwd is repeated', () => {
    const focusLink = focusLinkUtil.parse({ cwd: ['/home', '/opt'], hostname: 'mbp.local' });

    expect(focusLink).toEqual({ kind: 'invalid', key: expect.any(String) });
  });

  it('keys a link by its parameters, so the same link is recognised again', () => {
    const first = focusLinkUtil.parse({ cwd: '/home/milos', hostname: 'mbp.local', pid: '4242' });
    const again = focusLinkUtil.parse({ cwd: '/home/milos', hostname: 'mbp.local', pid: '4242' });
    const otherPid = focusLinkUtil.parse({ cwd: '/home/milos', hostname: 'mbp.local', pid: '4243' });
    const otherHostname = focusLinkUtil.parse({ hostname: 'other.local', pid: 'abc' });

    expect(toKeyOf(again)).toBe(toKeyOf(first));
    expect(toKeyOf(otherPid)).not.toBe(toKeyOf(first));
    expect(toKeyOf(focusLinkUtil.parse({ hostname: 'mbp.local', pid: 'abc' }))).not.toBe(toKeyOf(otherHostname));
  });

  it('names the arrival by `at`: a new one is a new link and the same one the same link', () => {
    const first = focusLinkUtil.parse({ at: '1700000000000', hostname: 'mbp.local', pid: '4242' });
    const pressedAgain = focusLinkUtil.parse({ at: '1700000000001', hostname: 'mbp.local', pid: '4242' });
    const sameArrival = focusLinkUtil.parse({ at: '1700000000000', hostname: 'mbp.local', pid: '4242' });

    expect(toKeyOf(pressedAgain)).not.toBe(toKeyOf(first));
    expect(toKeyOf(sameArrival)).toBe(toKeyOf(first));
    expect(toRequestOf(pressedAgain)).toEqual(toRequestOf(first));
  });

  it('leaves `at` out of the request: its value is used nowhere but in the key', () => {
    const focusLink = focusLinkUtil.parse({ at: '1700000000000', cwd: '/home/milos', hostname: 'mbp.local' });
    const request = toRequestOf(focusLink);

    expect(request).toEqual({ cwd: '/home/milos', hostname: 'mbp.local' });
    expect(Object.keys(request ?? {})).toEqual(['cwd', 'hostname']);
  });

  it.each(['1700000000000', 'abc', ''])('takes `at` as it comes, even %p', (at) => {
    expect(toRequestOf(focusLinkUtil.parse({ at, hostname: 'mbp.local' }))).toEqual({ hostname: 'mbp.local' });
  });

  it('is an invalid link when `at` is repeated', () => {
    const focusLink = focusLinkUtil.parse({ at: ['1', '2'], hostname: 'mbp.local' });

    expect(focusLink).toEqual({ kind: 'invalid', key: expect.any(String) });
  });

  it('ignores a parameter it does not know, in the key as in the request', () => {
    const withUnknown: FocusLinkParams & { source?: string } = {
      hostname: 'mbp.local',
      pid: '4242',
      source: 'notification',
    };
    const onlyUnknown: FocusLinkParams & { source?: string } = { source: 'notification' };

    expect(toKeyOf(focusLinkUtil.parse(withUnknown))).toBe(
      toKeyOf(focusLinkUtil.parse({ hostname: 'mbp.local', pid: '4242' }))
    );
    expect(toRequestOf(focusLinkUtil.parse(withUnknown))).toEqual({ hostname: 'mbp.local', pid: 4242 });
    expect(focusLinkUtil.parse(onlyUnknown)).toEqual({ kind: 'none' });
  });
});

describe('focusLinkUtil.toMatchedProfile', () => {
  const findProfile = (params: {
    activeProfileId?: string | null;
    hostnamesById?: ReadonlyMap<string, string>;
    hostname: string;
    profiles: FocusProfile[];
  }): FocusProfile | null => {
    const { activeProfileId, hostnamesById, hostname, profiles } = params;

    return focusLinkUtil.toMatchedProfile({
      activeProfileId: activeProfileId ?? null,
      hostnamesById: hostnamesById ?? toHostnamesById([]),
      hostname,
      profiles,
    });
  };

  it('matches nothing when no profile, host or label is the hostname', () => {
    expect(findProfile({ hostname: 'mbp.local', profiles: [toProfile()] })).toBeNull();
    expect(findProfile({ hostname: 'mbp.local', profiles: [] })).toBeNull();
  });

  it('matches the hostname remembered for a profile, without regard to case', () => {
    const profile = toProfile({ host: '100.64.0.9', id: 'profile-1', label: 'laptop' });
    const hostnamesById = toHostnamesById([['profile-1', 'MBP.local']]);

    expect(findProfile({ hostnamesById, hostname: 'mbp.LOCAL', profiles: [profile] })).toBe(profile);
  });

  it('ignores a remembered hostname that does not match and falls back to the host', () => {
    const remembered = toProfile({ host: 'other.example.com', id: 'profile-1', label: 'alpha' });
    const byHost = toProfile({ host: 'MBP.local', id: 'profile-2', label: 'beta' });
    const hostnamesById = toHostnamesById([
      ['profile-1', 'box.local'],
      ['profile-2', 'somewhere-else'],
    ]);
    const profiles = [remembered, byHost];

    expect(findProfile({ activeProfileId: 'profile-1', hostnamesById, hostname: 'mbp.local', profiles })).toBe(byHost);
  });

  it('falls back to the label when neither a remembered hostname nor a host matches', () => {
    const byLabel = toProfile({ host: 'other.example.com', id: 'profile-1', label: 'MBP.Local' });
    const other = toProfile({ host: 'elsewhere.example.com', id: 'profile-2', label: 'beta' });

    expect(findProfile({ hostname: 'mbp.local', profiles: [other, byLabel] })).toBe(byLabel);
  });

  it('prefers a remembered hostname over another profile matching by host or label', () => {
    const byRememberedHostname = toProfile({ host: 'a.example.com', id: 'profile-1', label: 'alpha' });
    const byHost = toProfile({ host: 'mbp.local', id: 'profile-2', label: 'zeta' });
    const byLabel = toProfile({ host: 'c.example.com', id: 'profile-3', label: 'mbp.local' });
    const hostnamesById = toHostnamesById([['profile-1', 'MBP.local']]);
    const hostname = 'mbp.local';

    const allProfiles = [byHost, byLabel, byRememberedHostname];

    expect(findProfile({ activeProfileId: 'profile-2', hostnamesById, hostname, profiles: allProfiles })).toBe(
      byRememberedHostname
    );
    expect(
      findProfile({ activeProfileId: 'profile-2', hostnamesById, hostname, profiles: [byHost, byLabel] })
    ).toBe(byHost);
    expect(findProfile({ activeProfileId: 'profile-2', hostnamesById, hostname, profiles: [byLabel] })).toBe(byLabel);
  });

  it('gives a tie inside one level to the active instance', () => {
    const zeta = toProfile({ host: 'mbp.local', id: 'profile-1', label: 'zeta' });
    const alpha = toProfile({ host: 'mbp.local', id: 'profile-2', label: 'alpha' });

    expect(findProfile({ activeProfileId: 'profile-1', hostname: 'mbp.local', profiles: [zeta, alpha] })).toBe(zeta);
  });

  it('gives a tie without an active instance to the first profile in label order', () => {
    const zeta = toProfile({ host: 'mbp.local', id: 'profile-1', label: 'zeta' });
    const alpha = toProfile({ host: 'mbp.local', id: 'profile-2', label: 'alpha' });

    expect(findProfile({ activeProfileId: 'profile-9', hostname: 'mbp.local', profiles: [zeta, alpha] })).toBe(alpha);
  });

  it('lets the matching level win over the active instance', () => {
    const activeByLabel = toProfile({ host: 'a.example.com', id: 'profile-1', label: 'mbp.local' });
    const byRememberedHostname = toProfile({ host: 'b.example.com', id: 'profile-2', label: 'beta' });
    const hostnamesById = toHostnamesById([['profile-2', 'MBP.local']]);
    const profiles = [activeByLabel, byRememberedHostname];

    expect(findProfile({ activeProfileId: 'profile-1', hostnamesById, hostname: 'mbp.local', profiles })).toBe(
      byRememberedHostname
    );
  });

  it('ignores a remembered hostname of a profile that is no longer saved', () => {
    const profile = toProfile({ host: 'other.example.com', id: 'profile-1', label: 'alpha' });
    const hostnamesById = toHostnamesById([['profile-gone', 'mbp.local']]);

    expect(findProfile({ hostnamesById, hostname: 'mbp.local', profiles: [profile] })).toBeNull();
  });
});

describe('focusLinkUtil.isFocusOverridden', () => {
  it('is true when the listing shows another session than the one focused', () => {
    const isOverridden = focusLinkUtil.isFocusOverridden({ listed: toSessionListing('s-01'), sessionName: 'work' });

    expect(isOverridden).toBe(true);
  });

  it('is false when the listing shows the focused session', () => {
    const isOverridden = focusLinkUtil.isFocusOverridden({ listed: toSessionListing('work'), sessionName: 'work' });

    expect(isOverridden).toBe(false);
  });

  it('is false when the listing settles nothing: no client, or a failed listing', () => {
    const failedListing: TmuxSessionListResult = {
      kind: 'error',
      message: 'Could not list tmux sessions: no server',
    };

    expect(focusLinkUtil.isFocusOverridden({ listed: toSessionListing(null), sessionName: 'work' })).toBe(false);
    expect(focusLinkUtil.isFocusOverridden({ listed: failedListing, sessionName: 'work' })).toBe(false);
  });
});
