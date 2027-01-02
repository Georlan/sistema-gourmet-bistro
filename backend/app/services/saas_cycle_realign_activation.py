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
    SaaSCycleRealignmentNotice,SaaSCycleRealignmentActivation,SaaSCycleRealignmentPublication)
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
    end=dt.datetime.fromisoformat(p["historical_end"]).astimezone(FORTALEZA)
    paid=dt.datetime.fromisoformat(p["historical_paid_at"]).astimezone(FORTALEZA)
    amount=p["amount"].replace(".",",")
    previous=dt.datetime.fromisoformat(p["historical_commercial_due"]).astimezone(FORTALEZA)
    return (f"Correção do calendário da mensalidade: seu pagamento de R$ {amount} em {paid:%d/%m/%Y} "
        f"permanece reconhecido para a referência comercial de {previous:%m/%Y}, vencimento de {previous:%d/%m/%Y}, "
        "com comprovante original preservado. "
        f"A mensalidade de {due:%m/%Y}, vencida em {due:%d/%m/%Y}, corresponde ao novo ciclo até {end:%d/%m/%Y}, "
        f"no valor de R$ {amount}. Não haverá cobrança duplicada nem bloqueio antes de cinco dias "
        f"contados da exibição deste aviso. Nenhuma nova cobrança foi emitida por este aviso. "
        f"Os próximos ciclos seguem o dia {p['anchor_day']} e carência padrão de cinco dias.")


def preview_notice(restaurant_id,approval_id,*,now=None):
    now=now or dt.datetime.now(dt.timezone.utc)
    with SessionLocal(restaurante_id=restaurant_id) as db:
        a=_approval(db,restaurant_id,approval_id)
        _revalidate(db,restaurant_id,a,now,False)
        message=_notice(a)
        return {"approval_id":a.id,"message":message,
                "revision":_digest([a.revision,message]),"sent":False}


def acknowledge_notice(restaurant_id,approval_id,*,user_id,revision,confirm_seen,now=None,
                       publication_id=None,evidence_type="ack"):
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    if confirm_seen is not True or evidence_type not in {"ack","displayed"}:
        raise CycleRealignmentConflict("Confirme a apresentação do aviso.")
    if evidence_type=="displayed" and not publication_id:
        raise CycleRealignmentConflict("Apresentação exige publicação registrada.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().one_or_none()
        a=_approval(db,restaurant_id,approval_id)
        actor=db.query(Usuario).filter_by(restaurante_id=restaurant_id,id=user_id,cargo="admin",status="ativo").one_or_none()
        if not actor:
            raise CycleRealignmentConflict("Aviso disponível ao administrador autenticado.")
        message=_notice(a)
        if revision!=_digest([a.revision,message]):
            raise CycleRealignmentConflict("Aviso alterado; confirme novamente.")
        if publication_id:
            publication=db.query(SaaSCycleRealignmentPublication).filter_by(restaurante_id=restaurant_id,
                approval_id=a.id,id=publication_id,revision=revision).one_or_none()
            if not publication or publication.message!=message or _utc(publication.published_at)>now:
                raise CycleRealignmentConflict("Publicação não encontrada ou desatualizada.")
        existing=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=restaurant_id,approval_id=a.id).one_or_none()
        if existing:
            return {"id":existing.id,"seen_at":_utc(existing.seen_at).isoformat(),
                    "evidence_type":existing.evidence_type}
        _revalidate(db,restaurant_id,a,now,True)
        notice=SaaSCycleRealignmentNotice(restaurante_id=restaurant_id,approval_id=a.id,
            revision=revision,message=message,acknowledged_by=actor.id,evidence_type=evidence_type,seen_at=now)
        db.add(notice);db.flush()
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=actor.id,
            action=("SAAS_CYCLE_REALIGNMENT_NOTICE_ACK" if evidence_type=="ack" else "SAAS_CYCLE_REALIGNMENT_NOTICE_DISPLAYED"),
            reason=("Confirmação explícita da leitura do aviso no aplicativo" if evidence_type=="ack"
                    else "Interface autenticada registrou apresentação do aviso; leitura não inferida"),
            before_data=None,after_data={"notice_id":notice.id,"approval_id":a.id,"revision":revision,"seen_at":now.isoformat()}))
        result={"id":notice.id,"seen_at":now.isoformat(),"evidence_type":evidence_type}
        db.commit()
        return result


