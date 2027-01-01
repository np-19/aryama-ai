"""Local coding-agent repository inspector (glob, ripgrep, numbered reads, repo map) + API fallback."""
import asyncio
from collections import Counter
import fnmatch
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
from typing import Any, Dict, List, Optional
from urllib.parse import quote

from app.services.github_client import GitHubApiError, GitHubClient
from app.services.github_url import should_index_repo_path

MAX_READ_LINES, MAX_READ_CHARS, MAX_GREP_BYTES, MAX_GREP_PER_FILE, MAX_GREP_LINE_CHARS = 400, 24_000, 512 * 1024, 8, 400
MAX_API_VERIFY_FILES = 10
_KEY_ROOT_FILES = frozenset({
    "readme.md", "readme.rst", "readme.txt", "readme", "package.json", "pyproject.toml",
    "requirements.txt", "cargo.toml", "go.mod", "dockerfile", "docker-compose.yml",
    "docker-compose.yaml", "makefile", "architecture.md",
})


def in_scope(path: str, prefix: str = "") -> bool:
    clean_prefix = prefix.strip("/")
    return not path or (
        all(part not in {"", ".", ".."} for part in path.split("/"))
        and (not clean_prefix or path == clean_prefix or path.startswith(clean_prefix + "/"))
    )


def build_repo_map(paths: List[str], *, max_lines: int = 28) -> str:
    """Build a compact top-level directory and key-file summary for SpaceContext."""
    if not paths:
        return ""
    top_counts: Counter[str] = Counter()
    sub_counts: Dict[str, Counter[str]] = {}
    root_files: List[str] = []
    for p in paths:
        parts = p.split("/")
        if len(parts) == 1:
            if parts[0].lower() in _KEY_ROOT_FILES or len(root_files) < 6:
                root_files.append(parts[0])
            continue
        top_counts[parts[0]] += 1
        if len(parts) >= 3:
            sub_counts.setdefault(parts[0], Counter())[parts[1]] += 1

    lines: List[str] = []
    for top, count in top_counts.most_common(12):
        lines.append(f"  {top}/ ({count} files)")
        if count >= 15 and top in sub_counts:
            subs = ", ".join(f"{s}/ ({c})" for s, c in sub_counts[top].most_common(5))
            if subs:
                lines.append(f"    -> {subs}")
        if len(lines) >= max_lines - 2:
            break
    key_roots = sorted({f for f in root_files if f.lower() in _KEY_ROOT_FILES}, key=str.lower)[:8]
    if key_roots:
        lines.append("  Root files: " + ", ".join(key_roots))
    return "\n".join(lines[:max_lines])[:1200]


def _glob_matches(rel_path: str, pattern: str) -> bool:
    pat = pattern.strip().lstrip("/")
    if not pat:
        return True
    if "/" not in pat:
        parts = PurePosixPath(rel_path).parts
        return fnmatch.fnmatchcase(parts[-1], pat) or any(fnmatch.fnmatchcase(p, pat) for p in parts)
    regex = "^" + re.sub(r"\\\*\\\*/|\\\*\\\*|\\\*|\\\?", lambda m: {
        r"\*\*/": "(?:.+/)?", r"\*\*": ".*", r"\*": "[^/]*", r"\?": "[^/]",
    }[m.group(0)], re.escape(pat)) + "$"
    return bool(re.fullmatch(regex, rel_path))


