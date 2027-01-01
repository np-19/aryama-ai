"""Apply pending database migrations before API and worker rollout."""

import asyncio

from app.db.database import engine
from app.db.schema import migrate_database


async def main():
    try:
        await migrate_database()
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
