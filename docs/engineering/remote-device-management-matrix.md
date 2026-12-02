# Matriz de Gerenciamento Remoto de Dispositivos — KÔMA Central

> **Escopo:** contrato técnico honesto sobre o que é suportado silenciosamente, o que exige confirmação do operador local e o que **não é suportado** em cada plataforma cliente do KÔMA.
> **Princípio de segurança:** nunca contornar proteções do sistema operacional, permissões do usuário, lojas de adquirentes ou políticas de MDM; nunca executar shell arbitrário (`eval`, `exec`, strings de comando vindas do servidor).

## 1. Visão Comparativa por Plataforma

| Capacidade / Ação | Windows (Print Agent Python) | Linux (Print Agent Python) | Android Print (`print-android`) | SmartPOS / Garçom (`smartpos-android`) | Web (Caixa / KDS / Garçom / Cardápio) |
| --- | --- | --- | --- | --- | --- |
| **Heartbeat + Estado (`online` / `working` / `degraded`)** | Silencioso (ciclo >= 20s coalescido) | Silencioso (ciclo >= 20s coalescido) | Silencioso (ciclo >= 20s coalescido) | Silencioso (heartbeat leve separado de pagamento) | Sessão HTTP / WebSocket |
| **Diagnóstico (`request_diagnostics`)** | Silencioso (Spooler/USB/BT sem console) | Silencioso (CUPS/USB/BlueZ passivo) | Silencioso (SPP pareadas + journal pendente) | Somente leitura (versão, modelo, `sdkVersion`, `hasPlugPag`) | Telemetria de cliente / build SHA |
| **Coleta de logs sanitizados (`collect_sanitized_logs`)** | Silencioso (`agent.log` com redação estrita) | Silencioso (`agent.log` com redação estrita) | Parcial / limitado ao escopo do app | Limitado (sem leitura de logs de sistema/adquirente) | Console / erros frontend (sem PII/tokens) |
| **Sync de configuração (`sync_config` / `update_print_config`)** | Silencioso (allowlist: `polling_profile`, `paper_width`, `printer_endpoint_map`) | Silencioso (allowlist: `polling_profile`, `paper_width`, `printer_endpoint_map`) | Silencioso (allowlist: `polling_profile`, `paper_width`, `preferred_printer_address`) | Leitura passiva de `desired_config` | Sync via API / WebSocket |
| **Recuperação de comunicação (`recover_communication`)** | Silencioso (reset retry budget, SSE, refresh) | Silencioso (reset retry budget, SSE, refresh) | Silencioso (reavalia BT pareado + reconcilia ACKs) | Reconexão HTTP segura (sem reenviar cobrança SDK) | Reconexão WebSocket / refresh de estado |
| **Reinício do componente (`restart_component`)** | Exit code `75` -> Task Scheduler reinicia (~1 min) ou reload interno | Exit code `75` -> `systemd --user` reinicia (`RestartSec=3`) | **Somente reload interno de ciclo** (não reinicia SO) | **Não suportado** para sistema operacional / adquirente | Reload de aba/sessão (`location.reload`) |
| **Atualização do app (`request_app_update`)** | Staging HTTPS allowlisted + verificação SHA-256 + rollback | Staging HTTPS allowlisted + verificação SHA-256 + rollback | **`requires_local_confirmation`** (PackageInstaller/loja) | **Não suportado remotamente** (loja fechada da adquirente) | Automática no próximo carregamento (`koma-sw.js` não cacheia bundle) |
| **Instalação / Desinstalação física** | Local (`install-windows.ps1`) ou TI/MDM do cliente | Local (`install-linux.sh`) ou TI/MDM do cliente | **`requires_local_confirmation`** (Android bloqueia silent install fora MDM Device Owner) | **Proibido / Não suportado** | Não se aplica (aba do navegador / PWA gerenciada pelo usuário) |
| **Revogação imediata de acesso (`revoke_device_link`)** | Efetivada no servidor (`401` imediato + invalidação de cache; agente limpa credencial local) | Efetivada no servidor (`401` imediato + invalidação de cache; agente limpa credencial local) | Efetivada no servidor (`401`/`403` imediato) | Efetivada no servidor (`403` no heartbeat + revogação de sessão JWT) | Revogação de sessão JWT no servidor (`401`/`403`) |

---

## 2. Detalhamento por Plataforma e Restrições Reais

### 2.1 Windows — Print Agent Python (`print-agent/`)
- **Execução silenciosa:** `agent.py` / `worker.py` executam via `pythonw.exe` sem janela de terminal; subcomandos nativos usam `CREATE_NO_WINDOW` (`0x08000000`).
- **Comandos remotos v2 (`remote_commands.py`):**
  - Toda instrução exige verificação de `min_protocol_version`, `expires_at`, `nonce` anti-replay e `signature_hmac` (HMAC-SHA256 derivada do `token_hash` do agente).
  - **Proibições:** sem shell arbitrário, sem `eval`/`exec`, sem download fora de HTTPS na allowlist oficial (`github.com/Georlan/`, `objects.githubusercontent.com/`, `release-assets.githubusercontent.com/`, `releases.komafood.com.br/`, `downloads.komafood.com.br/`, `app.komafood.com.br/`).
