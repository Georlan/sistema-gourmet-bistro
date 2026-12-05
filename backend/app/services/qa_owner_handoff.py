"""Entrega o cadastro QA ao proprietário pelo convite canônico do KÔMA."""

from datetime import timedelta
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import tenant_session_scope
from ..models import Restaurante, SuperAdminAuditLog, Usuario
from ..security import revoke_user_sessions
from .restaurant_provisioning import (
    QA_OPERATION_END,
    QA_OWNER_HANDOFF,
    get_active_operational_qa_record,
    is_provisional_preparation,
)
from .signup_notifications import enqueue_activation
from .universal_presets import INVITATION_TTL_HOURS
from .universal_provisioning import utc_now


def handoff_qa_owner(
    db: Session,
    tenant_id: int,
    *,
    principal: dict,
    owner_name: str,
    owner_email: str,
) -> dict:
    actor = principal["actor"]
    with tenant_session_scope(db, tenant_id):
        restaurant = (
            db.query(Restaurante)
            .filter_by(id=tenant_id, account_type="test")
            .with_for_update()
            .one_or_none()
        )
        setup = (
            db.query(SuperAdminAuditLog)
            .filter_by(restaurante_id=tenant_id, action="UNIVERSAL_TENANT_PROVISION")
            .order_by(SuperAdminAuditLog.id.desc())
            .first()
            if restaurant
            else None
        )
        original = setup.after_data if setup else {}
        if not original or not original.get("temporary_access") or (
            principal.get("auth_type") != "superadmin_jwt" and original.get("verified_actor") != actor
        ):
            raise HTTPException(404, "Implantação provisória não encontrada para esta credencial.")
        if not is_provisional_preparation(db, tenant_id, allow_qa=False):
            raise HTTPException(409, "A loja já saiu da preparação provisória.")
        owner = (
            db.query(Usuario)
            .filter_by(restaurante_id=tenant_id, id=original["admin_user_id"], cargo="admin")
            .with_for_update()
            .one_or_none()
        )
        if owner is None:
            raise HTTPException(409, "Administrador inicial indisponível.")
        if owner.qa_access_expires_at is None:
            delivered = db.query(SuperAdminAuditLog.id).filter_by(
                restaurante_id=tenant_id, action=QA_OWNER_HANDOFF,
            ).first()
            if delivered and owner.email == owner_email and owner.nome == owner_name:
                return {"id": str(tenant_id), "inviteQueued": True, "idempotentReplay": True}
            raise HTTPException(409, "A entrega desse acesso já foi processada.")
        if db.query(Usuario.id).filter(
            Usuario.restaurante_id == tenant_id, Usuario.email == owner_email, Usuario.id != owner.id,
        ).first():
            raise HTTPException(409, "Já existe um acesso com esse e-mail nesta loja.")

        if get_active_operational_qa_record(db, tenant_id):
            db.add(SuperAdminAuditLog(
                restaurante_id=tenant_id, actor=actor, action=QA_OPERATION_END,
                reason="Entrega da implantação QA ao proprietário.",
                after_data={"mode": "operational_qa", "ended_at": utc_now().isoformat()},
            ))

        revoke_user_sessions(db, user_id=owner.id, restaurante_id=tenant_id)
        owner.nome = owner_name
        owner.email = owner_email
        owner.senha_hash = None
        owner.qa_access_expires_at = None
        owner.status = "pendente_ativacao"
        owner.token_convite = str(uuid4())
        owner.token_expira_em = utc_now() + timedelta(hours=INVITATION_TTL_HOURS)
        enqueue_activation(
            db, protocol=f"qa-owner-{tenant_id}-{owner.id}", kind="qa_owner_handoff",
            restaurant_name=restaurant.nome, representative_name=owner_name,
            email=owner_email, phone=None, token=owner.token_convite,
        )
        db.add(SuperAdminAuditLog(
            restaurante_id=tenant_id, actor=actor, action=QA_OWNER_HANDOFF,
            reason="Credencial provisória revogada e convite do proprietário enfileirado.",
            after_data={"user_id": owner.id, "invite_queued": True},
        ))
        try:
            db.commit()
        except IntegrityError as exc:
            raise HTTPException(409, "O e-mail informado já está em uso nesta loja.") from exc
        return {"id": str(tenant_id), "inviteQueued": True, "idempotentReplay": False}
