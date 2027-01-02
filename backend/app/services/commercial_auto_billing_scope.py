"""Commercial automation scope. No external calls, no implicit tenant conversion."""
from __future__ import annotations

import datetime as dt
import os

from sqlalchemy import select, text

from ..models import DirectPixFeeInvoice, Restaurante, SuperAdminAuditLog
from ..saas_billing_models import SaaSSubscription
from .billing_service import tenant_commercial_terms
from .universal_provisioning import restaurant_trials


def enabled() -> bool:
    # Separate rollout switch: do not widen an existing deployment by upgrading.
    return os.getenv("KOMA_SAAS_AUTO_BILLING_REAL_TENANTS_ENABLED", "false").strip().lower() == "true"


def _utc(value):
    if value is None:
        return None
    return value.replace(tzinfo=dt.timezone.utc) if value.tzinfo is None else value.astimezone(dt.timezone.utc)


def _cycle(value):
    return "annual" if str(value or "").lower() in ("annual", "anual") else "monthly"


def commercial_block_reason(db, restaurant, subscription, *, require_trial=True):
    """Require explicit real classification, authentic accepted terms and a real trial.

    Existing paid commercial cycles can retain a historical calendar that differs
    from the original trial ledger; do not rewrite that evidence.
    """
    if restaurant is None or restaurant.account_type != "real":
        return "non_real_tenant"
    if str(restaurant.billing_mode or "").lower() != "subscription":
        return "non_subscription_billing_mode"
    if str(restaurant.saas_status or "").lower() != "active":
        return "restaurant_not_active"
    if subscription is None:
        return "missing_subscription"
    from .restaurant_provisioning import clear_operational_qa_cache, is_superadmin_operational_qa_active
    clear_operational_qa_cache(db, int(restaurant.id))
    if is_superadmin_operational_qa_active(db, int(restaurant.id)):
        return "operational_qa_active"
    try:
        terms = tenant_commercial_terms(db, int(restaurant.id))
    except (ValueError, RuntimeError):
        return "invalid_accepted_contract"
    if not terms or not terms.protocol or not terms.receipt_accepted_at or not terms.legal_version:
        return "missing_accepted_contract"
    try:
        accepted = dt.datetime.fromisoformat(str(terms.receipt_accepted_at).replace("Z", "+00:00"))
        if accepted.tzinfo is None or accepted > dt.datetime.now(dt.timezone.utc):
            return "invalid_accepted_contract"
    except (ValueError, TypeError):
        return "invalid_accepted_contract"
    if _cycle(terms.billing_cycle) != _cycle(subscription.billing_cycle):
        return "commercial_cycle_conflict"
    if not require_trial:
        return None
    start, end = _utc(subscription.trial_started_at), _utc(subscription.trial_ends_at)
    if not start or not end or end < start + dt.timedelta(days=7):
        return "trial_evidence_incomplete"
    trial = db.execute(select(restaurant_trials).where(
        restaurant_trials.c.restaurante_id == restaurant.id)).mappings().one_or_none()
    from .acceptance_trial_policy import acceptance_anchored_calendar_started, uses_acceptance_trial_terms, first_contract_policy, has_acceptance_anchored_calendar
    if acceptance_anchored_calendar_started(db,subscription):
        # This prospective policy proves the contractual start independently
        # of setup completion, including a materialized already-ended trial.
        if (trial and _utc(trial["trial_started_at"])==start and _utc(trial["trial_ends_at"])==end
                and trial["trial_status"] in ("active","ended","converted")):
            return None
        return "trial_evidence_incomplete"
    if has_acceptance_anchored_calendar(db,subscription):
        return "trial_evidence_incomplete"
    if uses_acceptance_trial_terms(terms):
        first=first_contract_policy(db,restaurant.id)
        if not first or first["legal_version"] == "3.8.1":
            # A prospective first acceptance can never borrow evidence from
            # the old readiness-based trial or an unproven paid cycle.
            return "trial_evidence_incomplete"
    if (trial and _utc(trial["trial_started_at"]) == start and _utc(trial["trial_ends_at"]) == end
            and trial["trial_status"] in ("active","converted")):
        onboarding_at = _utc(subscription.onboarding_completed_at)
        reaccepted_prospective = uses_acceptance_trial_terms(terms) and accepted > start
        if not reaccepted_prospective and onboarding_at is not None and accepted <= onboarding_at <= start:
            return None
        # Can recognize older commercial trial starts where the audit contains
        # the exact start/end before the canonical onboarding field existed.
        audits = db.query(SuperAdminAuditLog).filter(
            SuperAdminAuditLog.restaurante_id == restaurant.id,
            SuperAdminAuditLog.action == "SAAS_TRIAL_START_AFTER_ONBOARDING",
        ).order_by(SuperAdminAuditLog.id.desc()).limit(10).all()
        for audit in audits:
            data = audit.after_data if isinstance(audit.after_data,dict) else {}
            try:
                audit_start = dt.datetime.fromisoformat(str(data.get("trial_started_at","")))
                audit_end = dt.datetime.fromisoformat(str(data.get("trial_ends_at","")))
            except ValueError:
                continue
            if audit_start.tzinfo is not None and audit_end.tzinfo is not None and audit_start == start and audit_end == end:
                if accepted <= start:
                    return None
                if reaccepted_prospective and data.get("calendar_policy") == "fixed_due_v1":
                    first=first_contract_policy(db,restaurant.id)
                    # Preserve earlier original acceptance, not a bare ledger.
                    if (first and first["legal_version"] != "3.8.1" and
                            onboarding_at is not None and _utc(first["accepted_at"]) <= onboarding_at <= start):
                        return None
    # Explicit prior provider settlement is historical proof that this is not a
    # legacy administrative/QA trial. Require actual accepted contract above.
    paid = db.query(DirectPixFeeInvoice.id).filter(
        DirectPixFeeInvoice.restaurante_id == restaurant.id,
        DirectPixFeeInvoice.status == "paid",
        DirectPixFeeInvoice.provider == "asaas",
        DirectPixFeeInvoice.provider_status.in_(["RECEIVED", "CONFIRMED"]),
        DirectPixFeeInvoice.provider_payment_id.isnot(None),
        DirectPixFeeInvoice.subscription_amount > 0,
        DirectPixFeeInvoice.paid_at.isnot(None),
        DirectPixFeeInvoice.subscription_due_at.isnot(None),
    ).first()
    return None if paid else "trial_evidence_incomplete"


