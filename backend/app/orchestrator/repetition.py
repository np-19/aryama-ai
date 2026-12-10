"""Spots a reply stuck in a loop: the same passage repeated word for word, back to back."""
from typing import Optional

MIN_PERIOD = 20      # shorter units are separators or ASCII art, not a loop
MAX_PERIOD = 800     # a loop of whole paragraphs still fits
RUN_CHARS = 2400     # how much exactly periodic tail counts as a loop
MIN_UNIT_WORDS = 4   # "hello\n" * 500 is something a user can ask for


def find_loop(text: str) -> Optional[int]:
    """Where the looping tail of text starts (keeping one copy of the passage), or None.

    The tail is a loop when its last RUN_CHARS characters repeat with some period
    between MIN_PERIOD and MAX_PERIOD, and one period holds several distinct words.
    """
    n = len(text)
    if n < RUN_CHARS + MIN_PERIOD:
        return None
    tail = text[-RUN_CHARS:]
    for p in range(MIN_PERIOD, min(MAX_PERIOD, n - RUN_CHARS) + 1):
        if text[n - RUN_CHARS - p:n - p] != tail:
            continue
        if len(set(tail[-p:].split())) < MIN_UNIT_WORDS:
            return None
        # Walk back to where the repetition began, then keep a single copy.
        start = n - RUN_CHARS
        while start - p >= 0 and text[start - p] == text[start]:
            start -= 1
        return min(n, start + p)
    return None
