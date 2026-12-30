import { useEffect, useState } from 'react';

import { MOBILE_QUERY } from '../lib/constants';

const readMatch = (query: string): boolean =>
  typeof window !== 'undefined' ? window.matchMedia(query).matches : false;

export const useMediaQuery = (query: string): boolean => {
  const [matches, setMatches] = useState<boolean>(() => readMatch(query));

  useEffect(() => {
    const media = window.matchMedia(query);
    const handler = (event: MediaQueryListEvent): void => setMatches(event.matches);
    setMatches(media.matches);
    media.addEventListener('change', handler);
    return () => media.removeEventListener('change', handler);
  }, [query]);

  return matches;
};

export const useIsMobile = (query = MOBILE_QUERY): boolean => useMediaQuery(query);
