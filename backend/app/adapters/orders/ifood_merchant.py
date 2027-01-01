"""Food Merchant v1.0. Entire-week writes need a fresh comparison and readback."""
from datetime import datetime, timedelta, timezone
import re
from time import sleep
from typing import Any, Callable, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, field_validator, model_validator

from .ifood_api import IfoodAPI, IfoodAPIError

DAYS = "MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY".split()
MIN_STATUS_POLL_INTERVAL_SECONDS = 30
# Food interruption changes may be accepted before becoming visible in GET.
_PAUSE_READBACK_DELAYS_SECONDS = (1.5, 2.5)


def _utc_seconds(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(microsecond=0)


def _iso_utc(value: datetime) -> str:
    return _utc_seconds(value).isoformat().replace("+00:00", "Z")


class MerchantSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(min_length=1, max_length=128)
    name: str = ""
    corporateName: str = ""


class MerchantAddress(BaseModel):
    model_config = ConfigDict(extra="ignore")
    country: str = ""
    state: str = ""
    city: str = ""
    postalCode: str = ""
    district: str = ""
    streetName: str = ""
    streetNumber: str = ""
    complement: str = ""
    reference: str = ""
    latitude: float | None = None
    longitude: float | None = None


class MerchantOperationSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")
    name: str = ""
    salesChannels: list[Any] = []


class MerchantDetails(MerchantSummary):
    description: str = ""
    averageTicket: float | None = None
    exclusive: bool | None = None
    type: str = ""
    status: str = ""
    createdAt: str | None = None
    test: bool | None = None
    address: MerchantAddress | None = None
    operations: list[MerchantOperationSummary] = []

    @field_validator("test", mode="before")
    @classmethod
    def normalize_test_marker(cls, value):
        # Food v1 can return the literal TEST. This display field grants no scope.
        return True if value == "TEST" else value


class Shift(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dayOfWeek: str
    start: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d(:00)?$")
    duration: int = Field(strict=True, ge=1, le=1440)

    @field_validator("dayOfWeek")
    @classmethod
    def valid_day(cls, value: str):
        if value not in DAYS:
            raise ValueError("Dia da semana inválido.")
        return value

    @field_validator("start")
    @classmethod
    def seconds(cls, value):
        return value[:5] + ":00"

    def offset(self):
        return DAYS.index(self.dayOfWeek) * 1440 + int(self.start[:2]) * 60 + int(self.start[3:5])


def week(rows: list[Shift]) -> list[Shift]:
    ordered = sorted(rows, key=Shift.offset)
    for i, row in enumerate(ordered):
        limit = ordered[i + 1].offset() if i + 1 < len(ordered) else ordered[0].offset() + 10080
        if row.offset() + row.duration > limit:
            raise ValueError("Horários sobrepostos.")
    return ordered


def preview_day(previous: list[Shift], day: str, changes: list[Shift]) -> list[Shift]:
    if day not in DAYS or any(s.dayOfWeek != day for s in changes):
        raise ValueError("Confira o dia selecionado.")
    return week([s for s in previous if s.dayOfWeek != day] + changes)


class Pause(BaseModel):
    description: str = Field(min_length=1, max_length=255)
    start: AwareDatetime
    end: AwareDatetime

    @model_validator(mode="after")
    def validate_interval(self):
        if self.end <= self.start:
            raise ValueError("Intervalo inválido.")
        return self


class ExistingPause(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    description: str = Field(default="", max_length=255)
    start: AwareDatetime
    end: AwareDatetime

    @field_validator("start", "end", mode="before")
    @classmethod
    def normalize_readback(cls, value):
        # Sandbox echoes UTC wall time without the Z. Keep operator input strict.
        if isinstance(value, str) and len(value) == 19 and value[10] == "T":
            return value + "Z"
        return value

    @field_validator("description", mode="before")
    @classmethod
    def normalize_description(cls, value):
        return "" if value is None else str(value)

    @model_validator(mode="after")
    def validate_interval(self):
        if self.end <= self.start:
            raise ValueError("Intervalo inválido.")
        return self


def _pause_snapshot(rows: list[ExistingPause]):
    return sorted((row.id, row.start, row.end, row.description) for row in rows)


class Message(BaseModel):
    model_config = ConfigDict(extra="ignore")
    title: str = ""
    subtitle: str = ""
    description: str = ""
    priority: str = ""

    @field_validator("priority", mode="before")
    @classmethod
    def normalize_priority(cls, value):
        return str(value) if type(value) is int else value


class Validation(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = ""
    code: str = ""
    state: str
    message: Message | None = None


class Operation(Validation):
    operation: str
    salesChannel: str
    available: bool = Field(strict=True)
    validations: list[Validation] = []
    reopenable: dict[str, Any] | None = None


class Merchant:
    def __init__(self, api: IfoodAPI, merchant_id: UUID):
        self.api = api
        self.mid = merchant_id
        self.write_accepted = False
        self.root = f"/merchant/v1.0/merchants/{merchant_id}/"

    @staticmethod
    def list_units(api: IfoodAPI, *, page: int = 1, size: int = 100) -> list[MerchantSummary]:
        rows = api.list_merchants(page=page, size=size)
        return TypeAdapter(list[MerchantSummary]).validate_python(rows)

    def details(self, payload: dict[str, Any] | None = None) -> MerchantDetails:
        raw = payload if isinstance(payload, dict) and payload.get("id") == str(self.mid) else self.api.get_merchant_details(self.mid)
        parsed = MerchantDetails.model_validate(raw)
        if parsed.id != str(self.mid):
            raise IfoodAPIError("merchant", "merchant_mismatch")
        return parsed

    def read(self, resource: Literal["opening-hours", "interruptions", "status"]):
        return self.api._json(self.api._get_response(self.root + resource, resource), resource)

    def hours(self):
        data = self.read("opening-hours")
        if isinstance(data, dict):
            if "storeId" in data and data["storeId"] != str(self.mid):
                raise IfoodAPIError("opening-hours", "merchant_mismatch")
            data = data.get("shifts")
        if isinstance(data, list):
            data = [{k: v for k, v in row.items() if k != "id"} if isinstance(row, dict) else row for row in data]
        return week(TypeAdapter(list[Shift]).validate_python(data))

    def pauses(self, now: datetime):
        rows = TypeAdapter(list[ExistingPause]).validate_python(self.read("interruptions"))
        if len({p.id for p in rows}) != len(rows):
            raise IfoodAPIError("interruptions", "invalid_response")
        return [p for p in rows if p.end > now]

    def status(self):
        return TypeAdapter(list[Operation]).validate_python(self.read("status"))

    def _write(self, method: str, resource: str, expected: int, **kwargs):
        # A Merchant instance covers one operator request. Never replay a mutation
        # on token refresh. Keep acceptance even when a later read is rejected.
        self.write_accepted = False
        operation = resource.split("/", 1)[0]
        try:
            response = self.api._authorized_request(
                method, self.root + resource, operation, retry_unauthorized=False, **kwargs,
            )
            self.api._require_status(response, operation, expected=expected)
        except IfoodAPIError as exc:
            if exc.operation == operation:
                if exc.reason == "timeout" or exc.status in (408, 504):
                    raise IfoodAPIError(operation, "write_timeout") from None
                if exc.status is None or not 400 <= exc.status < 500:
                    raise IfoodAPIError(operation, "write_uncertain") from None
            raise
        self.write_accepted = True
        return response

    def submit_week(self, expected: list[Shift], target_shifts: list[Shift]):
        """Send once after fresh comparison. Caller owns durable readback receipt."""
        current = self.hours()
        if current != week(expected):
            raise ValueError("Semana alterada. Confira a nova prévia.")
        target = week(target_shifts)
        if target != current:
            self._write(
                "PUT", "opening-hours", 201,
                json={"storeId": str(self.mid), "shifts": [s.model_dump() for s in target]},
            )
        return target

    def update_week(self, expected: list[Shift], target_shifts: list[Shift]):
        current = self.hours()
        if current != week(expected):
            raise ValueError("Semana alterada. Confira a nova prévia.")
        target = week(target_shifts)
        if target != current:
            self._write(
                "PUT", "opening-hours", 201,
                json={"storeId": str(self.mid), "shifts": [s.model_dump() for s in target]},
            )
            if self.hours() != target:
                raise IfoodAPIError("opening-hours", "readback_mismatch")
        return target

    def update_day(self, expected: list[Shift], day: str, shifts: list[Shift]):
        current = self.hours()
        if current != week(expected):
            raise ValueError("Semana alterada. Confira a nova prévia.")
        target = preview_day(current, day, shifts)
        if target != current:
            self._write(
                "PUT", "opening-hours", 201,
                json={"storeId": str(self.mid), "shifts": [s.model_dump() for s in target]},
            )
            if self.hours() != target:
                raise IfoodAPIError("opening-hours", "readback_mismatch")
        return target

    def _confirm_pause_readback(
        self, now: datetime, before: list[ExistingPause],
        matches: Callable[[list[ExistingPause]], bool],
    ) -> list[ExistingPause]:
        baseline = _pause_snapshot(before)
        rows = self.pauses(now)
        for delay in _PAUSE_READBACK_DELAYS_SECONDS:
            if matches(rows):
                return rows
            # Retry a GET only for the exact prior state, never an unexpected
            # conflicting change. Upstream errors (including 429) propagate.
            if _pause_snapshot(rows) != baseline:
                raise IfoodAPIError("interruptions", "readback_mismatch")
            sleep(delay)
            rows = self.pauses(now)
        if not matches(rows):
            raise IfoodAPIError("interruptions", "readback_mismatch")
        return rows

    def submit_pause(self, proposed: Pause, now: datetime, *, expected=None):
        """Send once after exact fresh comparison; durable receipt belongs to caller."""
        description = proposed.description.strip()
        if (proposed.start < now or not description
                or not timedelta(minutes=1) <= proposed.end - proposed.start <= timedelta(days=7)):
            raise ValueError("Confira o motivo e a duração da pausa.")
        before = self.pauses(now)
        if expected is not None and _pause_snapshot(before) != _pause_snapshot(expected):
            raise ValueError("Pausas alteradas. Confira a nova prévia.")
        if any(p.start < proposed.end and proposed.start < p.end for p in before):
            raise ValueError("Já existe pausa neste intervalo.")
        payload = {
            "description": description,
            "start": _iso_utc(proposed.start),
            "end": _iso_utc(proposed.end),
        }
        response = self._write("POST", "interruptions", 201, json=payload)
        created_id: str | None = None
        if response.content:
            try:
                created = response.json()
            except ValueError:
                raise IfoodAPIError("interruptions", "readback_mismatch") from None
            if not isinstance(created, dict) or ("id" in created and (not isinstance(created["id"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", created["id"]))):
                raise IfoodAPIError("interruptions", "readback_mismatch")
            created_id = created.get("id")
        return before, created_id

    def pause(self, proposed: Pause, now: datetime):
        before, created_id = self.submit_pause(proposed, now)
        description = proposed.description.strip()
        start_norm = _utc_seconds(proposed.start)
        end_norm = _utc_seconds(proposed.end)
        baseline = _pause_snapshot(before)

        def matches(rows: list[ExistingPause]) -> bool:
            candidates = [
                i for i, p in enumerate(rows)
                if (created_id is None or p.id == created_id)
                and (_utc_seconds(p.start), _utc_seconds(p.end), p.description.strip())
                == (start_norm, end_norm, description)
            ]
            if len(candidates) != 1:
                return False
            i = candidates[0]
            return _pause_snapshot(rows[:i] + rows[i + 1:]) == baseline

        return self._confirm_pause_readback(now, before, matches)

    def submit_remove(self, pause_id: str, now: datetime, *, expected=None):
        """Send once after fresh comparison; durable receipt belongs to caller."""
        before = self.pauses(now)
        if expected is not None and _pause_snapshot(before) != _pause_snapshot(expected):
            raise ValueError("Pausas alteradas. Confira a nova prévia.")
        if not any(p.id == pause_id for p in before):
            raise ValueError("Pausa não encontrada ou vencida.")
        self._write("DELETE", "interruptions/" + pause_id, 204)
        return before

    def remove(self, pause_id: str, now: datetime):
        before = self.submit_remove(pause_id, now)
        expected = _pause_snapshot([p for p in before if p.id != pause_id])
        return self._confirm_pause_readback(now, before, lambda rows: _pause_snapshot(rows) == expected)
