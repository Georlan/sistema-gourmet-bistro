# FastAPI Routes Package

# Importar os módulos registra os modelos/listeners financeiros antes de
# qualquer rota de caixa processar pagamentos ou estornos.
from .. import financial_models as _financial_models  # noqa: F401
from .. import financial_refund_models as _financial_refund_models  # noqa: F401,E402
from .. import financial_cash_constraints as _financial_cash_constraints  # noqa: F401,E402
from .. import contract_models as _contract_models  # noqa: F401,E402
from .. import print_job_invariants as _print_job_invariants  # noqa: F401,E402

# O main já monta `super_admin.router` em /api. As centrais administrativas são
# compostas como sub-routers para manter os poderes em um único control plane
# sem duplicar o registro do prefixo /super-admin.
from . import super_admin as _super_admin  # noqa: E402,F401
from .multistore import admin_router as _multistore_admin_router
from .multistore import router as _multistore_router
from . import auth as _auth
_super_admin.router.include_router(_multistore_admin_router)
_auth.router.include_router(_multistore_router)
from .super_admin_access import router as _super_admin_access_router  # noqa: E402
from .super_admin_support import router as _super_admin_support_router  # noqa: E402
from .super_admin_incidents import router as _super_admin_incidents_router  # noqa: E402
from .super_admin_contracts import router as _super_admin_contracts_router  # noqa: E402
from .super_admin_profile_onboarding import router as _super_admin_profile_onboarding_router  # noqa: E402
from .super_admin_catalog_maintenance import router as _super_admin_catalog_maintenance_router  # noqa: E402
from .super_admin_homologation import router as _super_admin_homologation_router  # noqa: E402
from .super_admin_signup_recovery import router as _super_admin_signup_recovery_router  # noqa: E402
from .super_admin_catalog_assistance import router as _super_admin_catalog_assistance_router  # noqa: E402
from .super_admin_fiscal_compliance import router as _super_admin_fiscal_compliance_router  # noqa: E402
from .super_admin_integrations import router as _super_admin_integrations_router  # noqa: E402
from .super_admin_lgpd import router as _super_admin_lgpd_router  # noqa: E402

from .super_admin_capabilities import router as _super_admin_capabilities_router
from .super_admin_devices import router as _super_admin_devices_router  # noqa: E402
from .super_admin_founders import router as _super_admin_founders_router
from .super_admin_billing_v5 import router as _super_admin_billing_v5_router
from .super_admin_operators import router as _super_admin_operators_router  # noqa: E402
from .super_admin_reports import router as _super_admin_reports_router  # noqa: E402
from .super_admin_search import router as _super_admin_search_router  # noqa: E402

_super_admin.router.include_router(_super_admin_capabilities_router)
_super_admin.router.include_router(_super_admin_devices_router)
_super_admin.router.include_router(_super_admin_founders_router)
_super_admin.router.include_router(_super_admin_billing_v5_router)
_super_admin.router.include_router(_super_admin_operators_router)
_super_admin.router.include_router(_super_admin_reports_router)
_super_admin.router.include_router(_super_admin_search_router)
_super_admin.router.include_router(_super_admin_access_router)
_super_admin.router.include_router(_super_admin_support_router)
_super_admin.router.include_router(_super_admin_incidents_router)
_super_admin.router.include_router(_super_admin_contracts_router)
_super_admin.router.include_router(_super_admin_profile_onboarding_router)
_super_admin.router.include_router(_super_admin_catalog_maintenance_router)
_super_admin.router.include_router(_super_admin_homologation_router)
_super_admin.router.include_router(_super_admin_signup_recovery_router)
_super_admin.router.include_router(_super_admin_catalog_assistance_router)
_super_admin.router.include_router(_super_admin_fiscal_compliance_router)
_super_admin.router.include_router(_super_admin_integrations_router)
_super_admin.router.include_router(_super_admin_lgpd_router)