def discover_ids(db, *, after_id=0, limit=50):
    """Reuse the existing constrained cross-tenant ID discovery, never payloads."""
    limit = max(1, min(100, int(limit)))
    if db.get_bind().dialect.name == "postgresql":
        query = text("SELECT id FROM koma_internal.list_public_restaurants() WHERE id > :after_id ORDER BY id LIMIT :limit")
        return [int(i) for i in db.execute(query, {"after_id": after_id, "limit": limit}).scalars().all()]
    return [int(x[0]) for x in db.query(Restaurante.id).filter(Restaurante.id > after_id)
            .order_by(Restaurante.id).limit(limit).all()]


def maybe_start_ready_trial(db, tenant_id, *, actor):
    """Recover an approved, configured Pix onboarding without requiring a visit.

    Only first-time Asaas Pix activation; never resume a legacy gateway mandate
    from a sweep, never rewrite a paid or historical trial.
    """
    from ..config import settings
    from ..routes.onboarding import _build_onboarding_status
    from .onboarding_trial import ensure_trial_started_after_onboarding

    if settings.KOMA_SAAS_MANUAL_RELEASE_REQUIRED:
        return "manual_release_required"
    restaurant = db.query(Restaurante).filter_by(id=tenant_id).with_for_update().one_or_none()
    sub = db.query(SaaSSubscription).filter_by(restaurante_id=tenant_id).with_for_update().one_or_none()
    reason = commercial_block_reason(db, restaurant, sub, require_trial=False)
    if reason:
        return reason
    if sub.status != "onboarding" or sub.trial_started_at is not None:
        from .acceptance_trial_policy import has_acceptance_anchored_calendar, has_acceptance_setup_completed, record_acceptance_setup_completed
        if has_acceptance_anchored_calendar(db,sub) and not has_acceptance_setup_completed(db,sub):
            snapshot=_build_onboarding_status(db)
            if record_acceptance_setup_completed(db,tenant_id,
                    configuration_complete=bool((snapshot.get("readiness") or {}).get("configurationComplete")),actor=actor):
                return "setup_completed"
        return "not_pending_trial"
    if sub.provider != "asaas" or sub.payment_method_type != "pix" or sub.provider_subscription_id:
        return "payment_method_not_automatic_trial"
    if db.execute(select(restaurant_trials.c.restaurante_id).where(
        restaurant_trials.c.restaurante_id == tenant_id)).first():
        return "historical_trial_requires_review"
    from .acceptance_trial_policy import acceptance_policy_applies
    terms=tenant_commercial_terms(db,tenant_id)
    prospective=acceptance_policy_applies(db,tenant_id,terms)
    snapshot = _build_onboarding_status(db)
    configuration_complete=bool((snapshot.get("readiness") or {}).get("configurationComplete"))
    if not prospective and not configuration_complete:
        return "configuration_incomplete"
    result = ensure_trial_started_after_onboarding(db, restaurante_id=tenant_id, actor=actor)
    if prospective and result and configuration_complete:
        from .acceptance_trial_policy import record_acceptance_setup_completed
        record_acceptance_setup_completed(db,tenant_id,configuration_complete=True,actor=actor)
    return "trial_started" if result and result.get("trial_started_at") else "trial_not_started"


def fixed_due_calendar_started(db, subscription) -> bool:
    """Recognize immutable policy provenance for newly started monthly trials."""
    from .acceptance_trial_policy import acceptance_anchored_calendar_started
    if acceptance_anchored_calendar_started(db,subscription):
        return True
    start = _utc(subscription.trial_started_at)
    if start is None:
        return False
    rows = db.query(SuperAdminAuditLog).filter(
        SuperAdminAuditLog.restaurante_id == subscription.restaurante_id,
        SuperAdminAuditLog.action == "SAAS_TRIAL_START_AFTER_ONBOARDING",
    ).order_by(SuperAdminAuditLog.id.desc()).limit(10).all()
    for row in rows:
        data = row.after_data if isinstance(row.after_data,dict) else {}
        if data.get("calendar_policy") != "fixed_due_v1":
            continue
        try:
            recorded = dt.datetime.fromisoformat(str(data.get("trial_started_at","")))
        except ValueError:
            continue
        if recorded.tzinfo is not None and recorded == start:
            return True
    return False
