import ast
from typing import Optional
from pydantic import BaseModel, Field
import sympy
from pint import UnitRegistry
from app.orchestrator.registry import tool_registry

ureg = UnitRegistry()

ALLOWED_MATH_NAMES = {
    "sqrt", "sin", "cos", "tan", "asin", "acos", "atan",
    "log", "log10", "exp", "abs", "floor", "ceil",
    "pi", "E", "oo"
}

def validate_math_ast(expression: str) -> None:
    """Strictly validates math expressions using AST to prevent code injection via sympify."""
    try:
        tree = ast.parse(expression, mode="eval")
    except SyntaxError as e:
        raise ValueError(f"Invalid mathematical syntax: {str(e)}")

    for node in ast.walk(tree):
        if isinstance(node, (ast.Expression, ast.BinOp, ast.UnaryOp, ast.Constant, ast.Load, ast.expr_context)):
            continue
        if isinstance(node, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow, ast.Mod, ast.FloorDiv, ast.USub, ast.UAdd)):
            continue
        elif isinstance(node, ast.Name):
            if node.id not in ALLOWED_MATH_NAMES:
                raise ValueError(f"Disallowed identifier in expression: '{node.id}'")
        elif isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name) or node.func.id not in ALLOWED_MATH_NAMES:
                func_name = getattr(node.func, "id", str(node.func))
                raise ValueError(f"Disallowed function call in expression: '{func_name}'")
            if node.keywords:
                raise ValueError("Keyword arguments are disallowed in math expressions.")
        else:
            raise ValueError(f"Disallowed operation in mathematical expression: {type(node).__name__}")

class CalculatorInput(BaseModel):
    expression: str = Field(description="Mathematical expression to evaluate (e.g. 'sqrt(144) + 15 * 3')")
    convert_to: Optional[str] = Field(default=None, description="Optional unit conversion target (e.g. 'miles', 'degC', 'kg')")

@tool_registry.register(
    name="calculator",
    description="Performs exact mathematical computations and physical unit conversions without relying on LLM arithmetic.",
    parameters_model=CalculatorInput,
    is_safe=True,
    timeout_seconds=5.0
)
def calculate(expression: str, convert_to: Optional[str] = None) -> dict:
    try:
        # Handle Unit Conversions if convert_to is provided
        if convert_to:
            quantity = ureg(expression)
            converted = quantity.to(convert_to)
            return {
                "original": str(quantity),
                "converted": str(converted),
                "numeric_value": float(converted.magnitude)
            }
        
        # Validate AST before evaluating with SymPy to neutralize code execution risks
        validate_math_ast(expression)
        parsed_expr = sympy.sympify(expression, evaluate=True)
        result = float(parsed_expr.evalf())
        return {
            "expression": expression,
            "result": result
        }
    except Exception as e:
        return {"error": f"Calculation error: {str(e)}"}
