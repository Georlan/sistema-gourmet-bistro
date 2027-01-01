"""Internal activation port. No route, external message or emission is configured.

The in-app acknowledgement must be invoked from an authenticated tenant admin
UI. Tests use synthetic users only. Acknowledgement records an explicit read,
not delivery inferred from an open app or an arbitrary notice reference.
"""
import datetime as dt
import json
from hashlib import sha256

from ..database import SessionLocal
from ..models import Restaurante, Usuario, SuperAdminAuditLog
from ..saas_billing_models import (SaaSSubscription,SaaSCycleRealignment,
    SaaSCycleRealignmentNotice,SaaSCycleRealignmentActivation)
from .saas_cycle_realign import CycleRealignmentConflict,FORTALEZA
from .saas_cycle_realign_persistence import _compute,_utc


def _digest(value):
    return sha256(json.dumps(value,sort_keys=True,separators=(",",":")).encode()).hexdigest()


def _approval(db,rid,aid):
    a=db.query(SaaSCycleRealignment).filter_by(restaurante_id=rid,id=aid).one_or_none()
    if not a or a.status!="approved_pending_integration":
        raise CycleRealignmentConflict("Aprovação não encontrada para este restaurante.")
    return a


def _revalidate(db,rid,a,now,lock):
    p=a.plan
    due=dt.datetime.fromisoformat(p["first_due"])
    original_notice=dt.datetime.fromisoformat(p["notice_at"]) if p.get("notice_at") else None
    check=_compute(db,rid,a.historical_invoice_id,due,original_notice,p.get("notice_reference"),now,lock=lock)
    if check["revision"]!=a.revision:
        raise CycleRealignmentConflict("Aprovação desatualizada; não aplique.")
    return due


def _notice(a):
    p=a.plan
    due=dt.datetime.fromisoformat(p["first_due"]).astimezone(FORTALEZA)
    return (f"Correção do calendário da mensalidade. O pagamento anterior permanece registrado. "
        f"O próximo vencimento é {due:%d/%m/%Y}, competência {p['first_competence']}, "
        f"valor R$ {p['amount'].replace('.',',')}. Você terá cinco dias após a confirmação "
        "deste aviso, sem cobrança automática. A carência dos próximos ciclos permanece cinco dias.")


def preview_notice(restaurant_id,approval_id,*,now=None):
    now=now or dt.datetime.now(dt.timezone.utc)
    with SessionLocal(restaurante_id=restaurant_id) as db:
        a=_approval(db,restaurant_id,approval_id)
        _revalidate(db,restaurant_id,a,now,False)
        message=_notice(a)
        return {"approval_id":a.id,"message":message,
                "revision":_digest([a.revision,message]),"sent":False}


def acknowledge_notice(restaurant_id,approval_id,*,user_id,revision,confirm_seen,now=None):
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    if confirm_seen is not True:
        raise CycleRealignmentConflict("Confirme a leitura do aviso.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        a=_approval(db,restaurant_id,approval_id)
        _revalidate(db,restaurant_id,a,now,True)
        actor=db.query(Usuario).filter_by(restaurante_id=restaurant_id,id=user_id,cargo="admin",status="ativo").one_or_none()
        if not actor:
            raise CycleRealignmentConflict("Aviso disponível ao administrador autenticado.")
        message=_notice(a)
        if revision!=_digest([a.revision,message]):
            raise CycleRealignmentConflict("Aviso alterado; confirme novamente.")
        existing=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=restaurant_id,approval_id=a.id).one_or_none()
        if existing:
            return {"id":existing.id,"seen_at":_utc(existing.seen_at).isoformat()}
        notice=SaaSCycleRealignmentNotice(restaurante_id=restaurant_id,approval_id=a.id,
            revision=revision,message=message,acknowledged_by=actor.id,seen_at=now)
        db.add(notice);db.flush()
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=actor.id,
            action="SAAS_CYCLE_REALIGNMENT_NOTICE_ACK",reason="Confirmação explícita da leitura do aviso no aplicativo",
            before_data=None,after_data={"notice_id":notice.id,"approval_id":a.id,"revision":revision,"seen_at":now.isoformat()}))
        result={"id":notice.id,"seen_at":now.isoformat()}
        db.commit()
        return result


def _activation_plan(db,rid,a,now,lock):
    due=_revalidate(db,rid,a,now,lock)
    notice=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=rid,approval_id=a.id).one_or_none()
    if not notice or notice.revision!=_digest([a.revision,_notice(a)]):
        raise CycleRealignmentConflict("Confirmação de leitura do aviso ainda não registrada.")
    seen=_utc(notice.seen_at)
    if seen<due or seen>now:
        raise CycleRealignmentConflict("Horário de confirmação do aviso inválido.")
    deadline=max(due+dt.timedelta(days=5),seen+dt.timedelta(days=5))
    if now>=deadline:
        raise CycleRealignmentConflict("Carência de transição expirada antes da ativação.")
    plan={"approval_id":a.id,"approval_revision":a.revision,"notice_id":notice.id,
          "notice_at":seen.isoformat(),"first_due":due.isoformat(),"grace_deadline":deadline.isoformat(),
          "first_competence":a.plan["first_competence"],"amount":a.plan["amount"]}
    plan["revision"]=_digest(plan)
    return plan


