#!/usr/bin/env python3
"""Build a reusable `aryama-office` Vercel Sandbox snapshot with Python data/Office libs and LibreOffice."""
import os
from pathlib import Path

from dotenv import load_dotenv
from vercel.sandbox.sync import SandboxResources, create_sandbox

_PKGS = "numpy pandas matplotlib pint sympy pypdf python-docx openpyxl python-pptx lxml xlsxwriter pillow"


def build_snapshot() -> None:
    """Load backend/.env, provision a Vercel Sandbox, snapshot it, and print the snapshot ID."""
    env_path = Path(__file__).resolve().parents[1] / ".env"
    load_dotenv(env_path)
    has_oidc = bool(os.environ.get("VERCEL_OIDC_TOKEN", "").strip())
    has_tok = all(os.environ.get(k, "").strip() for k in ("VERCEL_TOKEN", "VERCEL_TEAM_ID", "VERCEL_PROJECT_ID"))
    if not (has_oidc or has_tok):
        raise RuntimeError(f"Set VERCEL_OIDC_TOKEN or VERCEL_TOKEN/VERCEL_TEAM_ID/VERCEL_PROJECT_ID in {env_path}.")

    kwargs: dict[str, object] = {"resources": SandboxResources(vcpus=2, memory=4096), "execution_time_limit": 300, "destroy": False}
    if region := os.environ.get("VERCEL_SANDBOX_REGION", "").strip():
        kwargs["region"] = region

    sandbox = create_sandbox(**kwargs)
    try:
        sandbox.run_command("sh", ["-c", (
            "apt-get update && apt-get install -y --no-install-recommends "
            "python3 python3-pip libreoffice-nogui fonts-dejavu fonts-liberation poppler-utils "
            f"&& rm -rf /var/lib/apt/lists/* && python3 -m pip install --no-cache-dir {_PKGS} "
            "&& mkdir -p /tmp/aryama/work/_auto_plots /tmp/aryama/work/.mpl_config /tmp/aryama/input /tmp/aryama/output "
            "&& ln -sfn /tmp/aryama/output /output && ln -sfn /tmp/aryama/output /workspace "
            "&& MPLCONFIGDIR=/tmp/aryama/work/.mpl_config python3 -c 'import matplotlib.pyplot'"
        )], sudo=True, check=True)
        snap = sandbox.snapshot()
        print(f"Built Vercel snapshot: id={snap.id} region={snap.region}\nVERCEL_SANDBOX_SNAPSHOT={snap.id}")
    finally:
        sandbox.destroy(delete_orphan_snapshots=False)


if __name__ == "__main__":
    build_snapshot()