def _list_entries_from_paths(
    rel_sizes: List[tuple[str, int]],
    *,
    repo: str, branch: str, commit_sha: str, filter_prefix: str,
    depth: int, glob: Optional[str], max_entries: int, method: str, extra_truncated: bool = False,
) -> Dict[str, Any]:
    limit = min(250, max(1, int(max_entries or 150)))
    max_depth = min(6, max(1, int(depth or 2)))
    glob_pat = (glob or "").strip() or None
    if not glob_pat and filter_prefix and len(rel_sizes) == 1 and rel_sizes[0][0] == filter_prefix:
        p, size = rel_sizes[0]
        return {"repo": repo, "branch": branch, "commit_sha": commit_sha, "path": filter_prefix, "total_matching": 1,
                "truncated": extra_truncated, "method": method,
                "entries": [{"path": p, "type": "blob", **({"size": size} if size >= 0 else {})}]}
    if glob_pat:
        matched = []
        for p, size in sorted(rel_sizes):
            rel = p[len(filter_prefix) + 1:] if filter_prefix and p.startswith(filter_prefix + "/") else p
            if _glob_matches(rel, glob_pat) or _glob_matches(p, glob_pat):
                matched.append({"path": p, "type": "blob", **({"size": size} if size >= 0 else {})})
        return {"repo": repo, "branch": branch, "commit_sha": commit_sha, "path": filter_prefix or "/", "glob": glob_pat,
                "total_matching": len(matched), "truncated": extra_truncated or len(matched) > limit,
                "method": method, "entries": matched[:limit]}

    dir_counts: Counter[str] = Counter()
    file_entries: List[Dict[str, Any]] = []
    for p, size in rel_sizes:
        rel = p[len(filter_prefix) + 1:] if filter_prefix and p.startswith(filter_prefix + "/") else p
        parts = rel.split("/")
        if len(parts) <= max_depth:
            file_entries.append({"path": p, "type": "blob", **({"size": size} if size >= 0 else {})})
        for d in range(1, min(len(parts), max_depth + 1)):
            if len(parts) > d:
                dir_counts["/".join(parts[:d])] += 1

    dir_entries = [
        {"path": f"{filter_prefix}/{d}" if filter_prefix else d, "type": "tree", "file_count": c}
        for d, c in sorted(dir_counts.items())
    ]
    combined = dir_entries + sorted(file_entries, key=lambda e: e["path"])
    return {"repo": repo, "branch": branch, "commit_sha": commit_sha, "path": filter_prefix or "/", "depth": max_depth,
            "total_matching": len(combined), "truncated": extra_truncated or len(combined) > limit,
            "method": method, "entries": combined[:limit]}


def list_local_files(
    root: Path, *, repo: str, branch: str, commit_sha: str, path_prefix: str = "",
    path: str = "", depth: int = 2, glob: Optional[str] = None, max_entries: int = 150,
) -> Dict[str, Any]:
    sub = (path or "").strip().strip("/")
    if sub and not in_scope(sub, path_prefix):
        return {"error": "Invalid repository file path."}
    fp = sub or path_prefix.strip("/")
    base = (root / fp) if fp else root
    if not base.exists():
        return {"error": f"Path '{fp}' not found in repository."}
    if base.is_file():
        return {"repo": repo, "branch": branch, "commit_sha": commit_sha, "path": fp, "total_matching": 1,
                "truncated": False, "method": "snapshot", "entries": [{"path": fp, "type": "blob", "size": base.stat().st_size}]}
    rel_sizes = [
        ((Path(dp) / fn).relative_to(root).as_posix(), (Path(dp) / fn).stat().st_size)
        for dp, _, fns in os.walk(base, followlinks=False) for fn in fns
    ]
    return _list_entries_from_paths(rel_sizes, repo=repo, branch=branch, commit_sha=commit_sha,
                                    filter_prefix=fp, depth=depth, glob=glob, max_entries=max_entries, method="snapshot")


async def list_api_files(
    client: GitHubClient, *, owner: str, repo: str, branch: str, commit_sha: str,
    path_prefix: str = "", token: Optional[str] = None, path: str = "",
    depth: int = 2, glob: Optional[str] = None, max_entries: int = 150,
) -> Dict[str, Any]:
    sub = (path or "").strip().strip("/")
    if sub and not in_scope(sub, path_prefix):
        return {"error": "Invalid repository file path."}
    fp = sub or path_prefix.strip("/")
    tree_res = await client.get_recursive_tree(owner, repo, commit_sha, token=token)
    if sub and not tree_res["truncated"]:
        if not any(
            (e.get("path") or "") == fp or (e.get("path") or "").startswith(fp + "/")
            for e in tree_res["tree"]
        ):
            return {"error": f"Path '{fp}' not found in repository."}
    rel_sizes = [
        (e["path"], int(e["size"]) if "size" in e else -1)
        for e in tree_res["tree"]
        if e.get("type") == "blob" and should_index_repo_path(e.get("path") or "", int(e.get("size") or 0), fp)
    ]
    return _list_entries_from_paths(rel_sizes, repo=f"{owner}/{repo}", branch=branch, commit_sha=commit_sha,
                                    filter_prefix=fp, depth=depth, glob=glob, max_entries=max_entries,
                                    method="api_only", extra_truncated=bool(tree_res["truncated"]))


def _clip(text: str) -> str:
    s = text.rstrip("\r\n")
    return s[:MAX_GREP_LINE_CHARS] + ("..." if len(s) > MAX_GREP_LINE_CHARS else "")


