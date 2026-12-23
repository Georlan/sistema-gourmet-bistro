import datetime as dt

import pytest

from app import legal_config


CPF = "529.982.247-25"
PJ_EFFECTIVE_AT = "2026-12-07T12:00:00-03:00"
_EFFECTIVE = dt.datetime.fromisoformat(PJ_EFFECTIVE_AT)


def _active_test_bundle(monkeypatch, **overrides):
    # Fixture de pacote aprovado: nenhuma aprovação é habilitada no código real.
    monkeypatch.setattr(
        legal_config,
        "PJ_APPROVED_LEGAL_BUNDLE",
        (
            legal_config.LEGAL_VERSION,
            legal_config.LEGAL_SOURCE_COMMIT,
            legal_config.LEGAL_SOURCE_BLOB_SHA,
        ),
    )
    for key, value in {
        "ENABLED": "true",
        "NAME": "Empresa Exemplo Ltda.",
        "TAX_ID": "12.ABC.345/01DE-35",
        "ADDRESS": "Endereço de teste, 10",
        "LOCATION": "Teste/CE",
        "TRADE_NAME": "Marca de teste",
        "IDENTITY_VERSION": "pj-v1",
        "EFFECTIVE_AT": PJ_EFFECTIVE_AT,
        **overrides,
    }.items():
        monkeypatch.setenv(f"KOMA_LEGAL_PROVIDER_PJ_{key}", value)


def test_pf_is_default_even_when_pj_details_are_staged(monkeypatch):
    monkeypatch.delenv("KOMA_LEGAL_PROVIDER_PJ_ENABLED", raising=False)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_NAME", "Pessoa Exemplo")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_TAX_ID", CPF)
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_ADDRESS", "Endereço de teste")
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_TAX_ID", "11222333000181")
    provider = legal_config.get_legal_provider_identity()
    assert provider.tax_id == "52998224725"
    assert provider.tax_id_kind == "cpf"
    assert provider.identity_version == "pf-v1"
    assert "effectiveAt" not in provider.receipt_snapshot()


def test_environment_toggle_cannot_activate_pj_with_current_pf_documents(monkeypatch):
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_ENABLED", "true")
    with pytest.raises(RuntimeError, match="pacote jurídico vigente aprovado"):
        legal_config.get_legal_provider_identity(at=_EFFECTIVE)


def test_pj_matches_exact_bundle_and_effective_time_and_freezes_identity(monkeypatch):
    _active_test_bundle(monkeypatch, REPRESENTATIVE_NAME="Pessoa Exemplo", REPRESENTATIVE_ROLE="Administradora")
    with pytest.raises(RuntimeError, match="não está vigente"):
        legal_config.get_legal_provider_identity(at=_EFFECTIVE - dt.timedelta(microseconds=1))
    provider = legal_config.get_legal_provider_identity(at=_EFFECTIVE)
    frozen = provider.receipt_snapshot()
    assert frozen == {
        "name": "Empresa Exemplo Ltda.",
        "taxId": "12ABC34501DE35",
        "taxIdKind": "cnpj",
        "address": "Endereço de teste, 10",
        "location": "Teste/CE",
        "tradeName": "Marca de teste",
        "identityVersion": "pj-v1",
        "representative": {"name": "Pessoa Exemplo", "role": "Administradora"},
        "effectiveAt": "2026-12-07T15:00:00+00:00",
    }
    monkeypatch.setenv("KOMA_LEGAL_PROVIDER_PJ_NAME", "Nome Posterior")
    assert provider.receipt_snapshot() == frozen
    monkeypatch.setattr(legal_config, "LEGAL_SOURCE_BLOB_SHA", "fingerprint-diferente")
    with pytest.raises(RuntimeError, match="pacote jurídico vigente aprovado"):
        legal_config.get_legal_provider_identity(at=_EFFECTIVE)


@pytest.mark.parametrize(
    ("overrides", "error"),
    [
        ({"TAX_ID": CPF}, "incompleta ou inválida"),
        ({"TAX_ID": "12ABC34501DE36"}, "incompleta ou inválida"),
        ({"IDENTITY_VERSION": "pf-v1"}, "incompleta ou inválida"),
        ({"REPRESENTATIVE_NAME": "Sem função"}, "incompleta ou inválida"),
        ({"EFFECTIVE_AT": "2026-12-07"}, "Vigência"),
        ({"EFFECTIVE_AT": "2026-12-07T12:00:00"}, "fuso horário"),
        ({"ENABLED": "false"}, "exige prestador PJ ativo"),
        ({"ENABLED": "não"}, "Ativação.*inválida"),
    ],
)
def test_pj_fails_closed_on_bad_or_incompatible_configuration(monkeypatch, overrides, error):
    _active_test_bundle(monkeypatch, **overrides)
    with pytest.raises(RuntimeError, match=error):
        legal_config.get_legal_provider_identity(at=_EFFECTIVE)