- **Reinício controlado:** `restart_component` (`component="agent"`) drena confirmações pendentes no `journal.db` e encerra com código `75`. Como a tarefa agendada no Windows usa `-RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)`, o reinício automático leva ~1 minuto (diferente de `PAIRING_REQUIRED_EXIT = 2`, que é convertido em `0` no Windows para interromper loop sem credencial).
- **Atualização verificável:** `request_app_update` baixa para `.update-staging`, valida SHA-256 em streaming (`checksum_mismatch` em divergência) e descarta o arquivo temporário com rollback em caso de erro (`update_failed_rolled_back`).
- **Instalação/desinstalação:** `install-windows.ps1` registra tarefa por usuário (`KomaPrintAgent`) e protocolo `koma-print:`. Revogar o dispositivo no KÔMA Central corta imediatamente o acesso na API (`HTTP 401`), mas não desinstala arquivos do Windows remotamente.

### 2.2 Linux — Print Agent Python (`print-agent/`)
- **Serviço e ciclo de vida:** `install-linux.sh` instala unit `systemd --user` (`koma-print-agent.service`) com `Restart=always`, `RestartSec=3` e `RestartPreventExitStatus=2 74`.
- **Reinício controlado:** sair com código `75` após flush de ACKs faz o `systemd` reiniciar o processo em 3 segundos.
- **Logs sanitizados:** `collect_sanitized_logs` lê apenas as últimas `N` linhas (máximo 200) de `agent.log`, removendo `Bearer ...`, `koma_ag_*`, `X-Agent-Token`, segredos em query strings, e-mails, CPFs, telefones e IPs antes do envio.
- **Diagnóstico e impressão:** coleta passiva de CUPS e BlueZ sem abrir socket RFCOMM fora de impressão real; fila `PrintJob` (`/jobs/claim-batch`, `/jobs/complete-batch`) tem prioridade absoluta sobre comandos administrativos.

### 2.3 Android Celular / Tablet (`print-android/` e App Garçom)
- **Bluetooth Classic SPP (`00001101-0000-1000-8000-00805F9B34FB`):**
  - Exige pareamento prévio nas configurações do Android e permissão `BLUETOOTH_CONNECT` no Android 12+ (API 31+).
  - Conexão RFCOMM ocorre sob demanda na hora de imprimir; desconexões no meio de um lote devolvem jobs não impressos (`release-batch`), enquanto o `FilePrintJournal` impede reimpressão duplicada.
- **Doze mode e otimização de bateria OEM:**
  - `KomaPrintForegroundService` usa `connectedDevice|dataSync` e `PARTIAL_WAKE_LOCK`, mas fabricantes (Samsung One UI, Xiaomi MIUI/HyperOS, Motorola, OPPO/Realme) podem suspender processos em tela bloqueada se o usuário não liberar a bateria manualmente quando necessário.
- **Atualização, instalação e desinstalação de APK:**
  - O Android OS **não permite** instalação ou desinstalação silenciosa de APKs fora da Google Play gerenciada ou MDM em modo **Device Owner** (`DevicePolicyManager`).
  - Por contrato explícito, `request_app_update` e `request_managed_install_action` no `AndroidPrintWorker` **sempre** retornam `code = "requires_local_confirmation"` (`requires_local_confirmation = true`) com orientação ao operador local para confirmar via `ACTION_VIEW` / `PackageInstaller`.

### 2.4 SmartPOS (PagBank A930 / GPOS780 / P2, Stone, Cielo LIO, Rede)
- **Restrições reais do ecossistema de adquirentes:**
  - Maquininhas SmartPOS operam sob lojas de aplicativos fechadas e homologadas pela própria adquirente (ex.: PagBank), com assinatura e Application ID aprovados no processo de homologação.
  - O KÔMA **não possui** privilégios de MDM Device Owner sobre o terminal nem controle de distribuição silenciosa no SO da adquirente.
  - O SDK `PlugPagServiceWrapper` (`1.35.0`) é restrito ao fluxo local de pagamento e impressão na maquininha; WebViews são vedadas pela FAQ PagBank consultada em `docs/payments/pagbank-smartpos-architecture.md`.
- **O que é suportado remotamente:**
  - Heartbeat leve separado de finanças (`POST /auth/smartpos/device/heartbeat` / `POST /api/smartpos/device/heartbeat`), informando `appVersion`, `manufacturer`, `model`, `sdkVersion`, `hasPlugPag` e recebendo `desired_config` + eventuais comandos somente-leitura/configuração seguros.
  - Revogação de acesso no servidor (`link_state='revoked'`) e invalidação de sessão do operador.
- **O que NÃO é suportado remotamente (proibido tentar contornar):**
  - Instalar, atualizar ou desinstalar APKs silenciosamente no terminal.
  - Reiniciar o sistema operacional da maquininha ou alterar configurações de rede/OS da adquirente.
  - Iniciar, aprovar ou estornar cobrança financeira remotamente sem interação local no terminal/SDK.

### 2.5 Aplicações Web (Caixa / KDS / Garçom / Cardápio)
- **Configuração e atualização:**
  - Configurações operacionais sincronizam por API/WebSocket.
  - O Service Worker `public/koma-sw.js` registra apenas handlers de Web Push (`install` com `skipWaiting`, `activate` com `clients.claim`) e **não intercepta `fetch` nem cacheia bundles**, garantindo que novos deploys no Cloudflare Pages entrem em vigor no próximo carregamento sem chunk skew.
- **Revogação e limites:**
  - Revogação de acesso ocorre no servidor (invalidação de sessão/token JWT retornando `401`/`403`).
  - Não existe "desinstalação" remota de aba/atalho do navegador, nem acesso autônomo em background a impressoras USB/seriais sem o Print Agent local.
