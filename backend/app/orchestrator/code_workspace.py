"""Stage read capabilities before execution. Sandbox data cannot drive network calls."""
import asyncio
import json
import time

from app.core.config import settings
from app.services.workspace_network import dataset
from app.orchestrator.registry import tool_registry
from app.services.file_workspace import catalog, manifest, publish, stage, visual
from app.tools.code_executor import execute_python_code

SDK_ONLY = {"github_list_tree", "github_list_commits", "github_get_pr_or_issue"}
READS = SDK_ONLY | {"github_search_code", "github_read_file", "search_web", "fetch_web_page",
                    "get_space_progress", "search_knowledge_base", "get_tool_result"}


def capabilities(ctx):
    return {d.name: d for d in tool_registry.definitions(for_guest=False)
            if d.name in READS and ctx.allowed(d.scope)}


async def run_workspace(ctx, args):
    options = capabilities(ctx)
    if not ctx.user_id:
        raise ValueError("Sign in to use the workspace")
    if args.get("discover"):
        return {name: d.parameters_schema for name, d in options.items() if name == args["discover"]}
    if not args.get("code"):
        return {"datasets": ["dataset:" + key for key in settings.SANDBOX_DATASETS] if ctx.allowed("web") else [],
                "operations": sorted(options), **manifest(await catalog(ctx)),
                "usage": "Stage reads with requests_json e.g. [{\"tool\":\"github_list_tree\",\"args\":{}}]. "
                         "import aryama; aryama.result(0), aryama.files(), aryama.path(name), aryama.read(name), "
                         "aryama.output(name), aryama.write(name,data), aryama.display_image(PIL_image). "
                         "Use pandas, openpyxl, docx, pptx. /workspace and /output persist flat files as chat attachments. Restage by ID. No raw network."}
    keys = args.get("files", [])
    datasets = [key for key in keys if key.startswith("dataset:")]
    if datasets and (not ctx.allowed("web") or len(datasets) > 2):
        raise ValueError("Dataset access unavailable or over limit")
    local = [key for key in keys if key not in datasets]
    inputs = await stage(await catalog(ctx), local) if local else []
    requests = json.loads(args.get("requests_json") or "[]")
    if not isinstance(requests, list) or len(requests) > 4:
        raise ValueError("At most four SDK reads")
    plan = []
    for request in requests:
        op = options.get(request["tool"])
        if not op or (op.scope == "web" and ctx.search_unavailable):
            raise ValueError("Operation not available")
        params = op.parameters_model.model_validate(request.get("args", {})).model_dump(exclude_unset=True)
        plan.append((op, params))
    if ctx.sdk_reads + len(plan) + len(datasets) > 8:
        raise ValueError("Turn read budget exceeded")
    ctx.sdk_reads += len(plan) + len(datasets)
    results = []
    activity = []
    for key in datasets:
        start = time.perf_counter()
        alias = key.removeprefix("dataset:")
        inputs.append((key, alias, await dataset(alias)))
        activity.append({"tool": "dataset", "ms": round((time.perf_counter()-start)*1000), "failed": False})
    for op, params in plan:
        start = time.perf_counter()
        value = await ctx.invoke(op, params)
        if len(json.dumps(value)) > 500_000:
            raise ValueError("Narrow the SDK request")
        failed = isinstance(value, dict) and "error" in value
        await ctx.record_tool_audit(op.name, params, value, "FAILED" if failed else "SUCCESS", start)
        activity.append({"tool": op.name, "ms": round((time.perf_counter()-start)*1000), "failed": failed})
        results.append(value)
    outputs = {}
    result = await asyncio.to_thread(execute_python_code, args["code"], staged=inputs,
                                     responses=results, exports=outputs)
    result["activity"] = activity
    if "inspect.png" in outputs:
        result["_visual"] = visual(outputs.pop("inspect.png"))
    if outputs:
        result["outputs"] = await publish(ctx, outputs)
    return result