def _activation_plan(db,rid,a,now,lock):
    due=_revalidate(db,rid,a,now,lock)
    notice=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=rid,approval_id=a.id).one_or_none()
    if not notice or notice.revision!=_digest([a.revision,_notice(a)]) or notice.evidence_type not in {"ack","displayed"}:
        raise CycleRealignmentConflict("Apresentação auditável do aviso ainda não registrada.")
    seen=_utc(notice.seen_at)
    if seen<due or seen>now:
        raise CycleRealignmentConflict("Horário de confirmação do aviso inválido.")
    deadline=max(due+dt.timedelta(days=5),seen+dt.timedelta(days=5))
    if now>=deadline:
        raise CycleRealignmentConflict("Carência de transição expirada antes da ativação.")
    plan={"approval_id":a.id,"approval_revision":a.revision,"notice_id":notice.id,
          "notice_at":seen.isoformat(),"first_due":due.isoformat(),"grace_deadline":deadline.isoformat(),
          "first_competence":a.plan["first_competence"],"commercial_period":a.plan["first_commercial_period"],"amount":a.plan["amount"]}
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


def _release_plan(db,rid,now,*,automatic_allowed=False):
    from ..models import DirectPixFeeInvoice
    from .saas_cycle_competence import active_cycle_mapping, subscription_competence
    mapping=active_cycle_mapping(db,rid)
    sub=db.query(SaaSSubscription).filter_by(restaurante_id=rid).one_or_none()
    if (not mapping or not sub or sub.status!="past_due" or _utc(sub.current_period_end)!=mapping["first_due"]
            or now>=mapping["transition_grace_until"] or sub.grace_days!=5
            or _utc(sub.grace_until)!=mapping["transition_grace_until"]):
        raise CycleRealignmentConflict("Ativação atual não admite liberação.")
    if (sub.provider!="asaas" or sub.payment_method_type!="pix" or sub.billing_cycle not in {"monthly","mensal"}
            or sub.billing_due_day!=mapping["anchor_day"] or int(sub.payment_term_days or 0)!=0):
        raise CycleRealignmentConflict("Calendário/forma de pagamento alterados desde a aprovação.")
    from . import saas_cycle_realign_persistence as persistence
    try:
        terms=persistence.resolve_tenant_subscription_price(db,rid,subscription=sub)
        if (terms.billing_cycle!="monthly" or terms.contract_protocol!=mapping["plan"]["contract_protocol"]
                or str(terms.amount)!=mapping["plan"]["amount"] or terms.plan_code!=mapping["plan"]["plan_code"]
                or terms.source!=mapping["plan"]["price_source"] or terms.grant_id!=mapping["plan"]["grant_id"]):
            raise ValueError
    except (ValueError,RuntimeError,AttributeError,KeyError) as exc:
        raise CycleRealignmentConflict("Termos comerciais mudaram desde a aprovação.") from exc
    period=subscription_competence(db,rid,mapping["first_due"])
    if db.query(DirectPixFeeInvoice).filter_by(restaurante_id=rid,period=period).first():
        raise CycleRealignmentConflict("Competência já contém fatura; revise antes de liberar.")
    a=db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=rid).one()
    p={"approval_id":a.approval_id,"first_due":mapping["first_due"].isoformat(),
       "competence":period,"commercial_period":mapping["plan"]["first_commercial_period"],"amount":mapping["plan"]["amount"],"notice_id":a.notice_reference,
       "grace_deadline":mapping["transition_grace_until"].isoformat(),
       "subscription_updated_at":_utc(sub.updated_at).isoformat()}
    # Preserve legacy manual preview revisions; the new automatic authority
    # is explicitly included in its own digest and immutable receipt.
    if automatic_allowed:
        p["automatic_allowed"]=True
    p["revision"]=_digest(p)
    p["automatic_allowed"]=automatic_allowed
    return p


def preview_release(restaurant_id,*,now=None,automatic_allowed=False):
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    with SessionLocal(restaurante_id=restaurant_id) as db:
        return _release_plan(db,restaurant_id,now,automatic_allowed=automatic_allowed)


