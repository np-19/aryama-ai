"""Apply the same database migrations used at API startup."""

import asyncio

from app.db.database import engine
from app.main import migrate_database


async def main():
    try:
        await migrate_database()
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