# `websocket.router` é um router raiz sem prefixo já incluído explicitamente pelo
# main. Usamos esse ponto de composição para registrar rotas auxiliares e lifespans
# sem alterar a ordem histórica dos routers do runtime.
from . import websocket as _root_router  # noqa: E402
from .contracts import router as _contracts_router  # noqa: E402
from .contract_readiness import router as _contract_readiness_router  # noqa: E402
from .onboarding import router as _onboarding_router  # noqa: E402
from .fiscal_onboarding import router as _fiscal_onboarding_router  # noqa: E402
from .fiscal_reference_runtime import router as _fiscal_reference_runtime_router  # noqa: E402
from .saas_billing import router as _saas_billing_router, webhook_router as _saas_webhook_router  # noqa: E402
from .saas_pix import (  # noqa: E402
    contract_router as _saas_pix_contract_router,
    subscription_router as _saas_pix_subscription_router,
    webhook_router as _saas_pix_webhook_router,
)
from .saas_asaas_webhook import (  # noqa: E402
    subscription_asaas_router as _saas_asaas_subscription_router,
    webhook_router as _saas_asaas_webhook_router,
)
from .order_tracking import router as _order_tracking_router  # noqa: E402
from .caixa_chat import router as _caixa_chat_router  # noqa: E402
from .online_order_control import router as _online_order_control_router  # noqa: E402

_root_router.router.include_router(_contracts_router)
_root_router.router.include_router(_contract_readiness_router)
_root_router.router.include_router(_onboarding_router)
_root_router.router.include_router(_fiscal_onboarding_router)
_root_router.router.include_router(_fiscal_reference_runtime_router)
_root_router.router.include_router(_saas_billing_router)
_root_router.router.include_router(_saas_webhook_router)
_root_router.router.include_router(_saas_pix_contract_router)
_root_router.router.include_router(_saas_pix_subscription_router)
_root_router.router.include_router(_saas_pix_webhook_router)
_root_router.router.include_router(_saas_asaas_subscription_router)
_root_router.router.include_router(_saas_asaas_webhook_router)
_root_router.router.include_router(_order_tracking_router)
_root_router.router.include_router(_caixa_chat_router)
_root_router.router.include_router(_online_order_control_router)

# O histórico autenticado e o reconhecimento comercial mínimo pertencem ao
# cardápio/clientes. O reconhecimento informa apenas se o telefone já possui
# ficha no tenant e não expõe perfil, saldo ou sessão do cliente.
from . import cardapio_clientes as _cardapio_clientes  # noqa: E402
from .cardapio_customer_orders import router as _cardapio_customer_orders_router  # noqa: E402
from .cardapio_customer_recognition import router as _cardapio_customer_recognition_router  # noqa: E402

_cardapio_clientes.router.include_router(_cardapio_customer_orders_router)
_cardapio_clientes.router.include_router(_cardapio_customer_recognition_router)

# O Print Agent continua com um único owner HTTP no main. O sub-router adiciona
# apenas o plano de transporte SSE; claim, fila e regras físicas permanecem no
# router canônico de print_agents e no Core Universal de Impressão.
from . import print_agents as _print_agents  # noqa: E402
from .print_agent_events import router as _print_agent_events_router  # noqa: E402

_print_agents.router.include_router(_print_agent_events_router)
from .signups import router as _signups_router, admin_router as _signup_admin_router
_root_router.router.include_router(_signups_router)
_super_admin.router.include_router(_signup_admin_router)

from .subscription_account import router as _subscription_account_router
from .. import crm_models as _crm_models  # noqa: F401,E402
from .customer_crm import router as _customer_crm_router  # noqa: E402

_root_router.router.include_router(_subscription_account_router)
_root_router.router.include_router(_customer_crm_router)

from .ifood_cancellation import router as _ifood_cancellation_router
_root_router.router.include_router(_ifood_cancellation_router)
from .ifood_channel_settings import router as _ifood_channel_settings_router
_root_router.router.include_router(_ifood_channel_settings_router)
from .ifood_insights import router as _ifood_insights_router
_root_router.router.include_router(_ifood_insights_router)
from .ifood_catalog_linking import router as _ifood_catalog_linking_router
_root_router.router.include_router(_ifood_catalog_linking_router)

from .ifood_onboarding import (
    admin_router as _ifood_onboarding_admin_router,
    public_router as _ifood_onboarding_public_router,
    tenant_router as _ifood_onboarding_tenant_router,
)
_root_router.router.include_router(_ifood_onboarding_public_router)
_root_router.router.include_router(_ifood_onboarding_tenant_router)
_super_admin.router.include_router(_ifood_onboarding_admin_router)
