"""Stage external reads and allow scoped local reads during execution."""
from functools import partial
import json
import time

from app.core.config import settings
from app.services.workspace_network import dataset
from app.orchestrator.workspace_reads import MAX_READS, capabilities, read, reserve, run_with_reads, validate
from app.services.file_workspace import catalog, manifest, publish, stage, visual
from app.tools.code_executor import execute_python_code


def discover(ctx, query):
    schemas = {}
    for op in capabilities(ctx).values():
        if query not in (op.name, op.scope):
            continue
        schema = op.parameters_schema
        if op.name == "read_space_source":
            fields = {k: v for k, v in schema["properties"].items() if k not in {"file_id", "mode"}}
            schema = {**schema, "properties": fields}
        schemas[op.name] = schema
    return schemas


async def run_workspace(ctx, args):
    if not ctx.user_id:
        raise ValueError("Sign in to use the workspace")
    if args.get("discover"):
        return discover(ctx, args["discover"])
    if not args.get("code"):
        options = capabilities(ctx)
        return {
            "datasets": ["dataset:" + key for key in settings.SANDBOX_DATASETS] if ctx.allowed("web") else [],
            "operations": sorted(options),
            "runtime": sorted(capabilities(ctx, runtime=True)),
            "reads_left": MAX_READS - ctx.sdk_reads,
            **manifest(await catalog(ctx)),
            "usage": (
                "import aryama. Discover schemas by operation or scope (documents, github, web). "
                "Use aryama.call(name, **args) only for runtime names. Search is lexical, reads text-only. "
                "Batch up to 3 independent reads with aryama.call_many([{'tool': name, 'args': {}}]). "
                "Use requests_json for staged reads and aryama.result(index) for results. "
                "Use aryama.files(), path(name), read(name), output(name), write(name,data), display_image(image). "
                "Save flat files under /output and restage by ID. No direct network."
            ),
        }
    keys = args.get("files", [])
    datasets = [key for key in keys if key.startswith("dataset:")]
    if datasets and (not ctx.allowed("web") or len(datasets) > 2):
        raise ValueError("Dataset access unavailable or over limit")
    local = [key for key in keys if key not in datasets]
    inputs = await stage(await catalog(ctx), local) if local else []
    requests = json.loads(args.get("requests_json") or "[]")
    if not isinstance(requests, list) or len(requests) > 4:
        raise ValueError("At most four SDK reads")
    plan = [validate(ctx, request) for request in requests]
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
    if result.get("error") or result.get("exit_code") != 0:
        return result
    if "inspect.png" in outputs:
        result["_visual"] = visual(outputs.pop("inspect.png"))
    if outputs:
        result["outputs"] = await publish(ctx, outputs)
    return result
