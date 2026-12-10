"""Readable defaults for the web process and background worker."""
import logging


def configure_console_logging(*, sql_logging: bool = False) -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s | %(message)s",
        datefmt="%H:%M:%S",
    )
    for name in ("httpx", "httpcore", "pymongo", "google_genai"):
        logging.getLogger(name).setLevel(logging.WARNING)
    logging.getLogger("sqlalchemy.engine").setLevel(logging.INFO if sql_logging else logging.WARNING)
