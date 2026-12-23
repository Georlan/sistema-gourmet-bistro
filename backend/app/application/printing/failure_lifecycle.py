"""Operational window for print failures, shared by the queue and support."""

import datetime
import os

from sqlalchemy import and_

from ...models import PrintJob


def _configured_print_window() -> int:
    default = 6 * 60 * 60
    try:
        return max(1, int(os.getenv("KOMA_PRINT_MAX_UNRESOLVED_AGE_SECONDS", str(default))))
    except (TypeError, ValueError):
        return default


PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS = _configured_print_window()


def print_retry_cutoff(now: datetime.datetime) -> datetime.datetime:
    """Use the original creation time so manual retries cannot extend the job's life."""
    return now - datetime.timedelta(seconds=PRINT_JOB_MAX_UNRESOLVED_AGE_SECONDS)


def actionable_print_failure(cutoff: datetime.datetime):
    """An archived/compacted failure remains terminal; it never re-enters the queue."""
    return and_(
        PrintJob.status == "failed",
        PrintJob.created_at >= cutoff,
        PrintJob.payload_text != "",
    )
