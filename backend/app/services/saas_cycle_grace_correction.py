"""Retificação excepcional da carência: trilha imutável, sem cobrar.

A publicação e sua exibição são provas distintas. O prazo original permanece
vigente até aplicação explícita, antes do prazo novo. Nunca edita a ativação,
a liberação de emissão ou as faturas.
"""
import datetime as dt
import uuid
from decimal import Decimal

from ..database import SessionLocal
from ..models import Restaurante, Usuario, SuperAdminAuditLog, DirectPixFeeInvoice
from ..saas_billing_models import SaaSSubscription
from .saas_cycle_realign import CycleRealignmentConflict, FORTALEZA
from .saas_cycle_realign_persistence import _utc

PUBLISHED = "SAAS_CYCLE_GRACE_CORRECTION_PUBLISHED"
DISPLAYED = "SAAS_CYCLE_GRACE_CORRECTION_DISPLAYED"
APPLIED = "SAAS_CYCLE_GRACE_CORRECTION_APPLIED"
ACK = "SAAS_CYCLE_NOTICE_ACK_OPTIONAL"


def _now(now):
    return _utc(now or dt.datetime.now(dt.timezone.utc))


def _rows(db,rid,action):
    return db.query(SuperAdminAuditLog).filter_by(restaurante_id=rid, action=action)


def _one(db,rid,action,publication_id=None):
    query=_rows(db,rid,action)
    if publication_id:
        query=query.filter(SuperAdminAuditLog.after_data["publication_id"].as_string()==publication_id)
    rows=query.all()
    if len(rows)>1:
        raise CycleRealignmentConflict("Retificação duplicada; revise a trilha de auditoria.")
    return rows[0] if rows else None


def _base(mapping):
    original=mapping.get("original_transition_grace_until",mapping["transition_grace_until"])
    corrected=mapping["first_due"]+dt.timedelta(days=5)
    return {"approval_id":mapping["approval_id"], "first_due":mapping["first_due"].isoformat(),
            "original_grace_until":original.isoformat(), "corrected_grace_until":corrected.isoformat()}


def _message(plan):
    old=dt.datetime.fromisoformat(plan["original_grace_until"]).astimezone(FORTALEZA)
    new=dt.datetime.fromisoformat(plan["corrected_grace_until"]).astimezone(FORTALEZA)
    due=dt.datetime.fromisoformat(plan["first_due"]).astimezone(FORTALEZA)
    return (f"Retificação do aviso anterior: a mensalidade venceu em {due:%d/%m/%Y}. "
            f"A tolerância excepcional informada até {old:%d/%m/%Y às %H:%M} "
            f"será corrigida para {new:%d/%m/%Y às %H:%M} (cinco dias após o vencimento), "
            "somente depois de registrada a exibição deste aviso e aplicada a correção antes desse prazo. "
            "Até lá, permanece o prazo anterior. Pagamentos, valor e vencimento não mudam. "
            "Este aviso não emite cobrança.")


def _revision(plan):
    from .saas_cycle_realign_activation import _digest
    return _digest([plan,_message(plan)])


def _load_state(db,rid,mapping):
    plan=_base(mapping)
    pub=_one(db,rid,PUBLISHED)
    display=applied=None
    if pub:
        data=pub.after_data
        if (not isinstance(data,dict) or not data.get("publication_id")
                or data.get("plan")!=plan or data.get("revision")!=_revision(plan)
                or data.get("message")!=_message(plan)
                or _utc(pub.created_at)<mapping["activated_at"]):
            raise CycleRealignmentConflict("Publicação corretiva incompatível com o calendário.")
        pid=data["publication_id"]
        display=_one(db,rid,DISPLAYED,pid)
        applied=_one(db,rid,APPLIED,pid)
        deadline=dt.datetime.fromisoformat(plan["corrected_grace_until"])
        if display and (display.after_data.get("revision")!=data["revision"]
                        or not _utc(pub.created_at)<=_utc(display.created_at)):
            raise CycleRealignmentConflict("Exibição corretiva inválida.")
        if applied and (not display or applied.after_data.get("revision")!=data["revision"]
                        or not _utc(display.created_at)<=_utc(applied.created_at)<deadline
                        or applied.after_data.get("plan")!=plan):
            raise CycleRealignmentConflict("Aplicação corretiva inválida.")
    return plan,pub,display,applied


def corrected_mapping(db,rid,mapping):
    """Read-only projection; original authorization window is immutable."""
    original=mapping["transition_grace_until"]
    mapping={**mapping,"original_transition_grace_until":original}
    plan,_,_,applied=_load_state(db,rid,mapping)
    if applied:
        mapping["transition_grace_until"]=dt.datetime.fromisoformat(plan["corrected_grace_until"])
    return mapping


