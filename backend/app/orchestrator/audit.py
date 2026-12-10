import hashlib
import json
import time
from typing import Any, Dict
from sqlalchemy.ext.asyncio import AsyncSession
from app.db.models import ToolCall

class AuditLogger:
    @staticmethod
    def calculate_hash(tool_name: str, input_args: Dict[str, Any], output_payload: Any) -> str:
        """Calculates deterministic SHA-256 integrity hash of tool execution."""
        canonical_record = json.dumps({
            "tool": tool_name,
            "inputs": input_args,
            "output": output_payload
        }, sort_keys=True, default=str)
        return hashlib.sha256(canonical_record.encode("utf-8")).hexdigest()

    @classmethod
    async def log_call(
        cls,
        db: AsyncSession,
        session_id: str,
        tool_name: str,
        input_args: Dict[str, Any],
        output_payload: Any,
        status: str,
        start_time: float,
        message_id: str = None
    ) -> ToolCall:
        duration_ms = (time.perf_counter() - start_time) * 1000.0
        sha_hash = cls.calculate_hash(tool_name, input_args, output_payload)
        
        call_record = ToolCall(
            session_id=session_id,
            message_id=message_id,
            tool_name=tool_name,
            input_arguments=input_args,
            output_payload=output_payload if isinstance(output_payload, (dict, list)) else {"result": str(output_payload)},
            status=status,
            execution_time_ms=round(duration_ms, 2),
            sha256_hash=sha_hash
        )
        db.add(call_record)
        await db.flush()
        return call_record
