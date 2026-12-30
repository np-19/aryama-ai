"""Make a single persistence decision before publishing a terminal event."""
import asyncio
import time
from dataclasses import dataclass, field
from typing import Optional

import anyio

from app.orchestrator.turn_state import Phase, StreamEvent, TurnState
from app.services.chat_turns import ChatTurnPersistence, SaveFailure


@dataclass
class TurnLifecycle:
    turn: TurnState
    persistence: ChatTurnPersistence
    request_id: str
    user_prompt: str
    user_message_already_persisted: bool = False
    undo_on_stop: bool = True
    image_attachment_metas: list[dict] | None = None
    image_attachment_meta: dict | None = None
    phase: Phase = field(default=Phase.ACTIVE, init=False)

    async def stop(self) -> None:
        if self.phase is not Phase.ACTIVE or self.persistence.session_deleted():
            return
        if not self.undo_on_stop or "".join(self.turn.text).strip():
            await self.finish("stopped")
        else:
            await self._discard()

    async def _discard(self) -> None:
        self.phase = Phase.DISCARDED
        with anyio.CancelScope(shield=True):
            await self.persistence.discard_unanswered_prompt()

    async def fail(self) -> None:
        if self.phase is not Phase.ACTIVE:
            return
        if self.undo_on_stop and self.user_message_already_persisted and not self.persistence.regenerate_message_id:
            await self._discard()
        else:
            self.phase = Phase.FAILED

    async def finish(self, stop_reason: str | None = None) -> StreamEvent:
        if self.phase is not Phase.ACTIVE:
            raise RuntimeError("Turn already finalized")
        self.phase = Phase.SAVING
        # A disconnect during commit must not start a second save or release
        # the session lease before this write settles.
        with anyio.CancelScope(shield=True):
            saving = asyncio.create_task(self._save(stop_reason))
            try:
                return await asyncio.shield(saving)
            except asyncio.CancelledError:
                await saving
                raise

    def _extract_reasoning(self) -> tuple[Optional[str], Optional[int]]:
        """Return (capped_reasoning_text, duration_ms) for the current turn, or (None, None)."""
        live = self.turn
        raw = "".join(live.reasoning.parts).strip()
        if not raw:
            return None, None
        max_chars = 32_000
        if len(raw) > max_chars:
            raw = raw[: max_chars - 1].rstrip() + "…"
        started = live.reasoning.started
        if started is None:
            return raw, None
        ended = live.reasoning.ended or time.perf_counter()
        return raw, max(0, round((ended - started) * 1000))

    async def _save(self, stop_reason: str | None) -> StreamEvent:
        live = self.turn
        usage = live.usage.snapshot()
        reasoning_text, reasoning_ms = self._extract_reasoning()
        message_id = await self.persistence.save_reply(
            final_text="".join(live.text),
            user_prompt=self.user_prompt,
            turn_executed_tools=live.tools,
            turn_images=live.images,
            turn_usage=usage,
            mem_ctx=live.mem_ctx,
            image_attachment_metas=self.image_attachment_metas,
            image_attachment_meta=self.image_attachment_meta,
            current_img_atts=live.img_atts,
            interrupted=bool(stop_reason),
            stop_reason=stop_reason,
            user_message_already_persisted=self.user_message_already_persisted,
            reasoning=reasoning_text,
            reasoning_duration_ms=reasoning_ms,
        )
        if not isinstance(message_id, str) or not message_id:
            failed = not isinstance(message_id, SaveFailure) or message_id is SaveFailure.WRITE_FAILED
            self.phase = Phase.FAILED if failed else Phase.SUPERSEDED
            return {
                "type": "error", "request_id": self.request_id, "retryable": failed,
                "code": "persistence_failed" if failed else "reply_superseded",
                "message": "Could not save the reply." if failed else "This reply was not saved. Refresh the chat.",
            }
        self.phase = Phase.SAVED
        return {"type": "done", "duration_ms": round((time.perf_counter() - live.started) * 1000, 1),
                "model": self.persistence.model_id, "usage": usage, "message_id": message_id,
                "stop_reason": stop_reason}
