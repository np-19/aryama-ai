import ast
import re
from typing import Any, Dict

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
    "pty", "posix", "commands", "builtin", "builtins"
}

DISALLOWED_ATTRIBUTES = {
    "__subclasses__", "__builtins__", "__globals__",
    "__code__", "__bases__", "__class__"
}

FORBIDDEN_SQL_PATTERNS = [
    r"\b(DROP|DELETE|UPDATE|INSERT|ALTER|TRUNCATE|GRANT|REVOKE)\b",
    r"--",
    r";\s*\w+",
]

class ParameterSanitizer:
    @staticmethod
    def _validate_python_ast(code: str) -> None:
        try:
            tree = ast.parse(code)
        except SyntaxError as e:
            raise ValueError(f"Security Alert: Syntax error in submitted Python code: {str(e)}")

        for node in ast.walk(tree):
            # Check module imports
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root_mod = alias.name.split(".")[0]
                    if root_mod in DISALLOWED_MODULES:
                        raise ValueError(f"Security Alert: Disallowed module import '{alias.name}'.")
            elif isinstance(node, ast.ImportFrom):
                if node.module:
                    root_mod = node.module.split(".")[0]
                    if root_mod in DISALLOWED_MODULES:
                        raise ValueError(f"Security Alert: Disallowed module import from '{node.module}'.")

            # Check attribute access like __subclasses__
            elif isinstance(node, ast.Attribute):
                if node.attr in DISALLOWED_ATTRIBUTES:
                    raise ValueError(f"Security Alert: Disallowed attribute access '{node.attr}'.")

            # Check dangerous call names
            elif isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name):
                    if node.func.id in {"eval", "exec", "__import__", "compile"}:
                        raise ValueError(f"Security Alert: Disallowed function call '{node.func.id}'.")

    @staticmethod
    def sanitize(tool_name: str, arguments: Dict[str, Any], is_guest: bool = False) -> None:
        """
        Validates arguments before execution.
        Raises ValueError if malicious keywords, patterns, or AST anomalies are detected.
        """
        GUEST_RESTRICTED_TOOLS = {
            "execute_python_code",
            "search_web",
            "fetch_web_page",
            "search_knowledge_base",
            "remember_fact",
            "forget_fact",
            "search_memories",
            "search_past_conversations",
        }
        if is_guest and tool_name in GUEST_RESTRICTED_TOOLS:
            raise ValueError(f"Permission Denied: The '{tool_name}' tool requires an authenticated account. Please sign in.")

        if tool_name == "execute_python_code":
            code = arguments.get("code", "")
            # Pattern check
            for pattern in FORBIDDEN_PYTHON_PATTERNS:
                if re.search(pattern, code, re.IGNORECASE):
                    raise ValueError(f"Security Alert: Disallowed code pattern '{pattern}' detected in Python execution.")
            # Structural AST check
            ParameterSanitizer._validate_python_ast(code)

        elif tool_name in ["query_database_stats", "query_db", "database_query"]:
            query = arguments.get("query", "").strip()
            if not query.upper().startswith("SELECT"):
                raise ValueError("Security Alert: Only read-only SELECT queries are permitted.")
            for pattern in FORBIDDEN_SQL_PATTERNS:
                if re.search(pattern, query, re.IGNORECASE):
                    raise ValueError(f"Security Alert: Disallowed SQL token '{pattern}' detected in query.")

        elif tool_name == "calculator":
            expr = arguments.get("expression", "")
            if len(expr) > 500:
                raise ValueError("Expression length exceeds 500 characters.")
