package br.com.koma.print.app

import android.app.Activity
import android.app.AlertDialog
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.util.Log
import android.view.View
import android.view.Gravity
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import br.com.koma.print.core.BluetoothPrinterDevice
import br.com.koma.print.core.PrintResumeContext
import br.com.koma.print.core.printResumeContext
import br.com.koma.print.core.EscPos58Renderer
import br.com.koma.print.core.JdkPrintAgentHttpTransport
import br.com.koma.print.core.KomaPrintAgentClient
import br.com.koma.print.core.OemCompatibilityPolicy
import br.com.koma.print.core.OperatorPrintAction
import br.com.koma.print.core.operatorPrintSetup
import java.io.Closeable
import br.com.koma.print.core.PairingRejectedException

/** Tela do operador, com três estados distintos e uma ação por vez. */
class MainActivity : Activity() {
    private lateinit var store: AgentPreferencesStore
    private lateinit var btAdapter: AndroidBluetoothSppAdapter
    private lateinit var connectionTitleView: TextView
    private lateinit var printerStatusView: TextView
    private lateinit var serviceStatusView: TextView
    private lateinit var nextActionButton: Button
    private lateinit var diagnosticsView: TextView
    private lateinit var disconnectButton: Button
    private lateinit var changePrinterButton: Button
    private lateinit var testPrintButton: Button
    private lateinit var stopServiceButton: Button
    private lateinit var batteryExemptionButton: Button

    private lateinit var advancedSection: LinearLayout
    private lateinit var toggleAdvancedButton: Button
    private lateinit var manualSetup: LinearLayout
    private lateinit var backendUrlInput: EditText
    private lateinit var restauranteIdInput: EditText
    private lateinit var restaurantNameInput: EditText
    private lateinit var agentIdInput: EditText
    private lateinit var usernameInput: EditText
    private lateinit var passwordInput: EditText

