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

MAX_READ_LINES, MAX_READ_CHARS, MAX_GREP_BYTES, MAX_GREP_PER_FILE, MAX_GREP_LINE_CHARS = 400, 24_000, 512 * 1024, 8, 400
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
    from app.services.source_sync import should_index_repo_path
    sub = (path or "").strip().strip("/")
    if sub and not in_scope(sub, path_prefix):
        return {"error": "Invalid repository file path."}
    fp = sub or path_prefix.strip("/")
    tree_res = await client.get_recursive_tree(owner, repo, commit_sha, token=token)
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


def _blob_url(owner: str, repo: str, commit_sha: str, rel_path: str, line_num: int) -> str:
    return f"https://github.com/{owner}/{repo}/blob/{commit_sha}/{quote(rel_path)}#L{line_num}"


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
            hits = 0
            rel = fp.relative_to(root).as_posix()
            for idx, line in enumerate(lines):
                if not pat.search(line):
                    continue
                if len(matches) >= limit:
                    return {"matches": matches, "files_matched": len(matched_files), "truncated": True}
                if hits >= MAX_GREP_PER_FILE:
                    truncated = True
                    break
                ln = idx + 1
                item: Dict[str, Any] = {"path": rel, "line": ln, "text": _clip(line), "url": _blob_url(owner, repo, commit_sha, rel, ln)}
                if context_lines > 0:
                    if idx > 0:
                        item["context_before"] = [_clip(lines[j]) for j in range(max(0, idx - context_lines), idx)]
                    if idx + 1 < len(lines):
                        item["context_after"] = [_clip(lines[j]) for j in range(idx + 1, min(len(lines), idx + 1 + context_lines))]
                matches.append(item)
                matched_files.add(rel)
                hits += 1
    return {"matches": matches, "files_matched": len(matched_files), "truncated": truncated}


def _parse_rg_json(
    stdout_b: bytes, root: Path, *, owner: str, repo: str, commit_sha: str, context_lines: int, limit: int,
) -> Dict[str, Any]:
    matches, matched_files, truncated, pending, last_by_file, resolved = [], set(), False, {}, {}, root.resolve()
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
        if et == "context" and context_lines > 0:
            prev = last_by_file.get(rel)
            if prev and 0 < ln - prev["line"] <= context_lines:
                prev.setdefault("context_after", []).append(txt)
            else:
                pending[rel] = (pending.get(rel, []) + [(ln, txt)])[-context_lines:]
        elif et == "match":
            if len(matches) >= limit:
                truncated = True
                break
            item: Dict[str, Any] = {"path": rel, "line": ln, "text": txt, "url": _blob_url(owner, repo, commit_sha, rel, ln)}
            if before := [t for n, t in pending.pop(rel, []) if 0 < ln - n <= context_lines]:
                item["context_before"] = before
            matches.append(item)
            matched_files.add(rel)
            last_by_file[rel] = item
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
        argv = [rg_bin, "--json", "--no-config", "--no-follow", "--max-filesize", "512K", "--max-count", str(MAX_GREP_PER_FILE)]
        if ctx > 0:
            argv.extend(["-C", str(ctx)])
        if not is_regex:
            argv.append("--fixed-strings")
        if not case_sensitive:
            argv.append("--ignore-case")
        if clean_glob:
            argv.append(f"--glob={clean_glob}")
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
    client: GitHubClient, *, owner: str, repo: str, branch: str, commit_sha: str,
    path_prefix: str = "", token: Optional[str] = None, query: str, path: str = "", limit: int = 30, reason: Optional[str] = None,
) -> Dict[str, Any]:
    sub = (path or "").strip().strip("/")
    if sub and not in_scope(sub, path_prefix):
        return {"error": "Invalid repository file path."}
    fp = sub or path_prefix.strip("/")
    if not token:
        return {"repo": f"{owner}/{repo}", "branch": branch, "commit": commit_sha, "method": "api_only", "matches": [],
                "truncated": True, "fallback": reason or "Oversized repo without GitHub auth. Use repo_list_files and repo_read_file."}
    try:
        res = await client.search_code(owner, repo, query, path=fp, token=token, limit=min(10, limit))
        matches = [{"path": it["path"], "line": 1, "text": f"Matched in {it['path']} (open with repo_read_file for exact lines).",
                    "url": f"https://github.com/{owner}/{repo}/blob/{commit_sha}/{quote(it['path'])}"}
                   for it in res.get("items", []) if isinstance(it, dict) and isinstance(it.get("path"), str)]
        return {"repo": f"{owner}/{repo}", "branch": branch, "commit": commit_sha, "method": "api_only",
                "files_matched": len(matches), "matches": matches,
                "truncated": bool(res.get("incomplete_results")) or len(matches) < res.get("total_count", 0),
                **({"fallback": reason} if reason else {})}
    except (GitHubApiError, ValueError) as exc:
        return {"error": f"{exc}. Use repo_list_files and repo_read_file."}


def _format_read_result(raw: str, *, owner: str, repo: str, branch: str, commit_sha: str,
                        file_path: str, start_line: int, end_line: Optional[int]) -> Dict[str, Any]:
    lines = raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    s_line = max(1, int(start_line or 1))
    req_end = int(end_line) if end_line is not None else s_line + (MAX_READ_LINES - 1)
    e_line = min(len(lines), max(s_line, min(req_end, s_line + (MAX_READ_LINES - 1))))
    content = "\n".join(f"{i}: {lines[i - 1]}" for i in range(s_line, e_line + 1))
    if len(content) > MAX_READ_CHARS:
        content = content[:MAX_READ_CHARS] + "\n... (truncated)"
    return {"repo": f"{owner}/{repo}", "branch": branch, "commit": commit_sha, "path": file_path,
            "start_line": s_line, "end_line": e_line, "total_lines": len(lines),
            "url": f"https://github.com/{owner}/{repo}/blob/{commit_sha}/{quote(file_path)}#L{s_line}-L{e_line}", "content": content}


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
