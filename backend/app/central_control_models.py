"""Modelos SQLAlchemy da KÔMA Central: dispositivos, comandos remotos, incidentes, operadores e releases."""

from __future__ import annotations

import datetime
import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)

from .database import Base, current_restaurante_id


def _utcnow() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


DEVICE_TYPES = (
    "print_agent_pc",
    "print_agent_android",
    "smartpos_terminal",
    "waiter_mobile",
    "web_kiosk",
)
OS_FAMILIES = ("windows", "linux", "android", "web", "unknown")
LINK_STATES = ("paired", "active", "disabled", "revoked")
OBSERVED_STATES = ("working", "degraded", "offline", "unverified")
REMOTE_COMMAND_TYPES = (
    "request_diagnostics",
    "collect_sanitized_logs",
    "sync_config",
    "request_app_update",
    "restart_component",
    "update_print_config",
    "deactivate_legacy_agent",
    "revoke_device_link",
    "recover_communication",
    "disable_koma_feature",
    "request_managed_install_action",
)
REMOTE_COMMAND_STATUSES = (
    "requested",
    "pending",
    "delivered",
    "running",
    "succeeded",
    "failed",
    "expired",
    "canceled",
)
INCIDENT_STATES = ("open", "acknowledged", "resolved")
OPERATOR_ROLES = (
    "founder",
    "engineering",
    "support",
    "finance",
    "commercial",
    "ai_agent",
)
RELEASE_PLATFORMS = ("windows", "linux", "android", "smartpos", "web")
RELEASE_CHANNELS = ("stable", "beta", "canary")


class ManagedDevice(Base):
    """Equipamento ou aplicativo KÔMA vinculado a um restaurante (tenant-scoped)."""

    __tablename__ = "managed_devices"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    device_uid = Column(String(128), nullable=False)
    friendly_name = Column(String(160), nullable=False)
    device_type = Column(String(32), nullable=False)
    os_family = Column(String(24), nullable=False)
    os_version = Column(String(64), nullable=True)
    app_name = Column(String(64), nullable=False)
    app_version = Column(String(64), nullable=True)
    protocol_version = Column(Integer, nullable=False, default=1, server_default=text("1"))
    capabilities_json = Column(JSON, nullable=False, default=list, server_default="[]")
    link_state = Column(String(24), nullable=False, default="active", server_default="active")
    observed_state = Column(String(24), nullable=False, default="unverified", server_default="unverified")
    is_primary = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    last_working_at = Column(DateTime(timezone=True), nullable=True)
    desired_config_json = Column(JSON, nullable=False, default=dict, server_default="{}")
    desired_config_rev = Column(Integer, nullable=False, default=0, server_default=text("0"))
    applied_config_json = Column(JSON, nullable=False, default=dict, server_default="{}")
    applied_config_rev = Column(Integer, nullable=False, default=0, server_default=text("0"))
    diagnostics_json = Column(JSON, nullable=True)
    print_agent_token_id = Column(
        String,
        ForeignKey("print_agent_tokens.id", ondelete="SET NULL"),
        nullable=True,
    )
    replaced_by_device_id = Column(String(36), nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    revoked_reason = Column(Text, nullable=True)
    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        onupdate=_utcnow,
        server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint("restaurante_id", "device_uid", name="uq_managed_devices_tenant_uid"),
        CheckConstraint(
            "device_type IN ('print_agent_pc','print_agent_android','smartpos_terminal','waiter_mobile','web_kiosk')",
            name="ck_managed_devices_device_type",
        ),
        CheckConstraint(
            "os_family IN ('windows','linux','android','web','unknown')",
            name="ck_managed_devices_os_family",
        ),
        CheckConstraint(
            "link_state IN ('paired','active','disabled','revoked')",
            name="ck_managed_devices_link_state",
        ),
        CheckConstraint(
            "observed_state IN ('working','degraded','offline','unverified')",
            name="ck_managed_devices_observed_state",
        ),
        Index(
            "ix_managed_devices_tenant_states",
            "restaurante_id",
            "link_state",
            "observed_state",
        ),
        Index("ix_managed_devices_print_token", "print_agent_token_id"),
    )


