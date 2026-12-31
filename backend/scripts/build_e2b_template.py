#!/usr/bin/env python3
"""Build the custom `aryama-office` E2B sandbox template."""
import os
from pathlib import Path

from dotenv import load_dotenv
from e2b import Template, default_build_logger


def build_template() -> None:
    """Load backend/.env and build the `aryama-office` template on E2B."""
    env_path = Path(__file__).resolve().parents[1] / ".env"
    load_dotenv(env_path)

    if not os.environ.get("E2B_API_KEY", "").strip():
        raise RuntimeError(f"E2B_API_KEY is not set. Add it to {env_path} or export it in your shell.")

    template = (
        Template()
        .from_template("code-interpreter-v1")
        .apt_install(
            ["libreoffice-nogui", "fonts-dejavu", "fonts-liberation", "poppler-utils"],
            no_install_recommends=True,
        )
        .run_cmd("rm -rf /var/lib/apt/lists/*", user="root")
        .pip_install([
            "pint",
            "sympy",
            "pypdf",
            "python-docx",
            "openpyxl",
            "python-pptx",
            "lxml",
            "xlsxwriter",
            "pillow",
        ])
    )

    info = Template.build(
        template,
        name="aryama-office",
        cpu_count=2,
        memory_mb=2048,
        on_build_logs=default_build_logger(),
    )
    print(f"Built template: name={info.name} template_id={info.template_id} build_id={info.build_id}")


if __name__ == "__main__":
    build_template()