def _lock(db,rid):
    db.query(Restaurante).filter_by(id=rid).with_for_update().one_or_none()
    return db.query(SaaSSubscription).filter_by(restaurante_id=rid).with_for_update().one_or_none()


def _current(db,rid,now,sub=None):
    from .saas_cycle_competence import active_cycle_mapping
    mapping=active_cycle_mapping(db,rid)
    if not mapping:
        raise CycleRealignmentConflict("Não há calendário realinhado para retificar.")
    sub=sub or db.query(SaaSSubscription).filter_by(restaurante_id=rid).one_or_none()
    plan,pub,display,applied=_load_state(db,rid,mapping)
    new=dt.datetime.fromisoformat(plan["corrected_grace_until"])
    old=dt.datetime.fromisoformat(plan["original_grace_until"])
    if (not sub or sub.status!="past_due" or sub.grace_days!=5 or
            _utc(sub.current_period_end)!=mapping["first_due"] or
            _utc(sub.grace_until)!=mapping["transition_grace_until"]
            or not new<old or now>=new or now<mapping["activated_at"]):
        raise CycleRealignmentConflict("Prazo não admite retificação: ciclo quitado/alterado ou prazo novo expirado.")
    invoice=db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid,period=mapping["plan"]["first_competence"]).one_or_none()
    if invoice and (invoice.status!="open" or invoice.provider!="asaas" or not invoice.subscription_due_at
                    or _utc(invoice.subscription_due_at)!=mapping["first_due"]
                    or Decimal(str(invoice.subscription_amount or 0))!=Decimal(mapping["plan"]["amount"])):
        raise CycleRealignmentConflict("Fatura divergente ou quitada; revise antes de retificar.")
    return plan,pub,display,applied


def _status(plan,pub,display,applied):
    return {**plan,"revision":_revision(plan),"message":_message(plan),
            "publication_id":pub.after_data["publication_id"] if pub else None,
            "published_at":_utc(pub.created_at).isoformat() if pub else None,
            "displayed_at":_utc(display.created_at).isoformat() if display else None,
            "applied_at":_utc(applied.created_at).isoformat() if applied else None}


def status(db,rid,mapping):
    return _status(*_load_state(db,rid,mapping)) if mapping and mapping["first_due"]+dt.timedelta(days=5)<mapping["original_transition_grace_until"] else None


def preview(rid,*,now=None):
    now=_now(now)
    with SessionLocal(restaurante_id=rid) as db:
        return _status(*_current(db,rid,now))


def _confirm(confirm,actor,reason):
    if confirm is not True or not actor or len(actor)>255 or not isinstance(reason,str) or not 5<=len(reason.strip())<=500:
        raise CycleRealignmentConflict("Confirmação e motivo auditável são obrigatórios.")


def _replay(db,rid,revision,action):
    """Return the receipt for the same request, even after deadline/payment."""
    from .saas_cycle_competence import active_cycle_mapping
    mapping=active_cycle_mapping(db,rid)
    if not mapping:
        return None
    plan,pub,display,applied=_load_state(db,rid,mapping)
    if (action==PUBLISHED and pub) or (action==APPLIED and applied):
        if revision!=_revision(plan):
            raise CycleRealignmentConflict("Prévia alterada; retificação já registrada.")
        return _status(plan,pub,display,applied)
    return None


def publish(rid,*,revision,confirm_explicit,actor,reason,now=None):
    _confirm(confirm_explicit,actor,reason)
    supplied_now=now
    with SessionLocal(restaurante_id=rid) as db:
        sub=_lock(db,rid)
        prior=_replay(db,rid,revision,PUBLISHED)
        if prior:
            return prior
        now=_now(supplied_now)
        plan,pub,display,applied=_current(db,rid,now,sub)
        if revision!=_revision(plan):
            raise CycleRealignmentConflict("Prévia alterada.")
        if not pub:
            pub=SuperAdminAuditLog(restaurante_id=rid,actor=actor,action=PUBLISHED,reason=reason.strip(),
                created_at=now,after_data={"publication_id":str(uuid.uuid4()),"plan":plan,
                "revision":revision,"message":_message(plan)})
            db.add(pub);db.flush()
            from .saas_asaas_billing import notify_saas_billing_realtime
            notify_saas_billing_realtime(rid,event_type="grace_correction_published",db=db)
        result=_status(plan,pub,display,applied)
        # The real clock is sampled after lock acquisition and immediately
        # before commit; a request delayed beyond the deadline cannot shorten it.
        if _now(supplied_now)>=dt.datetime.fromisoformat(plan["corrected_grace_until"]):
            raise CycleRealignmentConflict("Prazo novo expirado; a carência anterior permanece vigente.")
        db.commit()
        return result


