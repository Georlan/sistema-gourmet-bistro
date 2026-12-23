from pathlib import Path

import pytest
from pydantic import ValidationError

from app.routes.auth import GdprOptOutRequest


ROOT = Path(__file__).resolve().parents[2]


def test_privacy_request_rejects_empty_or_implausible_phone():
    with pytest.raises(ValidationError):
        GdprOptOutRequest(telefone="")
    with pytest.raises(ValidationError):
        GdprOptOutRequest(telefone="123")


def test_privacy_request_does_not_reintroduce_phone_in_audit_log():
    source = (ROOT / "backend/app/routes/auth.py").read_text(encoding="utf-8")
    handler = source.split("def gdpr_opt_out(", 1)[1].split(
        "@router.post(\"/usuarios/{user_id}/reenviar-convite\")",
        1,
    )[0]

    activity_log = handler.split("log = ActivityLog(", 1)[1].split("db.add(log)", 1)[0]
    assert "target_phone" not in activity_log
    assert 'action="PRIVACY_REQUEST"' in activity_log
    assert '"manual_review_required": True' in handler
    assert '"automated_scope"' in handler


@pytest.mark.parametrize("anonimizar", [True, False])
def test_privacy_request_only_updates_linked_customer_commands(anonimizar):
    from app.database import SessionLocal, tenant_session_scope
    from app.models import Comanda, Restaurante, Usuario
    from app.routes.auth import gdpr_opt_out
    from app.services.clientes import cadastrar_ou_atualizar_cliente

    tenant_id = 97510 + int(anonimizar)
    other_id = tenant_id + 10
    with SessionLocal() as db:
        for rid in (tenant_id, other_id):
            db.add(Restaurante(id=rid, nome=f"Teste {rid}"))
            db.flush()
            staff_id = f"staff-{rid}"
            db.add(Usuario(id=staff_id, restaurante_id=rid, nome="Operador"))
            db.flush()
            for idx, phone in enumerate(["85900000001", "85900000002", None]):
                customer = cadastrar_ou_atualizar_cliente(
                    db, restaurante_id=rid, telefone=phone, nome="Pessoa Teste",
                ) if phone else None
                db.add(Comanda(
                    id=f"comanda-{rid}-{idx}", restaurante_id=rid, garcom_id=staff_id,
                    numero_pedido=idx + 1, identificador="Pessoa Teste",
                    cliente_id=customer.id if customer else None,
                ))
        db.commit()
        with tenant_session_scope(db, tenant_id):
            gdpr_opt_out(GdprOptOutRequest(
                telefone="+55 85 90000-0001", nome="Pessoa Teste", anonimizar=anonimizar,
            ), db=db, current_user=db.get(Usuario, f"staff-{tenant_id}"))
        for rid in (tenant_id, other_id):
            for idx in range(3):
                row = db.get(Comanda, f"comanda-{rid}-{idx}")
                expected = "Cliente Anonimizado (LGPD)" if (rid, idx) == (tenant_id, 0) else "Pessoa Teste"
                assert row.identificador == expected