def _is_valid_commit_ref(commit_sha: Optional[str]) -> bool:
    if not isinstance(commit_sha, str):
        return False
    ref = commit_sha.strip()
    return bool(ref) and ".." not in ref and not any(c in ref for c in "/\\?# \t\r\n")


def _encode_repo_path(rel_path: str) -> str:
    return "/".join(quote(seg, safe="") for seg in rel_path.strip("/").split("/") if seg)


def _commit_blob_url(
    owner: str, repo: str, commit_sha: Optional[str], rel_path: str,
    start_line: Optional[int] = None, end_line: Optional[int] = None,
) -> Optional[str]:
    clean_path = _encode_repo_path(rel_path)
    if not clean_path or not _is_valid_commit_ref(commit_sha):
        return None
    base = f"https://github.com/{quote(owner, safe='')}/{quote(repo, safe='')}/blob/{quote(commit_sha.strip(), safe='')}/{clean_path}"
    if start_line is None:
        return base
    if end_line is not None:
        return f"{base}#L{start_line}-L{end_line}"
    return f"{base}#L{start_line}"


def _blob_url(owner: str, repo: str, commit_sha: Optional[str], rel_path: str, line_num: int) -> Optional[str]:
    return _commit_blob_url(owner, repo, commit_sha, rel_path, line_num)


def _match_lines(
    lines: List[str], pat: re.Pattern[str], *, owner: str, repo: str, commit_sha: Optional[str],
    rel: str, context_lines: int, remaining: int,
) -> tuple[List[Dict[str, Any]], bool]:
    file_matches: List[Dict[str, Any]] = []
    truncated = False
    for idx, line in enumerate(lines):
        if not pat.search(line):
            continue
        if len(file_matches) >= remaining or len(file_matches) >= MAX_GREP_PER_FILE:
            truncated = True
            break
        ln = idx + 1
        item: Dict[str, Any] = {"path": rel, "line": ln, "text": _clip(line)}
        url = _blob_url(owner, repo, commit_sha, rel, ln)
        if url:
            item["url"] = url
        else:
            item["revision_verified"] = False
        if context_lines > 0:
            if idx > 0:
                item["context_before"] = [_clip(lines[j]) for j in range(max(0, idx - context_lines), idx)]
            if idx + 1 < len(lines):
                item["context_after"] = [_clip(lines[j]) for j in range(idx + 1, min(len(lines), idx + 1 + context_lines))]
        file_matches.append(item)
    return file_matches, truncated


def _python_grep(
    root: Path, search_dir: Path, *, owner: str, repo: str, commit_sha: str,
    query: str, glob: Optional[str], is_regex: bool, case_sensitive: bool, context_lines: int, limit: int,
) -> Dict[str, Any]:
    try:
        pat = re.compile(query if is_regex else re.escape(query), 0 if case_sensitive else re.IGNORECASE)
    except re.error as exc:
        return {"error": f"Invalid regex pattern: {exc}"}
    matches, matched_files, truncated = [], set(), False
    for dp, dns, fns in os.walk(search_dir, followlinks=False):
        dns.sort()
        for fn in sorted(fns):
            fp = Path(dp) / fn
            if glob and not (_glob_matches(fp.relative_to(search_dir).as_posix(), glob) or _glob_matches(fp.relative_to(root).as_posix(), glob)):
                continue
            try:
                if fp.stat().st_size > MAX_GREP_BYTES:
                    continue
                lines = fp.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                continue
            rel = fp.relative_to(root).as_posix()
            file_matches, file_trunc = _match_lines(
                lines, pat, owner=owner, repo=repo, commit_sha=commit_sha,
                rel=rel, context_lines=context_lines, remaining=limit - len(matches),
            )
            if file_matches:
                matches.extend(file_matches)
                matched_files.add(rel)
            if file_trunc:
                truncated = True
                if len(matches) >= limit:
                    return {"matches": matches, "files_matched": len(matched_files), "truncated": True}
    return {"matches": matches, "files_matched": len(matched_files), "truncated": truncated}