def preview_activation(restaurant_id,approval_id,*,now=None):
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    with SessionLocal(restaurante_id=restaurant_id) as db:
        return _activation_plan(db,restaurant_id,_approval(db,restaurant_id,approval_id),now,False)


def activate_realignment(restaurant_id,approval_id,*,revision,confirm_explicit,actor,reason,now=None):
    """Commit activation record + subscription + audit; no invoice or provider call."""
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    if confirm_explicit is not True or not actor or len(actor)>255 or len(str(reason or "").strip())<5:
        raise CycleRealignmentConflict("Confirmação de ativação e motivo são obrigatórios.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        # Serialize before checking existing activation or current state.
        db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().one_or_none()
        a=_approval(db,restaurant_id,approval_id)
        prior=db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=restaurant_id).one_or_none()
        if prior:
            raise CycleRealignmentConflict("Ativação já registrada; não reaplique.")
        plan=_activation_plan(db,restaurant_id,a,now,True)
        if plan["revision"]!=revision:
            raise CycleRealignmentConflict("Prévia de ativação alterada; confirme novamente.")
        sub=db.query(SaaSSubscription).filter_by(restaurante_id=restaurant_id).with_for_update().one()
        first=dt.datetime.fromisoformat(plan["first_due"]);deadline=dt.datetime.fromisoformat(plan["grace_deadline"])
        db.add(SaaSCycleRealignmentActivation(restaurante_id=restaurant_id,approval_id=a.id,
            effective_due_at=first,notice_at=dt.datetime.fromisoformat(plan["notice_at"]),
            notice_reference=plan["notice_id"],transition_grace_until=deadline,activated_at=now,activated_by=actor))
        sub.current_period_end=first
        sub.next_emission_at=first
        sub.grace_until=deadline
        sub.status="past_due"
        # grace_days is intentionally not changed; subsequent payment clears
        # grace_until and the standard five-day rule resumes.
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=actor,
            action="SAAS_CYCLE_REALIGNMENT_ACTIVATED",reason=str(reason).strip(),
            before_data={"coverage_end":a.plan["historical_end"]},after_data={**plan,"emission_released":False}))
        db.commit()
        return {**plan,"applied":True,"emission_released":False}


def _release_plan(db,rid,now):
    from ..models import DirectPixFeeInvoice
    from .saas_cycle_competence import active_cycle_mapping, subscription_competence
    mapping=active_cycle_mapping(db,rid)
    sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one_or_none()
    if (not mapping or not sub or sub.status!="past_due" or _utc(sub.current_period_end)!=mapping["first_due"]
            or now>=mapping["transition_grace_until"] or sub.grace_days!=5
            or _utc(sub.grace_until)!=mapping["transition_grace_until"]):
        raise CycleRealignmentConflict("Ativação atual não admite liberação.")
    period=subscription_competence(db,rid,mapping["first_due"])
    if db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid,period=period).first():
        raise CycleRealignmentConflict("Competência já contém fatura; revise antes de liberar.")
    a=db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=rid).one()
    p={"approval_id":a.approval_id,"first_due":mapping["first_due"].isoformat(),
       "competence":period,"amount":mapping["plan"]["amount"],"notice_id":a.notice_reference,
       "grace_deadline":mapping["transition_grace_until"].isoformat(),
       "subscription_updated_at":_utc(sub.updated_at).isoformat()}
    p["revision"]=_digest(p)
    return p


def preview_release(restaurant_id,*,now=None):
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    with SessionLocal(restaurante_id=restaurant_id) as db:
        return _release_plan(db,restaurant_id,now)


def release_manual_emission(restaurant_id,*,revision,confirm_explicit,actor,reason,now=None):
    from decimal import Decimal
    from ..saas_billing_models import SaaSCycleRealignmentRelease
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    if confirm_explicit is not True or not actor or len(actor)>255 or len(str(reason or "").strip())<5:
        raise CycleRealignmentConflict("Confirmação de emissão e motivo são obrigatórios.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().one_or_none()
        db.query(SaaSSubscription).filter_by(restaurante_id=restaurant_id).with_for_update().one_or_none()
        existing=db.query(SaaSCycleRealignmentRelease).filter_by(restaurante_id=restaurant_id).one_or_none()
        if existing:
            if existing.revision!=revision:
                raise CycleRealignmentConflict("Já existe liberação; não reaplique.")
            return {"released":True,"manual_only":True,"competence":existing.competence}
        plan=_release_plan(db,restaurant_id,now)
        if plan["revision"]!=revision:
            raise CycleRealignmentConflict("Prévia de emissão alterada.")
        db.add(SaaSCycleRealignmentRelease(restaurante_id=restaurant_id,approval_id=plan["approval_id"],
            due_at=dt.datetime.fromisoformat(plan["first_due"]),competence=plan["competence"],
            amount=Decimal(plan["amount"]),revision=revision,released_by=actor,
            reason=str(reason).strip(),released_at=now))
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=actor,
            action="SAAS_CYCLE_REALIGNMENT_RELEASED",reason=str(reason).strip(),
            before_data=None,after_data={**plan,"manual_only":True,"invoice_created":False}))
        db.commit()
        return {"released":True,"manual_only":True,"competence":plan["competence"]}
