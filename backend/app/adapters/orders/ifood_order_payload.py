"""Parse the iFood Food Order details response without storing the raw payload.

Contract: https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/details
Scheduled orders: https://developer.ifood.com.br/en-US/docs/food/guides/modules/order/scheduled-orders
"""

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AliasChoices,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StringConstraints,
    ValidationError,
    model_validator,
)

from ...domain.orders.types import FulfillmentType


class IfoodOrderPayloadError(ValueError):
    """Safe to report without including customer data from iFood."""


def _json_number(value: object) -> Decimal | int | float:
    if type(value) not in (Decimal, int, float):
        raise ValueError("expected a JSON number")
    return value


def _date_string(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("expected a timestamp string")
    # Pydantic accepts numeric strings as epoch timestamps as well.
    datetime.fromisoformat(value)
    return value


Timestamp = Annotated[AwareDatetime, BeforeValidator(_date_string)]
Number = Annotated[Decimal, Field(allow_inf_nan=False), BeforeValidator(_json_number)]
Amount = Annotated[Number, Field(ge=0)]
Quantity = Annotated[Number, Field(gt=0)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
OrderType = Literal["DELIVERY", "TAKEOUT", "DINE_IN"]

_FULFILLMENT: dict[OrderType, FulfillmentType] = {
    "DELIVERY": FulfillmentType.DELIVERY,
    "TAKEOUT": FulfillmentType.PICKUP,
    "DINE_IN": FulfillmentType.DINE_IN,
}


class _IfoodPayload(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True, hide_input_in_errors=True)


class IfoodCustomization(_IfoodPayload):
    id: UUID
    name: Label
    group_name: str | None = Field(default=None, alias="groupName")
    type: str | None = None
    external_code: str | None = Field(default=None, alias="externalCode")
    quantity: Quantity
    unit: str | None = None
    unit_price: Amount = Field(alias="unitPrice")
    addition: Number | None = None
    price: Amount


class IfoodOption(IfoodCustomization):
    index: StrictInt | None = None
    customizations: tuple[IfoodCustomization, ...] = Field(
        default=(),
        validation_alias=AliasChoices("customization", "customizations"),
    )

    @model_validator(mode="before")
    @classmethod
    def _validate_customization_key(cls, value: object) -> object:
        if isinstance(value, dict) and {"customization", "customizations"} <= value.keys():
            raise ValueError("ambiguous customization list")
        return value


class IfoodItem(_IfoodPayload):
    index: StrictInt
    id: UUID
    unique_id: UUID = Field(alias="uniqueId")
    name: Label
    type: str | None = None
    external_code: str | None = Field(default=None, alias="externalCode")
    quantity: Quantity
    unit: str | None = None
    unit_price: Amount = Field(alias="unitPrice")
    price: Amount
    options_price: Amount = Field(alias="optionsPrice")
    customization_price: Amount | None = Field(default=None, alias="customizationPrice")
    total_price: Amount = Field(alias="totalPrice")
    observations: Annotated[str, StringConstraints(max_length=1024)] | None = Field(
        default=None, repr=False,
    )
    options: tuple[IfoodOption, ...] = ()


class IfoodTotal(_IfoodPayload):
    subtotal: Amount = Field(alias="subTotal")
    delivery_fee: Amount = Field(alias="deliveryFee")
    benefits: Amount
    additional_fees: Amount = Field(alias="additionalFees")
    # Preserve the source amount, including the possible excess of benefits.
    # The charge at delivery is separately supplied in payments.pending.
    order_amount: Number = Field(alias="orderAmount")


class IfoodSponsorship(_IfoodPayload):
    name: Label
    value: Amount


class IfoodBenefit(_IfoodPayload):
    value: Amount
    target: Label
    target_id: str | None = Field(default=None, alias="targetId")
    sponsorships: tuple[IfoodSponsorship, ...] = Field(default=(), alias="sponsorshipValues")


class IfoodFeeLiability(_IfoodPayload):
    name: Label
    percentage: Annotated[Number, Field(ge=0, le=100)]


class IfoodFee(_IfoodPayload):
    type: Label
    value: Amount
    liabilities: tuple[IfoodFeeLiability, ...] = ()


class IfoodCashPayment(_IfoodPayload):
    change_for: Amount | None = Field(default=None, alias="changeFor")


class IfoodCardPayment(_IfoodPayload):
    brand: str | None = None


class IfoodPaymentMethod(_IfoodPayload):
    value: Amount
    currency: Literal["BRL"]
    type: Literal["ONLINE", "OFFLINE"]
    method: Label
    prepaid: StrictBool | None = None
    cash: IfoodCashPayment | None = None
    card: IfoodCardPayment | None = None

    @model_validator(mode="after")
    def _validate_prepaid(self) -> "IfoodPaymentMethod":
        if self.prepaid is not None and self.prepaid != (self.type == "ONLINE"):
            raise ValueError("payment type conflicts with prepaid flag")
        return self


class IfoodPayments(_IfoodPayload):
    prepaid: Amount
    pending: Amount
    methods: tuple[IfoodPaymentMethod, ...]


class IfoodSchedule(_IfoodPayload):
    starts_at: Timestamp | None = Field(default=None, alias="deliveryDateTimeStart")
    ends_at: Timestamp | None = Field(default=None, alias="deliveryDateTimeEnd")
    preparation_starts_at: Timestamp | None = Field(default=None, alias="preparationStartDateTime")

    @model_validator(mode="after")
    def _validate_window(self) -> "IfoodSchedule":
        if (self.starts_at is None) != (self.ends_at is None):
            raise ValueError("incomplete scheduling window")
        if self.starts_at is not None and self.ends_at < self.starts_at:
            raise ValueError("inverted scheduling window")
        return self


class IfoodCoordinates(_IfoodPayload):
    latitude: Annotated[Number, Field(ge=-90, le=90)]
    longitude: Annotated[Number, Field(ge=-180, le=180)]


class IfoodDeliveryAddress(_IfoodPayload):
    street: Label = Field(alias="streetName")
    number: Label = Field(alias="streetNumber")
    neighborhood: str | None = None
    city: str | None = None
    state: str | None = None
    postal_code: str | None = Field(default=None, alias="postalCode")
    country: str | None = None
    complement: str | None = None
    reference: str | None = None
    coordinates: IfoodCoordinates | None = None


class IfoodDelivery(_IfoodPayload):
    delivered_by: Literal["IFOOD", "MERCHANT"] = Field(alias="deliveredBy")
    mode: Label
    estimated_at: Timestamp | None = Field(default=None, alias="deliveryDateTime")
    pickup_code: str | None = Field(default=None, alias="pickupCode", repr=False)
    observations: str | None = Field(default=None, repr=False)
    address: IfoodDeliveryAddress | None = Field(default=None, alias="deliveryAddress", repr=False)

    @model_validator(mode="before")
    @classmethod
    def _discard_ifood_destination(cls, value: object) -> object:
        if isinstance(value, dict) and value.get("deliveredBy") == "IFOOD":
            # The restaurant hands the parcel to the courier in this flow.
            return {
                key: field for key, field in value.items()
                if key not in ("deliveryAddress", "observations")
            }
        return value


class IfoodTakeout(_IfoodPayload):
    mode: Label
    estimated_at: Timestamp | None = Field(default=None, alias="takeoutDateTime")
    observations: str | None = Field(default=None, repr=False)


class IfoodDineIn(_IfoodPayload):
    estimated_at: Timestamp | None = Field(default=None, alias="deliveryDateTime")


class IfoodMerchant(_IfoodPayload):
    id: UUID


_SCHEDULE_KEYS = ("scheduled", "schedule", "scheduling")


class IfoodOrder(_IfoodPayload):
    id: UUID
    merchant: IfoodMerchant
    display_id: Label = Field(alias="displayId")
    order_type: OrderType = Field(alias="orderType")
    order_timing: Literal["IMMEDIATE", "SCHEDULED"] = Field(alias="orderTiming")
    created_at: Timestamp = Field(alias="createdAt")
    preparation_starts_at: Timestamp | None = Field(default=None, alias="preparationStartDateTime")
    is_test: StrictBool = Field(alias="isTest")
    category: Literal["FOOD"]
    sales_channel: Literal["IFOOD"] = Field(alias="salesChannel")
    status: Label | None = None
    items: tuple[IfoodItem, ...] = Field(min_length=1)
    total: IfoodTotal
    payments: IfoodPayments
    benefits: tuple[IfoodBenefit, ...] = ()
    additional_fees: tuple[IfoodFee, ...] = Field(default=(), alias="additionalFees")
    delivery: IfoodDelivery | None = None
    takeout: IfoodTakeout | None = None
    dine_in: IfoodDineIn | None = Field(default=None, alias="dineIn")
    schedule: IfoodSchedule | None = Field(
        default=None, validation_alias=AliasChoices(*_SCHEDULE_KEYS),
    )

    @property
    def merchant_id(self) -> UUID:
        return self.merchant.id

    @property
    def fulfillment(self) -> FulfillmentType:
        return _FULFILLMENT[self.order_type]

    @property
    def scheduled_preparation_starts_at(self) -> datetime | None:
        if self.schedule is None or self.schedule.preparation_starts_at is None:
            return self.preparation_starts_at
        # The scheduled window is a lower bound even when smart preparation
        # supplies a separate recommendation.
        if self.preparation_starts_at is None:
            return self.schedule.preparation_starts_at
        return max(self.preparation_starts_at, self.schedule.preparation_starts_at)

    @model_validator(mode="before")
    @classmethod
    def _validate_schedule_key(cls, value: object) -> object:
        if isinstance(value, dict) and sum(key in value for key in _SCHEDULE_KEYS) > 1:
            raise ValueError("ambiguous scheduling window")
        return value

    @model_validator(mode="after")
    def _validate_order(self) -> "IfoodOrder":
        if len({item.unique_id for item in self.items}) != len(self.items):
            raise ValueError("duplicate order line identifier")
        if len({item.index for item in self.items}) != len(self.items):
            raise ValueError("duplicate order line index")
        if self.order_type == "DELIVERY" and self.delivery is None:
            raise ValueError("delivery information is missing")
        if self.order_timing == "SCHEDULED" and self.scheduled_preparation_starts_at is None:
            raise ValueError("scheduled preparation time is missing")
        return self


def parse_ifood_order(
    payload: object, *, expected_merchant_id: UUID | str, expected_order_id: UUID | str,
) -> IfoodOrder:
    """Normalize a Food marketplace order scoped to the authenticated connection."""
    try:
        merchant_id = UUID(str(expected_merchant_id))
        order_id = UUID(str(expected_order_id))
    except (ValueError, TypeError, AttributeError):
        raise IfoodOrderPayloadError("Identidade esperada do iFood inválida.") from None

    try:
        order = IfoodOrder.model_validate(payload)
    except ValidationError as exc:
        first_error = exc.errors(include_input=False, include_context=False, include_url=False)[0]
        field = ".".join(map(str, first_error["loc"]))
        error_type = first_error["type"]
        raise IfoodOrderPayloadError(
            f"Pedido iFood inválido ({field or 'order'}: {error_type})."
        ) from None

    if order.merchant_id != merchant_id or order.id != order_id:
        raise IfoodOrderPayloadError("O pedido iFood não corresponde ao vínculo autenticado.")
    return order
