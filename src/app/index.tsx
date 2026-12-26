import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { focusLinkUtil } from '@/features/terminal/focus-link-util';
import { TerminalScreen } from '@/features/terminal/terminal-screen';

// A repeated parameter arrives as several strings, which the parser rejects.
type TerminalRouteParams = {
  at?: string | string[];
  cwd?: string | string[];
  hostname?: string | string[];
  pid?: string | string[];
};

export default function Terminal() {
  const { at, cwd, hostname, pid } = useLocalSearchParams<TerminalRouteParams>();
  // The link is parsed once per set of parameters: the same link re-rendered
  // hands the screen the same object, so it is handled once per arrival.
  const focusLink = useMemo(() => {
    return focusLinkUtil.parse({ at, cwd, hostname, pid });
  }, [at, cwd, hostname, pid]);

  return <TerminalScreen focusLink={focusLink} />;
}