def _parse_rg_json(
    stdout_b: bytes, root: Path, *, owner: str, repo: str, commit_sha: Optional[str], context_lines: int, limit: int,
) -> Dict[str, Any]:
    lines_by_file: Dict[str, Dict[int, str]] = {}
    file_hits: Dict[str, int] = {}
    kept_specs: List[tuple[str, int, str]] = []
    matched_files: set[str] = set()
    truncated = False
    resolved = root.resolve()

    for raw in stdout_b.decode("utf-8", errors="replace").splitlines():
        if not raw.strip():
            continue
        ev = json.loads(raw)
        et, data = ev.get("type"), ev.get("data") or {}
        pt = (data.get("path") or {}).get("text")
        ln = data.get("line_number")
        if not pt or not isinstance(ln, int):
            continue
        try:
            rel = Path(pt).resolve().relative_to(resolved).as_posix()
        except Exception:
            continue
        txt = _clip((data.get("lines") or {}).get("text") or "")
        if et in ("context", "match"):
            lines_by_file.setdefault(rel, {})[ln] = txt
        if et != "match":
            continue
        hits = file_hits.get(rel, 0)
        if hits >= MAX_GREP_PER_FILE:
            truncated = True
            continue
        if len(kept_specs) >= limit:
            truncated = True
            continue
        file_hits[rel] = hits + 1
        kept_specs.append((rel, ln, txt))
        matched_files.add(rel)

    matches: List[Dict[str, Any]] = []
    for rel, ln, txt in kept_specs:
        item: Dict[str, Any] = {"path": rel, "line": ln, "text": txt}
        url = _blob_url(owner, repo, commit_sha, rel, ln)
        if url:
            item["url"] = url
        else:
            item["revision_verified"] = False
        if context_lines > 0:
            file_lines = lines_by_file.get(rel, {})
            before = [file_lines[n] for n in range(max(1, ln - context_lines), ln) if n in file_lines]
            after = [file_lines[n] for n in range(ln + 1, ln + 1 + context_lines) if n in file_lines]
            if before:
                item["context_before"] = before
            if after:
                item["context_after"] = after
        matches.append(item)
    return {"matches": matches, "files_matched": len(matched_files), "truncated": truncated}


async def grep_local_files(
    root: Path, *, owner: str, repo: str, branch: str, commit_sha: str, path_prefix: str = "",
    query: str, path: str = "", glob: Optional[str] = None, is_regex: bool = False,
    case_sensitive: bool = False, context_lines: int = 1, limit: int = 30,
) -> Dict[str, Any]:
    sub = (path or "").strip().strip("/")
    if sub and not in_scope(sub, path_prefix):
        return {"error": "Invalid repository file path."}
    fp = sub or path_prefix.strip("/")
    search_dir = (root / fp) if fp else root
    if not search_dir.exists():
        return {"error": f"Path '{fp}' not found in repository."}
    ctx, max_hits, clean_glob = min(3, max(0, int(context_lines))), min(60, max(1, int(limit or 30))), (glob or "").strip() or None
    if clean_glob and (len(clean_glob) > 120 or any(c in clean_glob for c in "\r\n\x00")):
        return {"error": "Invalid glob filter."}

    if rg_bin := shutil.which("rg"):
        rg_glob = clean_glob[len(fp) + 1:] if clean_glob and fp and clean_glob.startswith(fp + "/") else clean_glob
        argv = [rg_bin, "--json", "--no-config", "--no-follow", "--hidden", "--no-ignore", "--sort", "path",
                "--max-filesize", "512K", "--max-count", str(MAX_GREP_PER_FILE + 1)]
        if ctx > 0:
            argv.extend(["-C", str(ctx)])
        if not is_regex:
            argv.append("--fixed-strings")
        if not case_sensitive:
            argv.append("--ignore-case")
        if rg_glob:
            argv.append(f"--glob={rg_glob}")
        proc = await asyncio.create_subprocess_exec(
            *argv, "--", query, str(search_dir),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            env={"PATH": os.environ.get("PATH", ""), "LANG": "C.UTF-8"},
        )
        try:
            stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=5.0)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return {"error": "Search timed out. Narrow with path or glob."}
        if proc.returncode == 2:
            err = stderr_b.decode("utf-8", errors="replace").splitlines()[:1]
            return {"error": f"Search error: {err[0] if err else 'invalid pattern'}"}
        parsed, method = _parse_rg_json(stdout_b, root, owner=owner, repo=repo, commit_sha=commit_sha, context_lines=ctx, limit=max_hits), "ripgrep"
    else:
        parsed = await asyncio.to_thread(_python_grep, root, search_dir, owner=owner, repo=repo, commit_sha=commit_sha,
                                         query=query, glob=clean_glob, is_regex=is_regex, case_sensitive=case_sensitive, context_lines=ctx, limit=max_hits)
        if "error" in parsed:
            return parsed
        method = "python_grep"
    return {"repo": f"{owner}/{repo}", "branch": branch, "commit": commit_sha, "method": method, **parsed}


