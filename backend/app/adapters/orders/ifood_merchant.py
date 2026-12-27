"""Food Merchant v1.0. Entire-week writes need a fresh comparison and readback."""
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter, field_validator, model_validator

from .ifood_api import IfoodAPI, IfoodAPIError

DAYS = "MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY".split()


class Shift(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dayOfWeek: str
    start: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d(:00)?$")
    duration: int = Field(strict=True, ge=1, le=1440)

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


class ExistingPause(Pause):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")


class Message(BaseModel):
    title: str = ""


class Validation(BaseModel):
    state: str
    message: Message | None = None


class Operation(Validation):
    operation: str
    salesChannel: str
    available: bool = Field(strict=True)
    validations: list[Validation] = []


class Merchant:
    def __init__(self, api: IfoodAPI, merchant_id: UUID):
        self.api = api
        self.mid = merchant_id
        self.root = f"/merchant/v1.0/merchants/{merchant_id}/"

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
        return [p for p in rows if p.end > now]

    def status(self):
        return TypeAdapter(list[Operation]).validate_python(self.read("status"))

    def update_day(self, expected: list[Shift], day: str, shifts: list[Shift]):
        current = self.hours()
        if current != week(expected):
            raise ValueError("Semana alterada. Confira a nova prévia.")
        target = preview_day(current, day, shifts)
        if target != current:
            response = self.api._authorized_request(
                "PUT", self.root + "opening-hours", "opening-hours",
                json={"storeId": str(self.mid), "shifts": [s.model_dump() for s in target]},
            )
            self.api._require_status(response, "opening-hours", expected=201)
            if self.hours() != target:
                raise IfoodAPIError("opening-hours", "readback_mismatch")
        return target

    def pause(self, proposed: Pause, now: datetime):
        if (proposed.start < now or not proposed.description.strip()
                or not timedelta(minutes=1) <= proposed.end - proposed.start <= timedelta(days=7)):
            raise ValueError("Confira o motivo e a duração da pausa.")
        if any(p.start < proposed.end and proposed.start < p.end for p in self.pauses(now)):
            raise ValueError("Já existe pausa neste intervalo.")
        self.api._post(self.root + "interruptions", "interruptions",
                       json=proposed.model_dump(mode="json", exclude={"id"}), expected_status=201)
        rows = self.pauses(now)
        if not any((p.start, p.end, p.description) == (proposed.start, proposed.end, proposed.description) for p in rows):
            raise IfoodAPIError("interruptions", "readback_mismatch")
        return rows

    def remove(self, pause_id: str, now: datetime):
        if not any(p.id == pause_id for p in self.pauses(now)):
            raise ValueError("Pausa não encontrada ou vencida.")
        response = self.api._authorized_request("DELETE", self.root + "interruptions/" + pause_id, "interruptions")
        self.api._require_status(response, "interruptions", expected=204)
        rows = self.pauses(now)
        if any(p.id == pause_id for p in rows):
            raise IfoodAPIError("interruptions", "readback_mismatch")
        return rows
