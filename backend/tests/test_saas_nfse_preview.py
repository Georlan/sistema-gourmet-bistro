import unittest
from decimal import Decimal
from types import SimpleNamespace as Row

from app.services.saas_nfse_preview import previews


class PreviewTest(unittest.TestCase):
    def setUp(self):
        self.inv = Row(id="x", restaurante_id=42, provider="asaas",
                       external_reference="KOMA-SAAS-INV-42-x", period="2027-01",
                       provider_payment_id="pay", status="paid", provider_status="RECEIVED",
                       subscription_amount=Decimal("100"), net_amount=Decimal("97"),
                       fees=Decimal("25"), provider_fee_amount=Decimal("3"),
                       payment_payload={"asaas_paid_cycle": {
                           "start": "2027-01-01T01:00:00+00:00", "end": "2027-02-01T01:00:00+00:00"}})
        self.terms = Row(protocol="test", billing_cycle="monthly", billing_amount=Decimal("100"),
                         receipt_accepted_at="2026-12-05T12:00:00+00:00", receipt_effective_at=None,
                         receipt_provider_name="Exemplo", provider_tax_id="0" * 11,
                         receipt_customer_name="Loja sintética")

    def view(self):
        return previews([self.inv], self.terms, 42, None)["x"]

    def test_cycle_and_gross(self):
        self.assertEqual(self.view()["cycleMonth"], "2026-12")
        self.assertEqual(self.view()["gross"], "100.00")
        self.inv.payment_payload["asaas_paid_cycle"]["start"] = "2027-01-01T03:00:00+00:00"
        self.assertEqual(self.view()["cycleMonth"], "2027-01")

    def test_receipt_identity_and_history(self):
        self.assertEqual(self.view()["provider"], "Exemplo (PF)")
        self.terms.provider_tax_id = "0" * 14
        self.assertIsNone(self.view()["provider"])
        self.terms.receipt_effective_at = "2026-12-01T03:00:00+00:00"
        self.assertEqual(self.view()["provider"], "Exemplo (PJ)")
        self.terms.receipt_accepted_at = "2027-01-10T12:00:00+00:00"
        self.assertIsNone(self.view()["customer"])
        self.assertIsNone(self.view()["gross"])

    def test_exceptions(self):
        self.assertFalse(previews([self.inv], self.terms, 41, None))
        duplicate = previews([self.inv, self.inv], self.terms, 42, None)
        self.assertIn("Possível duplicidade", duplicate["x"]["issues"])
        self.inv.provider_status = "CHARGEBACK_REQUESTED"
        self.assertIn("Estorno ou contestação a conferir", self.view()["issues"])
        self.inv.provider_status = "RECEIVED"
        self.inv.payment_payload["asaas_settled_partial_refund_total"] = "3"
        self.inv.external_reference = None
        self.terms = None
        for marker in ("Estorno", "sem vínculo", "Sem contrato"):
            self.assertIn(marker, str(self.view()["issues"]))
        self.inv.payment_payload = None
        self.assertIsNone(self.view()["cycleMonth"])

    def test_admin_guard(self):
        from app.routes.super_admin_billing_v5 import super_admin_get_restaurant_subscription
        from fastapi import HTTPException

        guard = super_admin_get_restaurant_subscription.__defaults__[0].dependency
        reader = {"permissions": ["billing:read"]}
        self.assertEqual(guard(reader), reader)
        with self.assertRaises(HTTPException) as denied:
            guard({"permissions": []})
        self.assertEqual(denied.exception.status_code, 403)