async def grep_api_files(
    client: GitHubClient, *, owner: str, repo: str, branch: str, commit_sha: Optional[str],
    path_prefix: str = "", token: Optional[str] = None, query: str, path: str = "",
    glob: Optional[str] = None, is_regex: bool = False, case_sensitive: bool = False,
    context_lines: int = 1, limit: int = 30, reason: Optional[str] = None, default_branch: Optional[str] = None,
) -> Dict[str, Any]:
    sub = (path or "").strip().strip("/")
    if sub and not in_scope(sub, path_prefix):
        return {"error": "Invalid repository file path."}
    fp = sub or path_prefix.strip("/")
    clean_glob = (glob or "").strip() or None
    if clean_glob and (len(clean_glob) > 120 or any(c in clean_glob for c in "\r\n\x00")):
        return {"error": "Invalid glob filter."}
    supported_opts = ["path", "glob", "case_sensitive", "context_lines", "limit"]
    if is_regex:
        return {
            "error": "Regex search (is_regex=true) is not supported in GitHub API fallback mode. Use a literal query, or use repo_list_files and repo_read_file.",
            "method": "api_only", "unsupported_options": ["is_regex"], "supported_options": supported_opts,
        }
    verified_sha = commit_sha.strip() if _is_valid_commit_ref(commit_sha) else None
    if not token:
        return {
            "repo": f"{owner}/{repo}", "branch": branch, **({"commit": verified_sha} if verified_sha else {}),
            "method": "api_only", "matches": [], "truncated": True,
            "provenance": {"mode": "api_only", "verified_commit": None, "index_scope": "unavailable_without_token", "partial": True, "supported_options": supported_opts, "unsupported_options": ["is_regex"]},
            "fallback": reason or "Oversized repo without GitHub auth. Use repo_list_files and repo_read_file.",
        }
    ctx, max_hits = min(3, max(0, int(context_lines))), min(60, max(1, int(limit or 30)))
    try:
        res = await client.search_code(owner, repo, query, path=fp, token=token, limit=min(20, max(10, max_hits)))
        items = [it for it in res.get("items", []) if isinstance(it, dict) and isinstance(it.get("path"), str)]
        candidates: List[str] = []
        seen_paths: set[str] = set()
        for it in items:
            cand = it["path"].strip("/")
            if not cand or cand in seen_paths or not in_scope(cand, fp):
                continue
            rel_sub = cand[len(fp) + 1:] if fp and cand.startswith(fp + "/") else cand
            if clean_glob and not (_glob_matches(rel_sub, clean_glob) or _glob_matches(cand, clean_glob)):
                continue
            seen_paths.add(cand)
            candidates.append(cand)

        to_verify = candidates[:MAX_API_VERIFY_FILES]
        unverified_paths = list(candidates[MAX_API_VERIFY_FILES:])
        matches: List[Dict[str, Any]] = []
        matched_files: set[str] = set()
        stale_count = 0
        hit_truncated = False
        pat = re.compile(re.escape(query), 0 if case_sensitive else re.IGNORECASE)

        if verified_sha is None:
            unverified_paths = candidates
        else:
            for cand_path in to_verify:
                if len(matches) >= max_hits:
                    unverified_paths.append(cand_path)
                    hit_truncated = True
                    continue
                try:
                    raw = await client.get_file_at_ref(owner, repo, cand_path, verified_sha, token=token, max_bytes=MAX_GREP_BYTES)
                except GitHubApiError as exc:
                    if exc.status == 404:
                        stale_count += 1
                    else:
                        unverified_paths.append(cand_path)
                    continue
                lines = raw.replace("\r\n", "\n").replace("\r", "\n").splitlines()
                file_matches, file_trunc = _match_lines(
                    lines, pat, owner=owner, repo=repo, commit_sha=verified_sha,
                    rel=cand_path, context_lines=ctx, remaining=max_hits - len(matches),
                )
                if not file_matches:
                    stale_count += 1
                    continue
                for m in file_matches:
                    m["verified"] = True
                matches.extend(file_matches)
                matched_files.add(cand_path)
                if file_trunc:
                    hit_truncated = True

        partial = bool(
            res.get("incomplete_results")
            or res.get("total_count", 0) > len(items)
            or unverified_paths
            or stale_count > 0
            or clean_glob is not None
            or verified_sha is None
            or (default_branch and branch != default_branch)
        )
        return {
            "repo": f"{owner}/{repo}", "branch": branch,
            **({"commit": verified_sha} if verified_sha else {"revision_verified": False}),
            "method": "api_only", "files_matched": len(matched_files), "matches": matches,
            "truncated": hit_truncated or partial,
            "provenance": {
                "mode": "api_only", "discovery_source": "github_code_search_default_branch",
                "requested_ref": branch, "verified_commit": verified_sha,
                "candidates_checked": len(to_verify) if verified_sha else 0,
                "stale_or_missing_candidates": stale_count, "unverified_candidates": unverified_paths,
                "partial": partial, "supported_options": supported_opts, "unsupported_options": ["is_regex"],
            },
            **({"fallback": reason} if reason else {}),
        }
    except (GitHubApiError, ValueError) as exc:
        return {"error": f"{exc}. Use repo_list_files and repo_read_file."}


