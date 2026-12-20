"""Read-only adapter for the teammate's SQLite incident evidence database."""
from __future__ import annotations

__version__ = "1.0"


class DatasetError(Exception):
    """A dataset problem that must be reported, never papered over. ``status`` is the suggested HTTP status."""

    def __init__(self, message: str, status: int = 422, code: str = "dataset_error"):
        super().__init__(message)
        self.status = status
        self.code = code