def release_manual_emission(restaurant_id,*,revision,confirm_explicit,actor,reason,now=None,automatic_allowed=False):
    from decimal import Decimal
    from ..saas_billing_models import SaaSCycleRealignmentRelease
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    if confirm_explicit is not True or type(automatic_allowed) is not bool or not actor or len(actor)>255 or len(str(reason or "").strip())<5:
        raise CycleRealignmentConflict("Confirmação de emissão, modalidade e motivo são obrigatórios.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().one_or_none()
        db.query(SaaSSubscription).filter_by(restaurante_id=restaurant_id).with_for_update().one_or_none()
        existing=db.query(SaaSCycleRealignmentRelease).filter_by(restaurante_id=restaurant_id).one_or_none()
        if existing:
            if existing.revision!=revision or bool(existing.automatic_allowed)!=automatic_allowed:
                raise CycleRealignmentConflict("Já existe liberação; não reaplique nem amplie sua autorização.")
            return {"released":True,"manual_only":not existing.automatic_allowed,"competence":existing.competence}
        plan=_release_plan(db,restaurant_id,now,automatic_allowed=automatic_allowed)
        if plan["revision"]!=revision:
            raise CycleRealignmentConflict("Prévia de emissão alterada.")
        db.add(SaaSCycleRealignmentRelease(restaurante_id=restaurant_id,approval_id=plan["approval_id"],
            due_at=dt.datetime.fromisoformat(plan["first_due"]),competence=plan["competence"],
            amount=Decimal(plan["amount"]),revision=revision,released_by=actor,
            reason=str(reason).strip(),released_at=now,automatic_allowed=automatic_allowed))
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=actor,
            action="SAAS_CYCLE_REALIGNMENT_RELEASED",reason=str(reason).strip(),
            before_data=None,after_data={**plan,"manual_only":not automatic_allowed,"invoice_created":False}))
        db.commit()
        return {"released":True,"manual_only":not automatic_allowed,"competence":plan["competence"]}


def publish_notice(restaurant_id,approval_id,*,revision,confirm_explicit,actor,reason,now=None):
    """Create an in-app publication, not evidence of delivery."""
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    if confirm_explicit is not True or not actor or len(actor)>255 or len(str(reason or "").strip())<5:
        raise CycleRealignmentConflict("Confirme publicação e motivo.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        a=_approval(db,restaurant_id,approval_id)
        _revalidate(db,restaurant_id,a,now,True)
        message=_notice(a)
        if revision!=_digest([a.revision,message]):
            raise CycleRealignmentConflict("Prévia do aviso alterada.")
        existing=db.query(SaaSCycleRealignmentPublication).filter_by(restaurante_id=restaurant_id,approval_id=a.id).one_or_none()
        if existing:
            return {"id":existing.id,"published_at":_utc(existing.published_at).isoformat(),"delivered":False}
        row=SaaSCycleRealignmentPublication(restaurante_id=restaurant_id,approval_id=a.id,
            revision=revision,message=message,published_at=now,published_by=actor)
        db.add(row);db.flush()
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=actor,
            action="SAAS_CYCLE_NOTICE_PUBLISHED",reason=str(reason).strip(),before_data=None,
            after_data={"publication_id":row.id,"approval_id":a.id,"revision":revision,"delivered":False}))
        result={"id":row.id,"published_at":now.isoformat(),"delivered":False}
        db.commit()
        return result


def pending_publication(restaurant_id, *, user_id=None):
    """Pure read; GET never counts as a display or starts grace."""
    with SessionLocal(restaurante_id=restaurant_id) as db:
        from .saas_cycle_grace_correction import publication_view
        corrected=publication_view(db,restaurant_id,user_id=user_id)
        if corrected:
            return corrected
        row=db.query(SaaSCycleRealignmentPublication).filter_by(restaurante_id=restaurant_id).order_by(
            SaaSCycleRealignmentPublication.published_at.desc()).first()
        if not row:
            return None
        displayed=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=restaurant_id,approval_id=row.approval_id).one_or_none()
        activation=db.query(SaaSCycleRealignmentActivation).filter_by(restaurante_id=restaurant_id,approval_id=row.approval_id).one_or_none()
        ack = None
        if user_id is not None:
            ack = db.query(SuperAdminAuditLog).filter(
                SuperAdminAuditLog.restaurante_id == restaurant_id,
                SuperAdminAuditLog.actor == str(user_id),
                SuperAdminAuditLog.action == "SAAS_CYCLE_NOTICE_ACK_OPTIONAL",
                SuperAdminAuditLog.after_data["publication_id"].as_string() == row.id,
            ).order_by(SuperAdminAuditLog.created_at.asc()).first()
        return {"publication_id":row.id,"approval_id":row.approval_id,"message":row.message,
                "acknowledged_at":_utc(ack.created_at).isoformat() if ack else None,
                "revision":row.revision,"published_at":_utc(row.published_at).isoformat(),
                "displayed_at":_utc(displayed.seen_at).isoformat() if displayed else None,
                "evidence_type":displayed.evidence_type if displayed else None,
                "activated_at":_utc(activation.activated_at).isoformat() if activation else None,
                "grace_until":_utc(activation.transition_grace_until).isoformat() if activation else None}


