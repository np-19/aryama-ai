from typing import Literal, Callable, Any, Dict, List, Optional
from pydantic import BaseModel, Field

GUEST_ALLOWED_TOOLS = frozenset({
    "calculator",
    "clock",
    "get_tool_result",
    "get_ui_spec",
    "render_inline_ui",
    "manage_artifact",
})

ToolScope = Literal["apps", "public", "web", "documents", "github", "memory", "history", "progress", "results", "ui"]


WorkspaceAccess = Literal["none", "staged", "runtime"]


class AppDefinition(BaseModel):
    summary: str
    instructions: str
    domains: tuple[str, ...] = ()
    source_instructions: str = ""


class ToolDefinition(BaseModel):
    app: str | None = None
    workspace: WorkspaceAccess = "none"
    direct: bool = True
    name: str
    description: str
    parameters_schema: Dict[str, Any]
    parameters_model: type[BaseModel] = Field(exclude=True)
    free_once_by: str | None = None
    format_result: Callable[[Any], Any] | None = Field(default=None, exclude=True)
    is_safe: bool = True
    scope: ToolScope = "public"
    timeout_seconds: float = 10.0

class ToolRegistry:
    def __init__(self):
        self.apps: dict[str, AppDefinition] = {}
        self._tools: Dict[str, Callable] = {}
        self._definitions: Dict[str, ToolDefinition] = {}

    def register_app(self, provider: str, *, summary: str, instructions: str,
                     domains: tuple[str, ...] = (), source_instructions: str = "") -> None:
        if provider in self.apps:
            raise ValueError(f"Duplicate app: {provider}")
        self.apps[provider] = AppDefinition(
            summary=summary, instructions=instructions, domains=domains, source_instructions=source_instructions,
        )

    def register(
        self,
        name: str,
        description: str,
        parameters_model: type[BaseModel],
        is_safe: bool = True,
        timeout_seconds: float = 10.0,
        scope: ToolScope = "public",
        free_once_by: str | None = None,
        app: str | None = None,
        workspace: WorkspaceAccess = "none",
        direct: bool = True,
        format_result: Callable[[Any], Any] | None = None,
    ):
        """Decorator to register a function as an agent tool with Pydantic parameter schema."""
        if app and (scope != "apps" or app not in self.apps):
            raise ValueError("Register the app before declaring its account tools.")
        def decorator(func: Callable):
            schema = parameters_model.model_json_schema()
            # Clean up schema for Gemini compatibility
            clean_schema = {
                "type": "OBJECT",
                "properties": {},
                "required": schema.get("required", [])
            }
            for prop_name, prop_data in schema.get("properties", {}).items():
                # Optional[X] comes as anyOf [X, null]: describe it as X.
                base = prop_data
                for option in prop_data.get("anyOf", []):
                    if option.get("type") != "null":
                        base = option
                        break
                p_type = str(base.get("type", "string")).upper()
                if p_type not in ("INTEGER", "NUMBER", "BOOLEAN"):
                    p_type = "STRING"
                prop: Dict[str, Any] = {"type": p_type}
                if prop_data.get("description"):
                    prop["description"] = prop_data["description"]
                # Literal[...] fields: the model picks from a fixed list.
                if base.get("type") == "array" and base.get("items", {}).get("type") == "string":
                    prop["type"] = "ARRAY"
                    prop["items"] = {"type": "STRING"}
                if base.get("enum") and p_type == "STRING":
                    prop["enum"] = [str(v) for v in base["enum"]]
                clean_schema["properties"][prop_name] = prop

            self._tools[name] = func
            self._definitions[name] = ToolDefinition(
                name=name,
                scope=scope, app=app,
                workspace=workspace,
                direct=direct,
                description=description,
                parameters_schema=clean_schema,
                parameters_model=parameters_model,
                free_once_by=free_once_by,
                format_result=format_result,
                is_safe=is_safe,
                timeout_seconds=timeout_seconds
            )
            return func
        return decorator

    def get_tool(self, name: str) -> Optional[Callable]:
        return self._tools.get(name)

    def get_definition(self, name: str) -> Optional[ToolDefinition]:
        return self._definitions.get(name)

    def definitions(self, for_guest: bool = False) -> list[ToolDefinition]:
        return [
            definition for definition in self._definitions.values()
            if not for_guest or definition.name in GUEST_ALLOWED_TOOLS
        ]

    def list_gemini_declarations(self, for_guest: bool = False) -> List[Dict[str, Any]]:
        """Exports tools in Gemini FunctionDeclaration format."""
        declarations = []
        for defn in self.definitions(for_guest):
            if not defn.direct or defn.app:
                continue
            declarations.append({
                "name": defn.name,
                "description": defn.description,
                "parameters": defn.parameters_schema
            })
        return declarations

tool_registry = ToolRegistry()
