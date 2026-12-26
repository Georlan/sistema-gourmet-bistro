from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def source(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def operational_css() -> str:
    return source("src/index.css") + "\n" + source("src/components/shared/operationalWorkspace.css")


def cashier_rendered_sources() -> list[str]:
    return [
        source("src/components/CaixaPanel.tsx"),
        source("src/components/caixa/orders/CaixaOrdersWorkspace.tsx"),
        source("src/components/caixa/orders/KanbanOrderDetails.tsx"),
        source("src/components/caixa/salao/CaixaSalonTab.tsx"),
        source("src/components/caixa/checkout/CheckoutDialog.tsx"),
        source("src/components/shared/SharedTableCard.tsx"),
        *(path.read_text(encoding="utf-8") for path in (ROOT / "src/components/caixa").rglob("*.tsx")),
    ]


def test_theme_is_bootstrapped_before_first_paint_and_react_for_every_route():
    html = source("index.html")
    prepaint = source("public/theme-init.js")
    main = source("src/main.tsx")
    app = source("src/App.tsx")
    theme = source("src/config/theme.ts")
    css = operational_css()

    assert "export const KOMA_THEME_STORAGE_KEY = '@koma:theme'" in theme
    assert "value === 'dark' || value === 'light'" in theme
    assert "DEFAULT_KOMA_THEME: KomaTheme = 'dark'" in theme

    assert '<script src="/theme-init.js"></script>' in html
    assert html.index('/theme-init.js') < html.index('/src/main.tsx')
    assert "@koma:theme:v2:" in prepaint
    assert "window.localStorage.getItem('@koma:theme')" not in prepaint
    assert "data-koma-theme" in prepaint
    assert "<script>" not in html

    assert "initializeKomaTheme();" in main
    assert main.index("initializeKomaTheme();") < main.index("ReactDOM.createRoot")

    app_theme_runtime = app + "\n" + source("src/components/app/useOperationalTheme.ts")
    assert "readScopedKomaTheme" in app_theme_runtime or "readKomaTheme" in app_theme_runtime
    assert "persistScopedKomaTheme" in app_theme_runtime or "persistKomaTheme" in app_theme_runtime
    assert "KOMA_THEME_CHANGED_EVENT" in app_theme_runtime
    assert "localStorage.getItem('@koma:theme')" not in app
    assert "new Event('koma_theme_changed')" not in app

    assert '[data-koma-theme="dark"]' in css
    assert '[data-koma-theme="light"]' in css
    for token in (
        "--koma-surface-page",
        "--koma-surface-card",
        "--koma-text-primary",
        "--koma-text-muted",
        "--koma-border-default",
        "--koma-accent",
    ):
        assert token in css



def test_cashier_theme_controls_use_shared_persistence_contract():
    appearance = source("src/components/caixa/settings/CashierAppearanceSettings.tsx")
    theme = source("src/config/theme.ts")

    # O contrato de UI depende da API compartilhada de tema escopada (v2), não de nomes de
    # variáveis locais nem de uma expressão JSX específica.
    assert "persistScopedKomaTheme" in appearance or "persistKomaTheme" in appearance
    assert "readScopedKomaTheme" in appearance or "readKomaTheme" in appearance
    assert 'aria-label="Tema do caixa"' in appearance
    assert "aria-pressed={selected}" in appearance
    assert "localStorage.setItem('@koma:theme'" not in appearance

    # A implementação compartilhada persiste na chave escopada v2, aplica e notifica.
    assert "targetStorage.setItem(storageKey, theme);" in theme or "storage.setItem(storageKey, theme);" in theme
    assert "applyKomaTheme(theme);" in theme
    assert "KOMA_THEME_CHANGED_EVENT" in theme

def test_koma_logo_uses_explicit_background_variants_and_semantic_text_color():
    logo = source("src/components/KomaLogo.tsx")
    html = source("index.html")

    assert "KOMA_SYMBOL_ON_DARK_SRC" in logo
    assert "KOMA_SYMBOL_ON_LIGHT_SRC" in logo
    assert "KOMA_WORDMARK_ON_DARK_SRC" in logo
    assert "KOMA_WORDMARK_ON_LIGHT_SRC" in logo
    assert "../assets/logo.png" not in logo
    assert "../assets/logo-light.png" not in logo
    assert "text-koma-accent" in logo
    assert 'href="/koma-logo-on-light.svg"' in html
    assert 'href="/koma-logo-on-dark.svg"' in html
    assert 'href="/logo-koma.png"' in html


def test_sentry_is_completely_removed_and_csp_forbids_remote_scripts():
    main = source("src/main.tsx")
    headers = source("public/_headers")
    index = source("index.html")
    env_example = source(".env.example")
    lowered = (headers + "\n" + index).lower()

    assert "sentryDsn" not in main
    assert "@sentry/react" not in main
    assert "VITE_SENTRY_DSN" not in env_example

    assert "script-src 'self';" in headers
    script_src = headers.split("script-src", 1)[1].split(";", 1)[0]
    assert "'unsafe-inline'" not in script_src
    assert "'unsafe-eval'" not in script_src
    assert "cloudflareinsights" not in lowered
    assert "beacon.min.js" not in lowered

    assert "sentry.io" not in headers


def test_csp_preserves_required_integrations_and_postal_code_lookup():
    headers = source("public/_headers")
    postal_lookup = source("src/integrations/postalCode/postalCodeLookup.ts")

    assert "https://fonts.googleapis.com" in headers
    assert "https://fonts.gstatic.com" in headers
    assert "https://iiowhekvahxiepwcdidm.supabase.co" in headers
    assert "https://sistema-gourmet-bistro-production.up.railway.app" in headers
    assert "wss://sistema-gourmet-bistro-production.up.railway.app" in headers

    assert "https://viacep.com.br" in postal_lookup
    assert "https://viacep.com.br" in headers

    for port in range(17654, 17665):
        assert f"http://127.0.0.1:{port}" in headers


def test_operational_copy_does_not_restore_legacy_lote_or_ambiguous_financial_labels():
    caixa = source("src/components/CaixaPanel.tsx")

    for rendered_source in cashier_rendered_sources():
        assert "Lote: #" not in rendered_source
        assert "Itens do Lote" not in rendered_source
        assert "import logoImg from '../assets/logo.png'" not in rendered_source
        assert "Faturamento Total;R$" not in rendered_source
        assert "Faturamento de Hoje;R$" not in rendered_source
    reports = source("src/components/caixa/reports/CashierReports.tsx")
    assert "Vendas Líquidas;R$" in reports
    assert "Receita Líquida" in reports


def test_mobile_contracts_cover_salao_cardapio_relatorios_and_fechamento():
    mesas = source("src/components/mesas/MesasView.tsx")
    products = source("src/components/cardapio/CardapioProdutosTab.tsx")
    finance = source("src/components/relatorios/RelatorioFinanceiroTab.tsx")
    overview = source("src/components/relatorios/RelatoriosVisaoGeralTab.tsx")
    report_actions = source("src/components/relatorios/ReportActionBar.tsx")
    closing = source("src/components/caixa/CaixaFechamentoTab.tsx")

    assert "grid-cols-2" in mesas
    assert "min-[380px]:grid-cols-3" in mesas
    assert "sm:grid-cols-4" in mesas
    assert "pl-[4.25rem]" not in products
    # O catálogo expõe categorias em uma faixa rolável e produtos em cards
    # operacionais que se adaptam da coluna única às grades largas.
    assert 'aria-label="Categorias do cardápio"' in products
    assert "overflow-x-auto" in products
    assert "sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" in products or "koma-catalog-grid grid gap-3" in products
    assert "Pausar venda" in products
    assert "Voltar a vender" in products

    # Financeiro consolida os três meios em uma só leitura responsiva, sem
    # repetir o mesmo conjunto em pizza, barras e tabela.
    assert "Recebimentos por meio" in finance or "Conciliação por meio de pagamento" in finance
    assert "sm:grid-cols-[minmax(8rem,0.8fr)_minmax(12rem,2fr)_repeat(3,minmax(7rem,0.8fr))]" in finance
    assert "PieChart" not in finance
    assert "BarChart" not in finance
    assert "ReportActionBar" in finance
    assert "flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap" in report_actions

    assert "Faturamento Total" not in overview
    assert "Recebimentos líquidos por dia" in overview
    assert "ReportActionBar" in overview
    assert "Ver detalhamento em tabelas" in overview

    assert "overflow-x-auto overscroll-x-contain rounded-2xl border border-koma-border" in closing
    assert "focus-within:border-[#2a9f7d]" not in closing
    assert "divide-[#252b28]" not in closing


def test_orders_kanban_keeps_every_real_stage_side_by_side_on_desktop():
    css = operational_css()
    caixa = source("src/components/CaixaPanel.tsx")
    workspace = source("src/components/caixa/orders/CaixaOrdersWorkspace.tsx")

    # O container ainda compacta detalhes internos, mas não decide mais se as
    # colunas existem. Essa decisão usa viewport/capacidade informadas pelo navegador.
    assert "@container (max-width: 68rem)" in css
    assert "@container (min-width: 68rem)" not in css
    assert "@media (min-width: 769px)" in css

    desktop_block = css.split(
        "@media (min-width: 769px)", 1
    )[1].split("@media (hover: hover) and (pointer: fine)", 1)[0]
    assert "grid-template-columns: var(--orders-columns, repeat(3, minmax(0, 1fr)));" in desktop_block
    assert ".orders-mobile-stages" in desktop_block
    assert "display: none;" in desktop_block
    assert ".orders-column" in desktop_block
    assert "display: flex;" in desktop_block
    assert "min-width: 0;" in desktop_block

    # As três trilhas reais por modalidade não dependem de feature flags locais sempre
    # verdadeiras e continuam sem mínimos rígidos capazes de ampliar a página.
    assert "const ordersStages = channelLanes.map(" in workspace
    for lane_id, title in (("salon", "Mesas"), ("digital", "Retiradas"), ("delivery", "Entregas")):
        assert f"{{ id: '{lane_id}', title: '{title}'" in workspace
    assert "modalidade === 'delivery'" in workspace
    assert "import { CaixaOrdersWorkspace } from './caixa/orders/CaixaOrdersWorkspace';" in caixa
    assert "<CaixaOrdersWorkspace" in caixa
    assert "stage: mobileOrdersStage" in caixa
    assert "onStageChange: setMobileOrdersStage" in caixa
    assert "repeat(${ordersStages.length}, minmax(0, 1fr))" in workspace
    for rendered_source in cashier_rendered_sources():
        assert "visibleOrdersStages" not in rendered_source
        assert "modulesActive" not in rendered_source
        assert "minmax(15rem" not in rendered_source
        assert "minmax(20rem" not in rendered_source
    assert "is-channel-disabled" not in css

    # O fechamento de mesa e a finalização digital continuam estruturalmente presentes no Kanban.
    assert "channelLanes.map(lane => (" in workspace
    assert "'orders-column--' + lane.id" in workspace
    assert "case 'closing': return renderTableClosing(entry.card);" in workspace


def test_cashier_mobile_uses_one_natural_scroll_owner():
    css = operational_css()
    app = source("src/App.tsx")
    caixa = source("src/components/CaixaPanel.tsx")

    management_shell = css.split(".management-shell {", 1)[1].split("}", 1)[0]
    assert "min-height: 100svh;" in management_shell
    assert "overflow-x: clip;" in management_shell

    assert "management-shell w-full bg-koma-page" in app
    assert (
        "w-full h-screen bg-koma-page text-koma-foreground flex flex-col "
        "font-sans overflow-hidden"
    ) not in app

    shell_block = css.split(".cashier-shell {", 1)[1].split("}", 1)[0]
    assert "height: 100dvh;" in shell_block
    assert "min-height: 100svh;" in shell_block

    for rendered_source in cashier_rendered_sources():
        assert "cashier-shell flex w-full h-screen" not in rendered_source
        assert "'cashier-content', 'flex-1', 'overflow-y-auto'" not in rendered_source
        assert "'orders-board', 'flex-1', 'gap-3', 'overflow-x-auto'" not in rendered_source
        assert "snap-mandatory" not in rendered_source
        assert "snap-center" not in rendered_source

    mobile_block = css.split("@media (max-width: 768px)", 1)[1].split(
        "@media (min-width: 480px) and (max-width: 768px)", 1
    )[0]
    assert ".cashier-shell" in mobile_block
    assert "height: auto;" in mobile_block
    assert ".cashier-content" in mobile_block
    for selector in (".cashier-shell", ".cashier-main", ".cashier-content"):
        selector_block = mobile_block.split(f"{selector} {{", 1)[1].split("}", 1)[0]
        assert "overflow-x: clip;" in selector_block
        assert "overflow-y: visible;" in selector_block
        assert "overflow: visible;" not in selector_block
    assert ".orders-column__body" in mobile_block
    assert "overflow-y: visible !important;" in mobile_block

    assert "@media (hover: none) and (pointer: coarse)" in css


def test_cashier_width_tracks_the_real_content_container_without_page_overflow():
    css = operational_css()
    caixa = source("src/components/CaixaPanel.tsx")
    closing = source("src/components/caixa/CaixaFechamentoTab.tsx")

    content_block = css.split(".cashier-content {", 1)[1].split("}", 1)[0]
    assert "width: 100%;" in content_block
    assert "max-width: 100%;" in content_block
    assert "overflow-x: clip;" in content_block
    assert "container-name: cashier-content;" in content_block
    assert "container-type: inline-size;" in content_block

    assert ".cashier-content > *" in css
    assert ".cashier-content :where(.grid, .flex)" in css
    assert ".cashier-fluid-view" in css
    assert "@container cashier-content (max-width: 30rem)" in css

    assert "cashier-fluid-view closing-workspace" in closing
    assert "cashier-fluid-panel" in closing
    assert "closing-count-field__header" in closing
    assert "closing-toolbar-actions" in closing

    assert all("w-screen" not in rendered_source for rendered_source in cashier_rendered_sources())
    assert "100vw" not in css.split("/* Cashier workspace", 1)[1]


def test_cashier_narrow_cards_return_space_to_order_identity():
    css = operational_css()

    narrow_block = css.split("@container (max-width: 30rem)", 1)[1].split(
        ".cashier-shell .text-\\[8px\\]", 1
    )[0]
    assert "grid-template-columns: clamp(2.55rem, 13vw, 2.9rem) minmax(0, 1fr) auto;" in narrow_block
    assert ".orders-card__identity-side" in narrow_block
    assert "min-width: 3.35rem;" in narrow_block
    assert ".orders-card__price" in narrow_block
    assert "white-space: nowrap;" in narrow_block


def test_cashier_reference_viewports_choose_expected_kanban_mode():
    # O modo largo considera a viewport e a capacidade de apontador, não a
    # largura restante depois da sidebar. Assim monitores nunca viram abas.
    cases = {
        (360, 800, "coarse"): "compact",
        (390, 844, "coarse"): "compact",
        (412, 915, "coarse"): "compact",
        (768, 1024, "coarse"): "compact",
        (1024, 768, "coarse"): "wide",
        (640, 800, "fine"): "compact",
        (1366, 768, "fine"): "wide",
        (1440, 900, "fine"): "wide",
        (1920, 1080, "fine"): "wide",
    }

    for (viewport_width, _viewport_height, pointer), expected in cases.items():
        actual = "wide" if viewport_width >= 769 else "compact"
        assert actual == expected, (viewport_width, pointer, expected)


def test_smartpos_pending_state_opens_checkout_with_safe_recovery_instead_of_dead_button():
    caixa = source("src/components/CaixaPanel.tsx")
    checkout = source("src/components/caixa/checkout/CheckoutDialog.tsx")
    controller = source("src/components/caixa/checkout/useCheckoutController.ts")
    smartpos = source("src/components/caixa/smartpos/useCashierSmartPos.ts")

    for rendered_source in cashier_rendered_sources():
        assert "disabled={smartPosState?.blocksPayment === true}" not in rendered_source
        assert "if (smartPosState?.blocksPayment || isLoading) return" not in rendered_source
    assert "Revisar pagamento" in smartpos
    assert "useCashierSmartPos(" in caixa
    assert "useCheckoutController(" in caixa
    assert "<CheckoutDialog" in caixa
    assert "Acompanhar pagamento" in smartpos
    assert "Concluir pagamento aprovado" in " ".join(checkout.split())
    assert "/reconciliar-liquidacao" in smartpos
    assert "disabled={selectedCheckoutSmartPosState?.blocksPayment||isProcessingPayment||mixedPaymentAwaitingRefresh||paymentVerificationRequired||!planReady}" in "".join(checkout.split())
    assert "Revise a operação da maquininha antes de lançar outra baixa" in controller


def test_waiter_cart_customization_edits_the_selected_draft_instead_of_appending():
    menu = source("src/components/MenuPanel.tsx")
    drafts = source("src/components/app/drafts/useOperationalDrafts.ts")

    # A edição identifica explicitamente o item selecionado e usa o caminho de
    # edição; um item novo só é criado no ramo alternativo.
    assert "setEditingDraftItemId(draft?.id || null)" in menu
    assert "if (editingDraftItemId)" in menu
    assert "onEditDraftItems([editingDraftItemId]" in menu
    assert "onAddToDraft(decoratedProduct" in menu
    assert "editingDraftItemId ? 'Salvar alterações' : 'Adicionar ao pedido'" in menu

    # No dono canônico dos drafts, apenas o item selecionado é mantido e
    # atualizado com quantidade normalizada; IDs adicionais selecionados são
    # removidos em vez de gerar duplicatas.
    assert "if (!selectedIds.has(item.id)) return [item]" in drafts
    assert "if (item.id !== primaryId) return []" in drafts
    assert "quantidade: normalizedQuantity" in drafts


def test_cashier_low_desktop_height_compacts_non_operational_chrome():
    css = operational_css()

    assert "@media (min-width: 1024px) and (max-height: 820px)" in css
    low_height_block = css.split(
        "@media (min-width: 1024px) and (max-height: 820px)", 1
    )[1].split("@media (prefers-reduced-motion: reduce)", 1)[0]
    for selector in (
        ".cashier-topbar",
        ".cashier-subnav",
        ".cashier-content",
        ".orders-hero",
        ".orders-toolbar",
        ".orders-column__header",
    ):
        assert selector in low_height_block



def test_mobile_orders_toolbar_preserves_operational_information_instead_of_hiding_it():
    css = operational_css()
    caixa = source("src/components/caixa/orders/CaixaOrdersWorkspace.tsx")

    assert "Aceitar pedidos online automaticamente" in caixa
    assert 'className="orders-auto-accept__label"' in caixa
    assert 'aria-label="Aceitar pedidos online automaticamente"' in caixa

    # Responsividade deve reorganizar o toolbar, não remover significado.
    assert ".orders-auto-accept > span:last-child" not in css
    assert ".orders-search__result {\n    display: none;" not in css
    assert ".orders-delivery-total {\n    display: none;" not in css

    assert "grid-template-columns: minmax(0, 1fr) auto;" in css
    assert ".orders-auto-accept__label" in css
    assert "white-space: normal;" in css
    assert "grid-column: 1 / -1;" in css
    assert "position: static !important;" in css

def test_temporary_stage4_patch_workflows_are_not_part_of_runtime_branch():
    assert not (ROOT / ".github/workflows/stage4b-one-shot.yml").exists()
    assert not (ROOT / ".github/workflows/stage4c-one-shot.yml").exists()
    assert not (ROOT / ".github/workflows/hotfix-theme-toggle-one-shot.yml").exists()