def read_notice_history(restaurant_id, *, user_id):
    """Publications explicitly read by this tenant administrator. No writes."""
    with SessionLocal(restaurante_id=restaurant_id) as db:
        rows = db.query(SaaSCycleRealignmentPublication, SuperAdminAuditLog.created_at).join(
            SuperAdminAuditLog,
            (SuperAdminAuditLog.restaurante_id == SaaSCycleRealignmentPublication.restaurante_id)
            & (SuperAdminAuditLog.after_data["publication_id"].as_string() == SaaSCycleRealignmentPublication.id),
        ).filter(
            SaaSCycleRealignmentPublication.restaurante_id == restaurant_id,
            SuperAdminAuditLog.restaurante_id == restaurant_id,
            SuperAdminAuditLog.actor == str(user_id),
            SuperAdminAuditLog.action == "SAAS_CYCLE_NOTICE_ACK_OPTIONAL",
        ).order_by(SaaSCycleRealignmentPublication.published_at.desc(),
                   SaaSCycleRealignmentPublication.id.desc(),
                   SuperAdminAuditLog.created_at.asc()).all()
        # Defensive deduplication if legacy audit data contains repeated reads.
        seen = set()
        result = []
        for row, acknowledged_at in rows:
            if row.id in seen:
                continue
            seen.add(row.id)
            result.append({"publication_id": row.id, "message": row.message,
                           "published_at": _utc(row.published_at).isoformat(),
                           "acknowledged_at": _utc(acknowledged_at).isoformat()})
        from .saas_cycle_grace_correction import publication_view
        corrected=publication_view(db,restaurant_id,user_id=user_id)
        if corrected and corrected["acknowledged_at"]:
            result.append({key:corrected[key] for key in ("publication_id","message","published_at","acknowledged_at")})
            result.sort(key=lambda item:item["published_at"],reverse=True)
        return result


def acknowledge_published_notice(restaurant_id,publication_id,*,user_id,revision,confirm_ack,now=None):
    """Optional explicit ACK; never resets the original presentation timestamp."""
    now=_utc(now or dt.datetime.now(dt.timezone.utc))
    if confirm_ack is not True:
        raise CycleRealignmentConflict("Confirme a ciência do aviso.")
    with SessionLocal(restaurante_id=restaurant_id) as db:
        db.query(Restaurante).filter_by(id=restaurant_id).with_for_update().one_or_none()
        from .saas_cycle_grace_correction import acknowledge
        corrected=acknowledge(db,restaurant_id,publication_id,user_id=user_id,revision=revision,now=now)
        if corrected:
            db.commit()
            return corrected
        row=db.query(SaaSCycleRealignmentPublication).filter_by(restaurante_id=restaurant_id,id=publication_id,
            revision=revision).one_or_none()
        user=db.query(Usuario).filter_by(restaurante_id=restaurant_id,id=user_id,cargo="admin",status="ativo").one_or_none()
        if not row or not user:
            raise CycleRealignmentConflict("Aviso ou administrador inválido.")
        display=db.query(SaaSCycleRealignmentNotice).filter_by(restaurante_id=restaurant_id,approval_id=row.approval_id).one_or_none()
        if not display:
            raise CycleRealignmentConflict("Registre primeiro a apresentação do aviso.")
        prior=db.query(SuperAdminAuditLog).filter(
            SuperAdminAuditLog.restaurante_id==restaurant_id,SuperAdminAuditLog.actor==user_id,
            SuperAdminAuditLog.action=="SAAS_CYCLE_NOTICE_ACK_OPTIONAL",
            SuperAdminAuditLog.after_data["publication_id"].as_string()==publication_id).first()
        if prior:
            return {"acknowledged":True,"acknowledged_at":_utc(prior.created_at).isoformat(),
                    "displayed_at":_utc(display.seen_at).isoformat()}
        db.add(SuperAdminAuditLog(restaurante_id=restaurant_id,actor=user_id,
            action="SAAS_CYCLE_NOTICE_ACK_OPTIONAL",reason="Ciência opcional confirmada pelo administrador",
            before_data=None,after_data={"publication_id":publication_id,"displayed_at":_utc(display.seen_at).isoformat()},
            created_at=now))
        result={"acknowledged":True,"acknowledged_at":now.isoformat(),
                "displayed_at":_utc(display.seen_at).isoformat()}
        db.commit()
        return result