    private var temporaryPairingInProgress = false
    private var manualLoginInProgress = false
    private var startAfterSetup = false
    private var startRequested = false
    private var startRequestFailed = false
    private var selfTestInProgress = false
    private var bluetoothPermissionAsked = false
    private var nextAction = OperatorPrintAction.LINK_STORE
    private var pairedPrinters: List<BluetoothPrinterDevice> = emptyList()
    private var socketSubscription: Closeable? = null
    private val bluetoothEvents = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            // Broadcast only invalidates the snapshot; it never asserts a
            // bond or connection itself.
            refreshPairedPrinters()
            if (startAfterSetup) startAutomaticPrintingIfReady()
            refreshUiFromStore()
        }
    }
    private val preferencesChanged = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (store.isServiceStatusKey(key)) startRequested = false
        refreshUiFromStore()
    }

    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = AgentPreferencesStore(this)
        btAdapter = AndroidBluetoothSppAdapter(this)
        startAfterSetup = savedInstanceState?.getBoolean("startAfterSetup") ?: false
        bluetoothPermissionAsked = getPreferences(MODE_PRIVATE).getBoolean("bluetoothPermissionAsked", false)
        setContentView(buildContentView())
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            // PhoneWindow's controller can dereference a missing decor during
            // startup. Use the view controller only when it has been attached.
            val decor = window.decorView
            decor.post {
                if (decor.isAttachedToWindow) {
                    decor.windowInsetsController?.setSystemBarsAppearance(0,
                        WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                            WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
                }
            }
        }
        refreshPairedPrinters()
        refreshUiFromStore()
        handleIncomingIntent(intent)
    }

    @Suppress("DEPRECATION")
    override fun onStart() {
        super.onStart()
        store.observe(preferencesChanged)
        socketSubscription = btAdapter.observeSocketChanges {
            runOnUiThread { if (socketSubscription != null) refreshUiFromStore() }
        }
        val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED).apply {
            addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
        }
        if (Build.VERSION.SDK_INT >= 33) {
            // Bluetooth broadcasts may be sent by a privileged non-system UID.
            registerReceiver(bluetoothEvents, filter, Context.RECEIVER_EXPORTED)
        } else {
            registerReceiver(bluetoothEvents, filter)
        }
    }

    override fun onStop() {
        unregisterReceiver(bluetoothEvents)
        socketSubscription?.close()
        socketSubscription = null
        store.removeObserver(preferencesChanged)
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("startAfterSetup", startAfterSetup)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        startRequested = false
        refreshPairedPrinters()
        if (startAfterSetup) startAutomaticPrintingIfReady()
        refreshUiFromStore()
    }

    private fun handleIncomingIntent(intent: Intent?) {
        val data = intent?.data ?: return
        val scheme = data.scheme.orEmpty().lowercase()
        val host = data.host.orEmpty().lowercase()

        Log.i(TAG, "handleIncomingIntent: scheme=$scheme host=$host")

        if (scheme == BuildConfig.PRINT_DEEP_LINK_SCHEME && host == "pair") {
            intent.data = null
            val backend = data.getQueryParameter("backend").orEmpty().trimEnd('/')
            val tenant = data.getQueryParameter("tenant")?.toIntOrNull()
            val code = data.getQueryParameter("code").orEmpty()
            val backendAllowed = if (BuildConfig.KOMA_PRINT_QA) {
                printBackendAllowed(backend)
            } else {
                backend == STORE_BACKEND || BuildConfig.DEBUG && isSecureBackendUrl(backend)
            }
            if (tenant == null || tenant <= 0 || code.length !in 40..1500 || !backendAllowed) {
                toast("Vínculo inválido. Gere outro no Caixa KÔMA.")
                return
            }
            inspectTemporaryPairing(backend, tenant, code)
        } else if (scheme == BuildConfig.PRINT_DEEP_LINK_SCHEME && host == "connect" && !BuildConfig.KOMA_PRINT_QA) {
            // Preserve old links for installs that still need recovery, but
            // never let one overwrite a configured store.
            intent.data = null
            if (store.load().hasSavedBinding) {
                toast("Este celular já está vinculado. O vínculo atual foi mantido.")
                return
            }
            if (temporaryPairingInProgress || manualLoginInProgress) return
            val backendUrl = data.getQueryParameter("backend")
                ?.takeIf { it.isNotBlank() } ?: "https://sistema-gourmet-bistro-production.up.railway.app"
            val tenantId = data.getQueryParameter("tenant")?.toIntOrNull()
            val restaurantName = data.getQueryParameter("name")
                ?.takeIf { it.isNotBlank() } ?: "Restaurante KÔMA"
            val agentId = data.getQueryParameter("agent_id")
                ?.takeIf { it.isNotBlank() } ?: store.stableDeviceId()
            val token = data.getQueryParameter("token").orEmpty()

            if (tenantId == null || tenantId <= 0 || token.isBlank() ||
                !isSecureBackendUrl(backendUrl)
            ) {
                toast("Link inválido. Gere outro link nas configurações de impressão do KÔMA.")
                return
            }

            temporaryPairingInProgress = true
            AlertDialog.Builder(this)
                .setTitle("Vincular ao KÔMA")
                .setMessage("Confirme a loja: $restaurantName.")
                .setPositiveButton("Vincular este celular") { _, _ ->
                    temporaryPairingInProgress = false
                    confirmConnection(
                        backendUrl = backendUrl,
                        tenantId = tenantId,
                        restaurantName = restaurantName,
                        agentId = agentId,
                        token = token,
                    )
                }
                .setNegativeButton("Cancelar") { _, _ -> temporaryPairingInProgress = false }
                .setOnCancelListener { temporaryPairingInProgress = false }
                .show()
        } else if (scheme == BuildConfig.PRINT_DEEP_LINK_SCHEME && host == "start") {
            intent.data = null
            val cfg = store.load()
            val tenant = data.getQueryParameters("tenant")
            val context = if (tenant.size > 1) PrintResumeContext.INVALID_CONTEXT else
                printResumeContext(tenant.firstOrNull(), cfg.restauranteId.takeIf { cfg.isConfigured })
            when (context) {
                PrintResumeContext.RESUME_EXISTING -> Unit
                PrintResumeContext.NEEDS_BINDING -> {
                    toast("Para identificar a loja, volte à impressão do Caixa e toque em Conectar.")
                    return
                }
                PrintResumeContext.DIFFERENT_STORE -> {
                    toast("Este celular está vinculado a outra loja. O vínculo não foi alterado.")
                    return
                }
                PrintResumeContext.INVALID_CONTEXT -> {
                    toast("Não foi possível reconhecer a loja. Abra pelo Caixa KÔMA.")
                    return
                }
            }
            refreshPairedPrinters()
            startAutomaticPrintingIfReady()
            refreshUiFromStore()
        }
    }

    private fun pairingClient(backend: String) = KomaPrintAgentClient(
        transport = JdkPrintAgentHttpTransport(backend, readTimeoutMs = 12_000, followRedirects = false),
        agentTokenProvider = { "" },
    )

    private fun inspectTemporaryPairing(backend: String, tenant: Int, code: String) {
        if (temporaryPairingInProgress || manualLoginInProgress) return
        val currentBinding = store.load()
        if (currentBinding.hasSavedBinding) {
            toast(if (currentBinding.restauranteId == tenant)
                "Este celular já está vinculado a esta loja." else
                "Este celular está vinculado a outra loja. O vínculo não foi alterado.")
            return
        }
        temporaryPairingInProgress = true
        Thread {
            val lookup = runCatching { pairingClient(backend).inspectAndroidPairing(tenant, code) }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                lookup.onSuccess { name ->
                    AlertDialog.Builder(this)
                        .setTitle("Vincular ao KÔMA")
                        .setMessage("Confirme a loja: $name (#$tenant).")
                        .setPositiveButton("Vincular este celular") { _, _ -> redeemTemporaryPairing(backend, tenant, code) }
                        .setNegativeButton("Cancelar") { _, _ -> temporaryPairingInProgress = false }
                        .setOnCancelListener { temporaryPairingInProgress = false }
                        .show()
                }.onFailure {
                    temporaryPairingInProgress = false
                    toast("Não foi possível confirmar a loja. Volte ao Caixa e tente novamente.")
                }
            }
        }.start()
    }

    private fun redeemTemporaryPairing(backend: String, tenant: Int, code: String) {
        if (store.load().hasSavedBinding) {
            temporaryPairingInProgress = false
            toast("O vínculo atual foi mantido.")
            return
        }
        Thread {
            val result = runCatching { pairingClient(backend).redeemAndroidPairing(tenant, code, store.pairingProof()) }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                temporaryPairingInProgress = false
                result.onSuccess {
                    confirmConnection(backend, it.restauranteId, it.restaurantName, it.agentId, it.agentToken)
                }.onFailure { err ->
                    if (err is PairingRejectedException && err.statusCode in 400..499) {
                        toast("Vínculo expirado ou já utilizado. Volte ao Caixa.")
                    } else {
                        AlertDialog.Builder(this)
                            .setTitle("Vínculo não confirmado")
                            .setMessage("Confira a internet. Tentar novamente não cria outro agente.")
                            .setPositiveButton("Tentar novamente") { _, _ ->
                                if (!temporaryPairingInProgress) {
                                    temporaryPairingInProgress = true
                                    redeemTemporaryPairing(backend, tenant, code)
                                }
                            }
                            .setNegativeButton("Fechar", null)
                            .show()
                    }
                }
            }
        }.start()
    }

    private fun confirmConnection(
        backendUrl: String,
        tenantId: Int,
        restaurantName: String,
        agentId: String,
        token: String,
    ) {
        if (store.load().hasSavedBinding) return
        store.saveCredentials(
            backendUrl = backendUrl,
            agentId = agentId,
            agentToken = token,
            restauranteId = tenantId,
            restaurantName = restaurantName,
        )
        store.updateLastStatus("Loja vinculada.")
        startRequestFailed = false
        startAfterSetup = true
        refreshPairedPrinters()
        startAutomaticPrintingIfReady()
        refreshUiFromStore()
    }

    private fun buildContentView(): ScrollView {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0F172A"))
            clipToPadding = false
            if (Build.VERSION.SDK_INT >= 30) {
                setOnApplyWindowInsetsListener { view, insets ->
                    val safe = insets.getInsets(
                        WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime(),
                    )
                    view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                    insets
                }
            }
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(20)
            setPadding(pad, pad, pad, pad)
        }
        val title = TextView(this).apply {
            text = applicationInfo.loadLabel(packageManager)
            textSize = 24f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#F8FAFC"))
        }
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            val brandIcon = ImageView(this@MainActivity).apply {
                setImageResource(applicationInfo.icon)
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }
            addView(brandIcon, LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginEnd = dp(12) })
            addView(title, LinearLayout.LayoutParams(0, -2, 1f))
        }
        root.addView(titleRow)
        val statusCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(10), dp(16), dp(14))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                cornerRadius = dp(12).toFloat()
                setStroke(dp(1), Color.parseColor("#35475C"))
            }
            layoutParams = LinearLayout.LayoutParams(-1, -2).apply {
                topMargin = dp(14)
                bottomMargin = dp(14)
            }
        }
        root.addView(statusCard)
        fun statusRow(label: String): TextView {
            statusCard.addView(sectionHeader(label))
            return TextView(this).apply {
                textSize = 16f
                setTextColor(Color.parseColor("#F8FAFC"))
                statusCard.addView(this)
            }
        }
        connectionTitleView = statusRow("Loja")
        printerStatusView = statusRow("Impressora")
        serviceStatusView = statusRow("Impressão automática")
        nextActionButton = actionButton("", "#047857", ::runNextAction)
        root.addView(nextActionButton)

        toggleAdvancedButton = actionButton("Mais opções", "#1E293B") {
            val open = advancedSection.visibility != View.VISIBLE
            advancedSection.visibility = if (open) View.VISIBLE else View.GONE
            toggleAdvancedButton.text = if (open) "Menos opções" else "Mais opções"
        }
        root.addView(toggleAdvancedButton)
        advancedSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(0, dp(8), 0, dp(8))
        }
        root.addView(advancedSection)
        diagnosticsView = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.parseColor("#CBD5E1"))
        }
        advancedSection.addView(diagnosticsView)
        changePrinterButton = actionButton("Trocar impressora", "#334155", ::choosePrinter)
        advancedSection.addView(changePrinterButton)
        testPrintButton = actionButton("Imprimir uma via de teste", "#334155", ::runDirectSelfTestPrint)
        advancedSection.addView(testPrintButton)
        stopServiceButton = actionButton("Pausar impressão automática", "#334155") {
            startAfterSetup = false
            startRequested = false
            KomaPrintForegroundService.stopService(this)
        }
        advancedSection.addView(stopServiceButton)
        batteryExemptionButton = actionButton("Ajustar bateria", "#334155", ::requestBatteryOptimizationExemption)
        advancedSection.addView(batteryExemptionButton)
        if (Build.VERSION.SDK_INT >= 33) {
            advancedSection.addView(actionButton("Notificações do Android", "#334155") {
                startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            })
        }

        disconnectButton = actionButton("Desvincular loja", "#B91C1C") {
            AlertDialog.Builder(this)
                .setTitle("Desvincular esta loja?")
                .setMessage("Este celular deixará de receber impressões da loja. Confira a fila no Caixa primeiro.")
                .setPositiveButton("Desvincular") { _, _ ->
                    startAfterSetup = false
                    startRequested = false
                    KomaPrintForegroundService.stopService(this)
                    store.clearCredentials()
                    refreshUiFromStore()
                }
                .setNegativeButton("Cancelar", null)
                .show()
        }
        advancedSection.addView(disconnectButton)

        manualSetup = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        advancedSection.addView(manualSetup)
        val manualFields = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        manualSetup.addView(actionButton("Configuração manual", "#334155") {
            manualFields.visibility = if (manualFields.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        })
        manualSetup.addView(manualFields)
        val cfg = store.load()
        backendUrlInput = labeledInput(manualFields, "URL da API KÔMA", cfg.backendUrl)
        restauranteIdInput = labeledInput(manualFields, "ID da loja", cfg.restauranteId.takeIf { it > 0 }?.toString().orEmpty(), InputType.TYPE_CLASS_NUMBER)
        restaurantNameInput = labeledInput(manualFields, "Nome da loja", cfg.restaurantName)
        agentIdInput = labeledInput(manualFields, "ID deste celular", cfg.agentId.ifBlank { store.stableDeviceId() })
        usernameInput = labeledInput(manualFields, "Usuário do KÔMA", "")
        passwordInput = labeledInput(manualFields, "Senha do KÔMA", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        manualFields.addView(actionButton("Vincular manualmente", "#047857", ::performManualLoginAndRegister))
        scroll.addView(root)
        return scroll
    }

    private fun refreshUiFromStore() {
        val cfg = store.load()
        val running = KomaPrintForegroundService.isWorkerRunning()
        val bindingBlockedInQa = cfg.hasSavedBinding && !cfg.isConfigured
        val bluetoothPermission = btAdapter.hasBluetoothPermission()
        val bluetoothOn = btAdapter.isBluetoothEnabled()
        val setup = operatorPrintSetup(
            cfg.isConfigured, bluetoothPermission, bluetoothOn, pairedPrinters,
            cfg.preferredPrinterAddress, cfg.autoStartEnabled && running,
        )
        nextAction = setup.nextAction
        val printer = setup.printer
        connectionTitleView.text = when {
            bindingBlockedInQa -> "${cfg.restaurantName} · Fora desta bancada"
            cfg.isConfigured -> cfg.restaurantName
            else -> "Nenhuma loja vinculada"
        }
        printerStatusView.text = when {
            !bluetoothPermission -> "Permissão necessária"
            !bluetoothOn -> "Bluetooth desligado"
            printer?.paired == true && btAdapter.isSocketConnected(printer.normalizedAddress) ->
                "${printer.name} · Conectada"
            printer?.paired == true -> "${printer.name} · Pareada"
            cfg.preferredPrinterName.isNotBlank() -> "${cfg.preferredPrinterName} · Não encontrada"
            else -> "Nenhuma impressora selecionada"
        }
        val recentlyOnline = cfg.lastBackendContactEpochMs > 0 &&
            (System.currentTimeMillis() - cfg.lastBackendContactEpochMs) in 0L..120_000L
        serviceStatusView.text = when {
            startRequested -> "Iniciando…"
            startRequestFailed -> "Não foi possível ativar"
            !cfg.isConfigured || !cfg.autoStartEnabled -> "Desativada"
            !running -> "Não está em execução"
            !recentlyOnline -> "Aguardando resposta do KÔMA"
            BuildConfig.KOMA_PRINT_QA -> "Bancada ativa · Sem imprimir"
            !bluetoothOn || printer?.dispatchable != true -> "Ativa · Aguardando impressora"
            else -> "Ativa · Monitorando pedidos"
        }
        nextActionButton.text = when (nextAction) {
            OperatorPrintAction.LINK_STORE -> "Vincular ao KÔMA"
            OperatorPrintAction.ALLOW_BLUETOOTH -> "Permitir Bluetooth"
            OperatorPrintAction.TURN_ON_BLUETOOTH -> "Ativar Bluetooth"
            OperatorPrintAction.PAIR_PRINTER -> "Parear impressora"
            OperatorPrintAction.CHOOSE_PRINTER -> "Escolher impressora"
            OperatorPrintAction.TURN_ON_PRINTING -> "Ativar impressão automática"
            OperatorPrintAction.RETURN_TO_KOMA -> "Voltar"
        }
        nextActionButton.isEnabled = !startRequested
        nextActionButton.visibility = if (bindingBlockedInQa) View.GONE else View.VISIBLE
        diagnosticsView.text = if (bindingBlockedInQa) {
            "Vínculo preservado. A versão QA não se comunica com o servidor registrado."
        } else {
            cfg.lastStatusSummary
        }
        disconnectButton.visibility = if (cfg.hasSavedBinding) View.VISIBLE else View.GONE
        manualSetup.visibility = if (cfg.hasSavedBinding || BuildConfig.KOMA_PRINT_QA) View.GONE else View.VISIBLE
        // No printer action can silently replace the preferred device.
        changePrinterButton.visibility = if (bluetoothOn && printer != null) View.VISIBLE else View.GONE
        testPrintButton.visibility = if (!BuildConfig.KOMA_PRINT_QA && bluetoothOn && printer?.dispatchable == true) View.VISIBLE else View.GONE
        testPrintButton.isEnabled = !selfTestInProgress
        stopServiceButton.visibility = if (cfg.isConfigured && (cfg.autoStartEnabled || running)) View.VISIBLE else View.GONE
        batteryExemptionButton.visibility = if (isIgnoringBatteryOptimizations()) View.GONE else View.VISIBLE
    }

    private fun refreshPairedPrinters() {
        pairedPrinters = btAdapter.listPairedSppPrinters()
        val cfg = store.load()
        operatorPrintSetup(cfg.isConfigured, btAdapter.hasBluetoothPermission(), btAdapter.isBluetoothEnabled(),
            pairedPrinters, cfg.preferredPrinterAddress, false).printerToRemember?.let {
            store.savePreferredPrinter(it.name, it.normalizedAddress)
        }
    }

    private fun runNextAction() {
        when (nextAction) {
            OperatorPrintAction.LINK_STORE -> AlertDialog.Builder(this)
                .setTitle("Vincular ao KÔMA")
                .setMessage("No Caixa, abra Configurações → Impressão e toque em Conectar impressora.")
                .setPositiveButton("Entendi", null)
                .show()
            OperatorPrintAction.ALLOW_BLUETOOTH -> requestBluetoothPermission()
            OperatorPrintAction.TURN_ON_BLUETOOTH, OperatorPrintAction.PAIR_PRINTER -> openBluetoothSettings()
            OperatorPrintAction.CHOOSE_PRINTER -> choosePrinter()
            OperatorPrintAction.TURN_ON_PRINTING -> {
                refreshPairedPrinters()
                startAutomaticPrintingIfReady()
                refreshUiFromStore()
            }
            OperatorPrintAction.RETURN_TO_KOMA -> finish()
        }
    }

    private fun openBluetoothSettings() = startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))

    private fun choosePrinter() {
        refreshPairedPrinters()
        val candidates = pairedPrinters.filter { it.dispatchable }
        if (candidates.isEmpty()) {
            openBluetoothSettings()
            return
        }
        AlertDialog.Builder(this)
            .setTitle("Escolher impressora")
            .setItems(candidates.map { "${it.name} · ${it.profile.paperWidthMm} mm" }.toTypedArray()) { _, index ->
                val printer = candidates[index]
                store.savePreferredPrinter(printer.name, printer.normalizedAddress)
                if (startAfterSetup) startAutomaticPrintingIfReady()
                refreshUiFromStore()
            }
            .setNeutralButton("Parear outra") { _, _ -> openBluetoothSettings() }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun startAutomaticPrintingIfReady() {
        if (startRequested || KomaPrintForegroundService.isWorkerRunning()) return
        val cfg = store.load()
        val hasPermission = btAdapter.hasBluetoothPermission()
        if (!cfg.isConfigured || !hasPermission) return
        val setup = operatorPrintSetup(true, hasPermission, btAdapter.isBluetoothEnabled(),
            pairedPrinters, cfg.preferredPrinterAddress, false)
        // A new binding can report its genuine status before the operator
        // pairs the hardware. The worker won't claim without an eligible target.
        if (!startAfterSetup && setup.nextAction != OperatorPrintAction.TURN_ON_PRINTING) return
        startAfterSetup = false
        startRequested = true
        startRequestFailed = false
        runCatching { KomaPrintForegroundService.startService(this) }
            .onFailure {
                startRequested = false
                startRequestFailed = true
                toast("Não foi possível iniciar a impressão. Confira o Bluetooth e tente novamente.")
            }
    }

    private fun runDirectSelfTestPrint() {
        if (selfTestInProgress || BuildConfig.KOMA_PRINT_QA) return
        refreshPairedPrinters()
        val cfg = store.load()
        val target = pairedPrinters.firstOrNull {
            it.normalizedAddress.equals(cfg.preferredPrinterAddress, ignoreCase = true) && it.dispatchable
        } ?: run {
            toast("Selecione uma impressora nas configurações do KÔMA Print.")
            refreshUiFromStore()
            return
        }
        selfTestInProgress = true
        refreshUiFromStore()
        Thread {
            val result = runCatching {
                val payload = EscPos58Renderer.buildSelfTestPayload(target.profile)
                btAdapter.sendRawPayload(target, payload)
            }.getOrNull()
            val message = when {
                result?.success == true -> "Teste enviado. Confira se o papel saiu."
                result?.definitelyNotSent == true -> "Teste não enviado. Confira o Bluetooth e a impressora."
                else -> "Não foi possível confirmar o envio. Confira o papel antes de tentar novamente."
            }
            store.updateLastStatus(message)
            runOnUiThread {
                selfTestInProgress = false
                if (!isFinishing && !isDestroyed) {
                    toast(message)
                    refreshUiFromStore()
                }
            }
        }.start()
    }

    private fun performManualLoginAndRegister() {
        if (BuildConfig.KOMA_PRINT_QA || manualLoginInProgress || temporaryPairingInProgress || store.load().hasSavedBinding) return
        val backendUrl = backendUrlInput.text?.toString()?.trim()?.trimEnd('/').orEmpty()
        val restauranteId = restauranteIdInput.text?.toString()?.trim()?.toIntOrNull()
        val restaurantName = restaurantNameInput.text?.toString()?.trim().orEmpty().ifBlank { "Restaurante KÔMA" }
        val agentId = agentIdInput.text?.toString()?.trim().orEmpty().ifBlank { store.stableDeviceId() }
        val username = usernameInput.text?.toString()?.trim().orEmpty()
        val password = passwordInput.text?.toString().orEmpty()

        if (!isSecureBackendUrl(backendUrl) || restauranteId == null ||
            restauranteId <= 0 || username.isBlank() || password.isBlank()
        ) {
            toast("Informe URL HTTPS, ID da loja, usuário e senha do KÔMA.")
            return
        }

        manualLoginInProgress = true
        toast("Vinculando ao KÔMA…")

        Thread {
            try {
                val transport = JdkPrintAgentHttpTransport(baseUrl = backendUrl)
                val client = KomaPrintAgentClient(transport = transport, agentTokenProvider = { "" })
                val credentials = client.loginAndRegisterAgent(
                    username = username,
                    password = password,
                    restauranteId = restauranteId,
                    requestedAgentId = agentId,
                )
                runOnUiThread {
                    manualLoginInProgress = false
                    passwordInput.setText("")
                    if (!isFinishing && !isDestroyed) {
                        confirmConnection(backendUrl, credentials.restauranteId, restaurantName, credentials.agentId, credentials.agentToken)
                    }
                }
            } catch (_: Exception) {
                runOnUiThread {
                    manualLoginInProgress = false
                    passwordInput.setText("")
                    if (!isFinishing && !isDestroyed) toast("Não foi possível vincular. Confira os dados e a conexão.")
                }
            }
        }.start()
    }

    private fun isSecureBackendUrl(raw: String): Boolean {
        val parsed = runCatching { Uri.parse(raw.trim()) }.getOrNull() ?: return false
        return parsed.scheme.equals("https", ignoreCase = true) &&
            !parsed.host.isNullOrBlank() &&
            !parsed.authority.orEmpty().contains("@")
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_PERMISSIONS_CODE) {
            refreshPairedPrinters()
            // A permission result must not resume a service paused by its operator.
            if (startAfterSetup) startAutomaticPrintingIfReady()
            refreshUiFromStore()
        }
    }

    private fun requestBluetoothPermission() {
        val permission = OemCompatibilityPolicy.PERMISSION_BLUETOOTH_CONNECT
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || btAdapter.hasBluetoothPermission()) return
        if (bluetoothPermissionAsked && !shouldShowRequestPermissionRationale(permission)) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            return
        }
        bluetoothPermissionAsked = true
        getPreferences(MODE_PRIVATE).edit().putBoolean("bluetoothPermissionAsked", true).apply()
        requestPermissions(arrayOf(permission), REQUEST_PERMISSIONS_CODE)
    }

    private fun isIgnoringBatteryOptimizations(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    private fun requestBatteryOptimizationExemption() {
        if (isIgnoringBatteryOptimizations()) {
            return
        }
        runCatching {
            val intent = Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:$packageName"),
            )
            startActivity(intent)
        }.onFailure {
            runCatching {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
        }
    }

    private fun sectionHeader(title: String): TextView = TextView(this).apply {
        text = title
        textSize = 15f
        setTypeface(typeface, Typeface.BOLD)
        setTextColor(Color.parseColor("#A7F3D0"))
        setPadding(0, dp(14), 0, dp(6))
    }

    private fun labeledInput(
        parent: LinearLayout,
        label: String,
        defaultValue: String,
        inputTypeFlags: Int = InputType.TYPE_CLASS_TEXT,
    ): EditText {
        val labelView = TextView(this).apply {
            text = label
            textSize = 12f
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, dp(6), 0, dp(2))
        }
        val edit = EditText(this).apply {
            setText(defaultValue)
            inputType = inputTypeFlags
            setTextColor(Color.parseColor("#0F172A"))
            setBackgroundColor(Color.parseColor("#F8FAFC"))
            val pad = dp(10)
            setPadding(pad, pad, pad, pad)
        }
        parent.addView(labelView)
        parent.addView(edit)
        return edit
    }

    private fun actionButton(label: String, hexColor: String, onClick: () -> Unit): Button =
        Button(this).apply {
            text = label
            isAllCaps = false
            setTextColor(Color.WHITE)
            minHeight = dp(48)
            backgroundTintList = ColorStateList.valueOf(Color.parseColor(hexColor))
            setOnClickListener { onClick() }
        }

    private fun toast(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val STORE_BACKEND = "https://sistema-gourmet-bistro-production.up.railway.app"
        private const val TAG = "KomaPrint"
        private const val REQUEST_PERMISSIONS_CODE = 5802
    }
}
