import { useEffect, useState } from 'react';

import { MOBILE_QUERY } from '../lib/constants';

const readMatch = (query) =>
  typeof window !== 'undefined' ? window.matchMedia(query).matches : false;

export const useMediaQuery = (query) => {
  const [matches, setMatches] = useState(() => readMatch(query));

  useEffect(() => {
    const media = window.matchMedia(query);
    const handler = (event) => setMatches(event.matches);
    setMatches(media.matches);
    media.addEventListener('change', handler);
    return () => media.removeEventListener('change', handler);
  }, [query]);

  return matches;
};

export const useIsMobile = (query = MOBILE_QUERY) => useMediaQuery(query);
