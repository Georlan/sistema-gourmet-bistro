import os
import unittest
from unittest.mock import patch

from app import legal_config as legal


class BundleSelectionTest(unittest.TestCase):
    @patch.dict(os.environ, {
        "KOMA_LEGAL_PROVIDER_NAME": "Exemplo",
        "KOMA_LEGAL_PROVIDER_ADDRESS": "Endereço de teste",
        "KOMA_LEGAL_PROVIDER_TAX_ID": "52998224725",
        "KOMA_LEGAL_PROVIDER_PJ_ENABLED": "false",
    }, clear=True)
    def test_current_and_partial_release(self):
        self.assertEqual(legal.LEGAL_VERSION, "3.8")
        self.assertIsNone(legal.PJ_APPROVED_LEGAL_BUNDLE)
        snapshot = legal.get_legal_provider_identity().receipt_snapshot()
        self.assertEqual(snapshot["taxIdKind"], "cpf")
        for key in ("LEGAL_VERSION", "LEGAL_SOURCE_COMMIT", "LEGAL_SOURCE_BLOB_SHA"):
            with self.subTest(key=key), patch.object(legal, key, "unapproved"):
                with self.assertRaisesRegex(RuntimeError, "não aprovado"):
                    legal.get_legal_provider_identity()
        os.environ["KOMA_LEGAL_PROVIDER_PJ_ENABLED"] = "true"
        with self.assertRaisesRegex(RuntimeError, "vigente aprovado"):
            legal.get_legal_provider_identity()
        self.assertEqual(snapshot["identityVersion"], "pf-v1")