def _format_read_result(raw: str, *, owner: str, repo: str, branch: str, commit_sha: Optional[str],
                        file_path: str, start_line: int, end_line: Optional[int]) -> Dict[str, Any]:
    lines = raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    s_line = max(1, int(start_line or 1))
    if s_line > len(lines):
        return {"error": f"start_line ({s_line}) exceeds total lines ({len(lines)}) in '{file_path}'."}
    req_end = int(end_line) if end_line is not None else s_line + (MAX_READ_LINES - 1)
    max_e = min(len(lines), max(s_line, min(req_end, s_line + (MAX_READ_LINES - 1))))
    out_lines: List[str] = []
    total_chars = 0
    actual_end = s_line
    truncated = False
    for i in range(s_line, max_e + 1):
        entry = f"{i}: {lines[i - 1]}"
        add_len = len(entry) + (1 if out_lines else 0)
        if out_lines and total_chars + add_len > MAX_READ_CHARS:
            truncated = True
            break
        if not out_lines and len(entry) > MAX_READ_CHARS:
            out_lines.append(entry[:MAX_READ_CHARS])
            actual_end = i
            truncated = True
            break
        out_lines.append(entry)
        total_chars += add_len
        actual_end = i
    content = "\n".join(out_lines) + ("\n... (truncated)" if truncated else "")
    url = _commit_blob_url(owner, repo, commit_sha, file_path, s_line, actual_end)
    res: Dict[str, Any] = {
        "repo": f"{owner}/{repo}", "branch": branch,
        "path": file_path, "start_line": s_line, "end_line": actual_end, "total_lines": len(lines),
        "content": content,
    }
    if _is_valid_commit_ref(commit_sha):
        res["commit"] = commit_sha.strip()
    if url:
        res["url"] = url
    else:
        res["revision_verified"] = False
    if truncated:
        res["truncated"] = True
    return res


def read_local_file(
    root: Path, *, owner: str, repo: str, branch: str, commit_sha: str, path_prefix: str = "",
    path: str, start_line: int = 1, end_line: Optional[int] = None,
) -> Dict[str, Any]:
    fp = (path or "").strip().lstrip("/")
    if not fp or not in_scope(fp, path_prefix):
        return {"error": "Invalid repository file path."}
    target = (root / fp).resolve()
    if not target.is_relative_to(root.resolve()) or target.is_symlink() or not target.is_file():
        return {"error": f"File '{fp}' not found in repository."}
    return _format_read_result(target.read_text(encoding="utf-8", errors="replace"),
                               owner=owner, repo=repo, branch=branch, commit_sha=commit_sha,
                               file_path=fp, start_line=start_line, end_line=end_line)


async def read_api_file(
    client: GitHubClient, *, owner: str, repo: str, branch: str, commit_sha: str, path_prefix: str = "",
    token: Optional[str] = None, path: str, start_line: int = 1, end_line: Optional[int] = None,
) -> Dict[str, Any]:
    fp = (path or "").strip().lstrip("/")
    if not fp or not in_scope(fp, path_prefix):
        return {"error": "Invalid repository file path."}
    raw = await client.get_file_at_ref(owner, repo, fp, commit_sha, token=token)
    return _format_read_result(raw, owner=owner, repo=repo, branch=branch, commit_sha=commit_sha,
                               file_path=fp, start_line=start_line, end_line=end_line)
