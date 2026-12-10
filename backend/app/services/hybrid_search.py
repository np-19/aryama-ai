import re
from typing import List, Dict, Any, Callable

_SYMBOL_REGEX = re.compile(r"[_/\\:\.\+\-#@\d]|[A-Z]{3,}")

def is_symbol_heavy_query(query: str) -> bool:
    """Returns True if the query appears to contain technical tokens, error codes, symbols, or filenames."""
    if not query:
        return False
    return bool(_SYMBOL_REGEX.search(query))

def rrf_merge(
    vec_items: List[Any],
    fts_items: List[Any],
    key_fn: Callable[[Any], str],
    w_vec: float = 1.0,
    w_fts: float = 1.0,
    k: int = 60,
    top_k: int = 5
) -> List[Dict[str, Any]]:
    """
    Reciprocal Rank Fusion:
    score(d) = sum( weight / (k + rank) )
    """
    fused: Dict[str, Dict[str, Any]] = {}

    for rank, item in enumerate(vec_items, start=1):
        key = key_fn(item)
        if key not in fused:
            fused[key] = {
                "key": key,
                "score": 0.0,
                "vec_item": item,
                "fts_item": None,
                "vec_rank": rank,
                "fts_rank": None
            }
        fused[key]["score"] += w_vec / (k + rank)
        fused[key]["vec_item"] = item
        fused[key]["vec_rank"] = rank

    for rank, item in enumerate(fts_items, start=1):
        key = key_fn(item)
        if key not in fused:
            fused[key] = {
                "key": key,
                "score": 0.0,
                "vec_item": None,
                "fts_item": item,
                "vec_rank": None,
                "fts_rank": rank
            }
        fused[key]["score"] += w_fts / (k + rank)
        fused[key]["fts_item"] = item
        fused[key]["fts_rank"] = rank

    sorted_results = sorted(fused.values(), key=lambda x: x["score"], reverse=True)
    return sorted_results[:top_k]
