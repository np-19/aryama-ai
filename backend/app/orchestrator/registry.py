from typing import Callable, Any, Dict, List, Optional
from pydantic import BaseModel
import inspect

class ToolDefinition(BaseModel):
    name: str
    description: str
    parameters_schema: Dict[str, Any]
    is_safe: bool = True
    timeout_seconds: float = 10.0

class ToolRegistry:
    def __init__(self):
        self._tools: Dict[str, Callable] = {}
        self._definitions: Dict[str, ToolDefinition] = {}

    def register(
        self,
        name: str,
        description: str,
        parameters_model: type[BaseModel],
        is_safe: bool = True,
        timeout_seconds: float = 10.0
    ):
        """Decorator to register a function as an agent tool with Pydantic parameter schema."""
        def decorator(func: Callable):
            schema = parameters_model.model_json_schema()
            # Clean up schema for Gemini compatibility
            clean_schema = {
                "type": "OBJECT",
                "properties": {},
                "required": schema.get("required", [])
            }
            for prop_name, prop_data in schema.get("properties", {}).items():
                p_type = prop_data.get("type", "string").upper()
                if p_type == "INTEGER":
                    p_type = "INTEGER"
                elif p_type == "NUMBER":
                    p_type = "NUMBER"
                elif p_type == "BOOLEAN":
                    p_type = "BOOLEAN"
                else:
                    p_type = "STRING"
                clean_schema["properties"][prop_name] = {
                    "type": p_type,
                    "description": prop_data.get("description", "")
                }

            self._tools[name] = func
            self._definitions[name] = ToolDefinition(
                name=name,
                description=description,
                parameters_schema=clean_schema,
                is_safe=is_safe,
                timeout_seconds=timeout_seconds
            )
            return func
        return decorator

    def get_tool(self, name: str) -> Optional[Callable]:
        return self._tools.get(name)

    def get_definition(self, name: str) -> Optional[ToolDefinition]:
        return self._definitions.get(name)

    def list_gemini_declarations(self, for_guest: bool = False) -> List[Dict[str, Any]]:
        """Exports tools in Gemini FunctionDeclaration format."""
        GUEST_ALLOWED_TOOLS = {"calculator", "clock"}
        declarations = []
        for defn in self._definitions.values():
            if for_guest and defn.name not in GUEST_ALLOWED_TOOLS:
                continue
            declarations.append({
                "name": defn.name,
                "description": defn.description,
                "parameters": defn.parameters_schema
            })
        return declarations

tool_registry = ToolRegistry()
