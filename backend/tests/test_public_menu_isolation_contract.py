from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def source(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_public_menu_does_not_inherit_operator_theme_prepaint_or_bootstrap():
    prepaint = source("public/theme-init.js")
    main = source("src/main.tsx")

    assert "isPublicMenuRoute" in prepaint
    assert "pathname.indexOf('/cardapio') === 0" in prepaint
    assert "params.get('view') === 'cardapio'" in prepaint
    public_branch = prepaint.index("if (isPublicMenuRoute")
    storage_read = prepaint.index("window.localStorage.getItem(")
    assert public_branch < storage_read
    assert "document.documentElement.setAttribute('data-koma-theme', 'dark')" in prepaint

    assert "function isPublicMenuRoute(): boolean" in main
    assert 'pathname.startsWith("/cardapio")' in main
    assert 'params.get("view") === "cardapio"' in main
    public_runtime_branch = main.index("if (isPublicMenuRoute()")
    operational_theme_init = main.index("initializeKomaTheme();")
    react_root = main.index("ReactDOM.createRoot")
    assert public_runtime_branch < operational_theme_init < react_root
    assert 'applyKomaTheme(DEFAULT_KOMA_THEME)' in main or 'document.documentElement.setAttribute("data-koma-theme", "dark")' in main


def test_public_menu_config_sync_is_tenant_scoped_and_refetches_source_of_truth():
    page = source("src/cardapio/CardapioPage.tsx")
    public_menu_client = source("src/cardapio/publicMenuClient.ts")
    settings_panel = source("src/components/cardapio/CardapioDigitalSettingsPanel.tsx")
    settings_client = source("src/components/caixa/online-menu/cardapioDigitalConfigClient.ts")
    settings_surface = settings_panel + "\n" + settings_client
    delivery_settings = source("src/components/caixa/online-menu/OnlineMenuDeliverySettings.tsx")
    route = source("backend/app/routes/cardapio_digital.py")
    caixa_route = source("backend/app/routes/caixa.py")
    manager = source("backend/app/websocket_manager.py")

    # The endpoint and no-store policy live in the shared tenant-scoped client.
    assert "const payload = await fetchPublicMenu({" in page
    assert "(background = false, force = background)" in page
    public_menu_call = page.split("const payload = await fetchPublicMenu({", 1)[1].split("});", 1)[0]
    assert "identifier," in public_menu_call
    assert "force," in public_menu_call
    assert "loadRestaurantData(true, ws?.readyState !== WebSocket.OPEN)" in page
    assert "/api/cardapio-digital/public?" in public_menu_client
    assert "cache: 'no-store'" in public_menu_client
    assert "isNumericIdentifier ? { restaurante_id: cleanIdentifier } : { slug: cleanIdentifier }" in public_menu_client
    assert "if (force || qaToken) {" in public_menu_client
    assert "recentResults.delete(key);" in public_menu_client
    assert '${WS_BASE_URL}/ws/cliente?restaurante_id=${activeBrand.id}' in page
    assert '["catalog_updated", "config_updated", "store_status_changed"]' in page
    assert "setTimeout(() => void loadRestaurantData(true), 100)" in page

    assert "`${apiBaseUrl}/api/cardapio-digital/config`" in settings_surface
    assert "headers: authHeaders" in settings_panel or "...authHeaders" in settings_panel
    assert (
        "method: 'PUT'" in settings_surface
        or "method: assetsChanged ? 'POST' : 'PUT'" in settings_panel
    )

    assert "${apiBaseUrl}/caixa/configuracoes" in delivery_settings
    assert "method: 'PUT'" in delivery_settings
    config_update_section = caixa_route[
        caixa_route.index('@router.put("/configuracoes", response_model=ConfiguracaoRestauranteResponse)'):
        caixa_route.index("# ----------------- CONFIGURAÇÕES WHITELABEL DO RESTAURANTE -----------------")
    ]
    assert '{"event": "config_updated"}' in config_update_section
    assert "rest_id = require_tenant_id()" in config_update_section

    assert "with tenant_session_scope(db, rest_id):" in route
    assert 'require_permission("configuracoes:administrar")' in route
    assert "notify_cardapio_config_update(background_tasks, rest_id)" in route
    assert '{"event": "config_updated"}' in route

    assert '"config_updated"' in manager
    assert '"catalog_updated"' in manager
    # Verify the public channel implementation, not a descriptive comment.
    assert 'self.active_connections[restaurante_id] = {"internal": [], "client": []}' in manager
    assert 'sockets_to_send = list(ctype_dict.get("client", []))' in manager
    assert "self.active_connections[restaurante_id]" in manager