def apply(rid,*,revision,confirm_explicit,actor,reason,now=None):
    _confirm(confirm_explicit,actor,reason)
    supplied_now=now
    with SessionLocal(restaurante_id=rid) as db:
        sub=_lock(db,rid)
        prior=_replay(db,rid,revision,APPLIED)
        if prior:
            return prior
        now=_now(supplied_now)
        plan,pub,display,applied=_current(db,rid,now,sub)
        if not pub or not display or revision!=_revision(plan) or now<_utc(display.created_at):
            raise CycleRealignmentConflict("Publicação corretiva e exibição auditada são obrigatórias.")
        if not applied:
            applied=SuperAdminAuditLog(restaurante_id=rid,actor=actor,action=APPLIED,reason=reason.strip(),
                created_at=now,before_data={"grace_until":plan["original_grace_until"]},
                after_data={"publication_id":pub.after_data["publication_id"],"plan":plan,"revision":revision})
            sub.grace_until=dt.datetime.fromisoformat(plan["corrected_grace_until"])
            db.add(applied);db.flush()
            from .saas_asaas_billing import notify_saas_billing_realtime
            notify_saas_billing_realtime(rid,event_type="grace_correction_applied",db=db)
        result=_status(plan,pub,display,applied)
        # The real clock is sampled after lock acquisition and immediately
        # before commit; a request delayed beyond the deadline cannot shorten it.
        if _now(supplied_now)>=dt.datetime.fromisoformat(plan["corrected_grace_until"]):
            raise CycleRealignmentConflict("Prazo novo expirado; a carência anterior permanece vigente.")
        db.commit()
        return result


def _user(db,rid,user_id):
    return db.query(Usuario).filter_by(restaurante_id=rid,id=user_id,cargo="admin",status="ativo").one_or_none()


def publication_view(db,rid,*,user_id=None):
    from .saas_cycle_competence import active_cycle_mapping
    if not _one(db,rid,PUBLISHED):
        return None
    mapping=active_cycle_mapping(db,rid)
    if not mapping:
        raise CycleRealignmentConflict("Retificação sem ativação válida.")
    plan,pub,display,applied=_load_state(db,rid,mapping)
    data=pub.after_data
    ack=_rows(db,rid,ACK).filter_by(actor=str(user_id)).filter(
        SuperAdminAuditLog.after_data["publication_id"].as_string()==data["publication_id"]).first() if user_id is not None else None
    return {"publication_id":data["publication_id"],"approval_id":plan["approval_id"],"message":data["message"],
            "revision":data["revision"],"published_at":_utc(pub.created_at).isoformat(),
            "displayed_at":_utc(display.created_at).isoformat() if display else None,
            "evidence_type":"displayed" if display else None,
            "acknowledged_at":_utc(ack.created_at).isoformat() if ack else None,
            "activated_at":_utc(applied.created_at).isoformat() if applied else None,
            "grace_until":mapping["transition_grace_until"].isoformat(),"correction":True,
            "correction_expired":not applied and _now(None)>=dt.datetime.fromisoformat(plan["corrected_grace_until"])}


def report_display(rid,publication_id,*,user_id,revision,confirm_seen,now=None):
    supplied_now=now
    if confirm_seen is not True:
        raise CycleRealignmentConflict("Confirme a apresentação.")
    with SessionLocal(restaurante_id=rid) as db:
        _lock(db,rid)
        now=_now(supplied_now)
        view=publication_view(db,rid)
        if not view or view["publication_id"]!=publication_id:
            return None
        if not _user(db,rid,user_id) or view["revision"]!=revision:
            raise CycleRealignmentConflict("Aviso ou administrador inválido.")
        if now<dt.datetime.fromisoformat(view["published_at"]):
            raise CycleRealignmentConflict("Exibição não pode anteceder a publicação.")
        if view["displayed_at"]:
            return {"id":publication_id,"seen_at":view["displayed_at"],"evidence_type":"displayed"}
        db.add(SuperAdminAuditLog(restaurante_id=rid,actor=user_id,action=DISPLAYED,reason="Interface registrou apresentação de retificação.",
            created_at=now,after_data={"publication_id":publication_id,"revision":revision}))
        db.commit()
        return {"id":publication_id,"seen_at":now.isoformat(),"evidence_type":"displayed"}


def acknowledge(db,rid,publication_id,*,user_id,revision,now):
    view=publication_view(db,rid,user_id=user_id)
    if not view or view["publication_id"]!=publication_id:
        return None
    if not _user(db,rid,user_id) or view["revision"]!=revision or not view["displayed_at"]:
        raise CycleRealignmentConflict("Aviso ou administrador inválido; exibição necessária.")
    if not view["acknowledged_at"]:
        db.add(SuperAdminAuditLog(restaurante_id=rid,actor=user_id,action=ACK,reason="Ciência opcional da retificação.",
            created_at=now,after_data={"publication_id":publication_id,"displayed_at":view["displayed_at"]}))
    return {"acknowledged":True,"acknowledged_at":view["acknowledged_at"] or now.isoformat(),"displayed_at":view["displayed_at"]}
