from typing import Annotated

from fastapi import Header


PrintActionKey = Annotated[
    str | None,
    Header(
        alias="Idempotency-Key",
        pattern=r"^print-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
    ),
]
