import ast
import re
from typing import Any, Dict

from app.orchestrator.registry import GUEST_ALLOWED_TOOLS

FORBIDDEN_PYTHON_PATTERNS = [
    r"\bos\s*\.\s*(system|popen|spawn|kill|remove|unlink|rmdir)",
    r"\bsubprocess\s*\.",
    r"\bshutil\s*\.\s*(rmtree|move|copyfile)",
    r"\bimportlib\s*\.",
    r"\b__import__\b",
    r"\bopen\s*\(\s*['\"][^'\"]*(\.env|/etc/|/root|/proc)",
    r"\bsocket\s*\.",
    r"\burllib\s*\.",
    r"\brequests\s*\.",
]

DISALLOWED_MODULES = {
    "os", "subprocess", "shutil", "sys", "importlib",
    "socket", "urllib", "requests", "http", "ctypes",
    "pty", "posix", "commands", "builtin", "builtins",
    "pathlib", "httpx", "aiohttp", "tempfile", "glob",
    "fnmatch", "pickle", "marshal", "inspect", "signal",
    "multiprocessing", "ssl", "ftplib", "smtplib", "xmlrpc",
    "webbrowser",
}

DISALLOWED_ATTRIBUTES = {
    "__subclasses__", "__builtins__", "__globals__",
    "__code__", "__bases__", "__class__", "__import__",
}

DISALLOWED_CALLS = {
    "eval", "exec", "__import__", "compile", "open",
    "getattr", "setattr", "delattr", "globals", "locals", "vars", "breakpoint", "input",
}

_FILE_IO_MODULES = {"os", "pathlib", "glob", "fnmatch", "shutil", "tempfile"}
_ARYAMA_FILE_HINT = (
    " Use `import aryama` helpers instead: aryama.files(), aryama.path(name), "
    "aryama.read(name), aryama.output(name), or aryama.write(name, data)."
)


class ParameterSanitizer:
    @staticmethod
    def _validate_python_ast(code: str) -> None:
        try:
            tree = ast.parse(code)
        except SyntaxError as e:
            raise ValueError(f"Security Alert: Syntax error in submitted Python code: {str(e)}")

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root_mod = alias.name.split(".")[0]
                    if root_mod in DISALLOWED_MODULES:
                        hint = _ARYAMA_FILE_HINT if root_mod in _FILE_IO_MODULES else ""
                        raise ValueError(f"Security Alert: Disallowed module import '{alias.name}'.{hint}")
            elif isinstance(node, ast.ImportFrom):
                if node.module:
                    root_mod = node.module.split(".")[0]
                    if root_mod in DISALLOWED_MODULES:
                        hint = _ARYAMA_FILE_HINT if root_mod in _FILE_IO_MODULES else ""
                        raise ValueError(f"Security Alert: Disallowed module import from '{node.module}'.{hint}")
            elif isinstance(node, ast.Attribute):
                if node.attr in DISALLOWED_ATTRIBUTES:
                    raise ValueError(f"Security Alert: Disallowed attribute access '{node.attr}'.")
            elif isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name):
                    if node.func.id in DISALLOWED_CALLS:
                        hint = _ARYAMA_FILE_HINT if node.func.id == "open" else ""
                        raise ValueError(f"Security Alert: Disallowed function call '{node.func.id}'.{hint}")

    @staticmethod
    def sanitize(tool_name: str, arguments: Dict[str, Any], is_guest: bool = False) -> None:
        """
        Validates arguments before execution.
        Raises ValueError if malicious keywords, patterns, or AST anomalies are detected.
        """
        if is_guest and tool_name not in GUEST_ALLOWED_TOOLS:
            raise ValueError(f"Permission Denied: The '{tool_name}' tool requires an authenticated account. Please sign in.")

        if tool_name == "execute_python_code":
            code = arguments.get("code", "")
            for pattern in FORBIDDEN_PYTHON_PATTERNS:
                if re.search(pattern, code, re.IGNORECASE):
                    raise ValueError(f"Security Alert: Disallowed code pattern '{pattern}' detected in Python execution.")
            ParameterSanitizer._validate_python_ast(code)

        elif tool_name == "calculator":
            expr = arguments.get("expression", "")
            if len(expr) > 500:
                raise ValueError("Expression length exceeds 500 characters.")
