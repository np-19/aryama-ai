#!/usr/bin/env python3
"""Compatibility entry point for the database migration command."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.db.migrate import main

if __name__ == "__main__":
    asyncio.run(main())
