import { useEffect, useState } from 'react';

const MOBILE_QUERY = '(max-width: 767px)';

const readMatch = (query) =>
  typeof window !== 'undefined' ? window.matchMedia(query).matches : false;

export const useIsMobile = (query = MOBILE_QUERY) => {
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
