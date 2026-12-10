import json
import logging
from app.core.gemini_helper import generate_with_gemini_fallback

logger = logging.getLogger(__name__)

ARBITER_SYSTEM_INSTRUCTION = """You are a strict Memory Relationship Arbiter for an AI assistant.
Your job is to compare an `existing_fact` already stored about a user with a `new_fact` recently observed.
You are also given the CATEGORY and SCOPE of each fact to help you decide.

Classify the relationship into exactly one of three categories:
1. "DUPLICATE":
   - The new fact states the identical attribute, preference, background detail, or premise.
   - It may be phrased in different words, synonyms, grammar, or languages/slang (e.g. Hindi, Hinglish, Spanish).
   - Examples:
     - Existing: "User lives in Agra", New: "my city is agra" -> DUPLICATE
     - Existing: "User lives in Agra", New: "mai agra me rehtaa" -> DUPLICATE
     - Existing: "User prefers dark mode", New: "I always use dark theme" -> DUPLICATE
     - Existing: "User is an AI researcher", New: "I work doing artificial intelligence research" -> DUPLICATE

2. "REPLACE":
   - The new fact contradicts, replaces, or updates the existing fact because they are mutually exclusive.
   - IMPORTANT: If the two facts have DIFFERENT scopes (one is global, one is space-specific), they are almost
     always APPEND — a user can prefer Python globally but use Go in a specific project.
   - Examples (same scope):
     - Existing: "User lives in Agra", New: "I recently relocated to Bangalore" -> REPLACE
     - Existing: "User favorite food is pizza", New: "My favorite food is tacos" -> REPLACE
     - Existing: "User works at Google", New: "I joined Anthropic last week" -> REPLACE
     - Existing: "User uses 2 spaces indentation", New: "Use 4 spaces for my code from now on" -> REPLACE
   - Cross-scope example (global vs space → NOT replace):
     - Existing (global): "User uses Python", New (space): "User uses Go for this project" -> APPEND

3. "APPEND":
   - Both facts are compatible and can co-exist concurrently.
   - The new fact adds an additional skill, interest, hobby, or non-exclusive preference.
   - Always APPEND when scopes differ (global vs space-specific).
   - Examples:
     - Existing: "User knows Python", New: "I also know Rust" -> APPEND
     - Existing: "User likes Italian food", New: "I also enjoy Mexican food" -> APPEND
     - Existing: "User has a dog named Rex", New: "I also adopted a cat named Milo" -> APPEND
     - Existing (global): "User uses VSCode", New (space): "User uses Vim for this project" -> APPEND

Output STRICT JSON only:
{"decision": "DUPLICATE" | "REPLACE" | "APPEND", "reason": "concise explanation"}
"""


async def arbitrate_fact_relation(
    existing_fact: str,
    new_fact: str,
    existing_category: str = "",
    new_category: str = "",
    existing_scope: str = "global",
    new_scope: str = "global",
) -> str:
    """
    Evaluates relationship between existing_fact and new_fact with model fallback.
    Returns 'DUPLICATE', 'REPLACE', 'APPEND', or 'UNCERTAIN'.

    Fix #9: Now scope-aware and category-aware. Cross-scope comparisons (global vs space)
    almost always resolve to APPEND, preventing incorrect REPLACEs when a user has a
    global preference and a different project-specific one.

    Fix #1 (partial): Exact text match is short-circuited before the LLM call.
    """
    if existing_fact.strip().lower() == new_fact.strip().lower():
        return "DUPLICATE"

    # Fix #9: If scopes differ, it's almost certainly APPEND — skip the LLM call entirely.
    if existing_scope != new_scope:
        logger.debug(
            f"Cross-scope arbitration skipped ('{existing_scope}' vs '{new_scope}'): "
            f"defaulting to APPEND for '{existing_fact}' vs '{new_fact}'"
        )
        return "APPEND"

    # Build context-enriched prompt
    scope_label = f"scope={existing_scope}"
    prompt = (
        f'Existing Fact [{existing_category or "unknown"}, {scope_label}]: "{existing_fact}"\n'
        f'New Fact [{new_category or "unknown"}, scope={new_scope}]: "{new_fact}"'
    )

    try:
        raw_text = await generate_with_gemini_fallback(
            contents=prompt,
            system_instruction=ARBITER_SYSTEM_INSTRUCTION,
            temperature=0.0,
            response_mime_type="application/json",
        )
        if raw_text:
            data = json.loads(raw_text)
            decision = data.get("decision", "").upper()
            if decision in ["DUPLICATE", "REPLACE", "APPEND"]:
                return decision
    except Exception as e:
        logger.warning(f"Arbiter error comparing '{existing_fact}' vs '{new_fact}': {e}")

    # Avoid silently accumulating contradictory candidates when the arbiter is unavailable.
    logger.warning("Arbiter returned no valid decision; marking candidate relationship uncertain")
    return "UNCERTAIN"