class RemoteDeviceCommand(Base):
    """Fila assinada e idempotente de comandos remotos para dispositivos de um tenant."""

    __tablename__ = "remote_device_commands"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    device_id = Column(
        String(36),
        ForeignKey("managed_devices.id", ondelete="CASCADE"),
        nullable=False,
    )
    command_type = Column(String(64), nullable=False)
    params_json = Column(JSON, nullable=False, default=dict, server_default="{}")
    status = Column(String(24), nullable=False, default="requested", server_default="requested")
    actor_username = Column(String(128), nullable=False)
    actor_role = Column(String(32), nullable=False)
    correlation_id = Column(String(64), nullable=False)
    idempotency_key = Column(String(128), nullable=False)
    nonce = Column(String(64), nullable=False, unique=True)
    signature_hmac = Column(String(128), nullable=False)
    min_protocol_version = Column(Integer, nullable=False, default=1, server_default=text("1"))
    priority = Column(Integer, nullable=False, default=50, server_default=text("50"))
    attempts = Column(Integer, nullable=False, default=0, server_default=text("0"))
    max_attempts = Column(Integer, nullable=False, default=3, server_default=text("3"))
    expires_at = Column(DateTime(timezone=True), nullable=False)
    acked_at = Column(DateTime(timezone=True), nullable=True)
    started_at = Column(DateTime(timezone=True), nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)
    result_code = Column(String(64), nullable=True)
    result_message = Column(Text, nullable=True)
    evidence_json = Column(JSON, nullable=True)
    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        onupdate=_utcnow,
        server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "device_id",
            "idempotency_key",
            name="uq_remote_device_commands_idempotency",
        ),
        CheckConstraint(
            "command_type IN ("
            "'request_diagnostics','collect_sanitized_logs','sync_config',"
            "'request_app_update','restart_component','update_print_config',"
            "'deactivate_legacy_agent','revoke_device_link','recover_communication',"
            "'disable_koma_feature','request_managed_install_action'"
            ")",
            name="ck_remote_device_commands_command_type",
        ),
        CheckConstraint(
            "status IN ('requested','pending','delivered','running','succeeded','failed','expired','canceled')",
            name="ck_remote_device_commands_status",
        ),
        Index(
            "ix_remote_device_commands_poll",
            "restaurante_id",
            "device_id",
            "status",
            "expires_at",
        ),
        Index("ix_remote_device_commands_correlation", "correlation_id"),
    )


class SuperAdminIncidentState(Base):
    """Estado operacional persistido (reconhecido/resolvido) de incidentes por tenant."""

    __tablename__ = "super_admin_incident_states"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    incident_key = Column(String(192), nullable=False)
    group_key = Column(String(128), nullable=False, index=True)
    state = Column(String(24), nullable=False, default="open", server_default="open")
    acknowledged_by = Column(String(128), nullable=True)
    acknowledged_at = Column(DateTime(timezone=True), nullable=True)
    resolved_by = Column(String(128), nullable=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    resolution_evidence = Column(Text, nullable=True)
    notes = Column(Text, nullable=True)
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        onupdate=_utcnow,
        server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "incident_key",
            name="uq_super_admin_incident_states_tenant_key",
        ),
        CheckConstraint(
            "state IN ('open','acknowledged','resolved')",
            name="ck_super_admin_incident_states_state",
        ),
    )


class SuperAdminOperator(Base):
    """Operador da Central KÔMA com papel RBAC e geração de sessão revogável (global)."""

    __tablename__ = "super_admin_operators"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    username = Column(String(128), nullable=False, unique=True)
    display_name = Column(String(160), nullable=False)
    email = Column(String(254), nullable=True)
    password_hash = Column(String(255), nullable=False)
    role = Column(String(24), nullable=False)
    active = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    session_generation = Column(String(64), nullable=False)
    allowed_scopes_json = Column(JSON, nullable=False, default=list, server_default="[]")
    created_by = Column(String(128), nullable=False)
    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        onupdate=_utcnow,
        server_default=func.now(),
    )

    __table_args__ = (
        CheckConstraint(
            "role IN ('founder','engineering','support','finance','commercial','ai_agent')",
            name="ck_super_admin_operators_role",
        ),
    )


class DeviceAppRelease(Base):
    """Catálogo versionado e verificável de releases de aplicativos KÔMA (global)."""

    __tablename__ = "device_app_releases"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    app_name = Column(String(64), nullable=False)
    platform = Column(String(24), nullable=False)
    version = Column(String(64), nullable=False)
    channel = Column(String(16), nullable=False, default="stable", server_default="stable")
    min_protocol_version = Column(Integer, nullable=False, default=1, server_default=text("1"))
    sha256 = Column(String(64), nullable=False)
    download_url = Column(String(512), nullable=False)
    rollback_version = Column(String(64), nullable=True)
    release_notes = Column(Text, nullable=True)
    active = Column(Boolean, nullable=False, default=True, server_default=text("true"))
    created_by = Column(String(128), nullable=False)
    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )

    __table_args__ = (
        UniqueConstraint(
            "app_name",
            "platform",
            "version",
            name="uq_device_app_releases_app_platform_version",
        ),
        CheckConstraint(
            "platform IN ('windows','linux','android','smartpos','web')",
            name="ck_device_app_releases_platform",
        ),
        CheckConstraint(
            "channel IN ('stable','beta','canary')",
            name="ck_device_app_releases_channel",
        ),
    )


__all__ = [
    "DEVICE_TYPES",
    "DeviceAppRelease",
    "INCIDENT_STATES",
    "LINK_STATES",
    "ManagedDevice",
    "OBSERVED_STATES",
    "OPERATOR_ROLES",
    "OS_FAMILIES",
    "RELEASE_CHANNELS",
    "RELEASE_PLATFORMS",
    "REMOTE_COMMAND_STATUSES",
    "REMOTE_COMMAND_TYPES",
    "RemoteDeviceCommand",
    "SuperAdminIncidentState",
    "SuperAdminOperator",
]
