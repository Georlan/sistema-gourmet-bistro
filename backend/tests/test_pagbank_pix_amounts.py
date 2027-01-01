"""PagBank can report PAID even after a partial refund."""
from unittest import TestCase

from app.services.online_payments.pagbank.provider import PagBankError, PagBankProvider


def snapshot(status='PAID', value=1000, **fields):
    return {
        'id': 'ORDE_synthetic',
        'reference_id': 'synthetic-intent',
        'charges': [{
            'status': status,
            'reference_id': 'synthetic-intent',
            'payment_method': {'type': 'PIX'},
            'amount': {'value': value, 'currency': 'BRL', **fields},
        }],
    }


class PagBankPixAmountsTest(TestCase):
    def test_partial_refund_requires_reconciliation_review(self):
        for status in ('PAID', 'CANCELED'):
            with self.subTest(status=status), self.assertRaises(PagBankError) as error:
                PagBankProvider._map(snapshot(status, summary={'total': 1000, 'paid': 1000, 'refunded': 500}))
            self.assertEqual(error.exception.reason, 'paid_amount_mismatch')

    def test_invalid_amounts_never_approve_or_cancel(self):
        for value in (True, 0, -1, 1000.0, '1000'):
            with self.subTest(value=value), self.assertRaises(PagBankError):
                PagBankProvider._map(snapshot(value=value))
        for summary in (
            [], None, {'total': 999}, {'paid': 999}, {'paid': 1000.0},
            {'refunded': -1}, {'refunded': 1001}, {'refunded': False},
            {'refunded': '0'}, {'paid': 0, 'refunded': 1000},
        ):
            with self.subTest(summary=summary), self.assertRaises(PagBankError):
                PagBankProvider._map(snapshot(summary=summary))

    def test_malformed_amount_never_approves(self):
        data = snapshot()
        data['charges'][0]['amount'] = 'not-an-object'
        with self.assertRaises(PagBankError):
            PagBankProvider._map(data)

    def test_order_reference_remains_authoritative(self):
        data = snapshot()
        data['charges'][0]['reference_id'] = 'charge-reference'
        self.assertEqual(PagBankProvider._map(data).external_reference, 'synthetic-intent')

    def test_valid_snapshots_preserve_existing_states(self):
        self.assertEqual(PagBankProvider._map(snapshot()).status, 'approved')
        self.assertEqual(PagBankProvider._map(snapshot('WAITING', summary={'paid': 0})).status, 'pending')
        summary = {'total': 1000, 'paid': 1000, 'refunded': 0}
        self.assertEqual(PagBankProvider._map(snapshot(summary=summary)).status, 'approved')
        summary['refunded'] = 1000
        self.assertEqual(PagBankProvider._map(snapshot('CANCELED', summary=summary)).status, 'refunded')
