"""Stage external reads and allow scoped local reads during execution."""
from functools import partial
import json
import time

from app.core.config import settings
from app.services.workspace_network import dataset
from app.orchestrator.workspace_reads import MAX_READS, capabilities, read, reserve, run_with_reads, validate
from app.services.file_workspace import catalog, manifest, publish, stage, visual
from app.tools.code_executor import execute_python_code


async def run_workspace(ctx, args):
    options = capabilities(ctx)
    if not ctx.user_id:
        raise ValueError("Sign in to use the workspace")
    if args.get("discover"):
        return {name: d.parameters_schema for name, d in options.items() if name == args["discover"]}
    if not args.get("code"):
        return {"datasets": ["dataset:" + key for key in settings.SANDBOX_DATASETS] if ctx.allowed("web") else [],
                "operations": sorted(options),
                "runtime": sorted(capabilities(ctx, runtime=True)),
                "reads_left": MAX_READS - ctx.sdk_reads, **manifest(await catalog(ctx)),
                "usage": "Use aryama.call(name, **args) only for runtime names (local lexical search, text only). "
                         "Stage reads with requests_json e.g. [{\"tool\":\"github_list_tree\",\"args\":{}}]. "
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
    plan = [validate(options, request) for request in requests]
    reserve(ctx, len(plan) + len(datasets))
    activity = []
    for key in datasets:
        start = time.perf_counter()
        alias = key.removeprefix("dataset:")
        inputs.append((key, alias, await dataset(alias)))
        activity.append({"tool": "dataset", "ms": round((time.perf_counter()-start)*1000), "failed": False})
    results = [await read(ctx, op, params, activity) for op, params in plan]
    outputs = {}
    execute = partial(execute_python_code, args["code"], staged=inputs, responses=results, exports=outputs)
    result = await run_with_reads(ctx, activity, execute)
    result["activity"] = activity
    if "inspect.png" in outputs:
        result["_visual"] = visual(outputs.pop("inspect.png"))
    if outputs:
        result["outputs"] = await publish(ctx, outputs)
    return result
