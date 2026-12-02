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
| **Atualização do app (`request_app_update`)** | **Indisponível no worker** até instalador homologado; instalação local oficial | **Indisponível no worker** até instalador homologado; instalação local oficial | **`requires_local_confirmation`** (PackageInstaller/loja) | **Não suportado remotamente** (loja fechada da adquirente) | Automática no próximo carregamento (`koma-sw.js` não cacheia bundle) |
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
- **Atualização autônoma bloqueada:** o worker usa `allow_autonomous_update=False`, não fornece callback de instalação e não anuncia `request_app_update`. Uma variável de ambiente não habilita um instalador inexistente. O executor possui validação de origem/destino de redirecionamentos e SHA-256 para um futuro instalador, mas download, pacote verificado e staging não provam instalação. Remover um arquivo temporário não é rollback do aplicativo. Instalação, reinício e versão em execução exigem evidências próprias; o backend só conclui o fluxo de atualização após confirmar a versão alvo pelo heartbeat. SHA-256 comprova integridade em relação ao manifesto; não autentica independentemente o publicador nem comprova assinatura de código.
- **Instalação/desinstalação:** `install-windows.ps1` registra tarefa por usuário (`KomaPrintAgent`) e protocolo `koma-print:`. Revogar o dispositivo no KÔMA Central corta imediatamente o acesso na API (`HTTP 401`), mas não desinstala arquivos do Windows remotamente.

### 2.2 Linux — Print Agent Python (`print-agent/`)
- **Serviço e ciclo de vida:** `install-linux.sh` instala unit `systemd --user` (`koma-print-agent.service`) com `Restart=always`, `RestartSec=3` e `RestartPreventExitStatus=2 74`.
- **Reinício controlado:** sair com código `75` após flush de ACKs faz o `systemd` reiniciar o processo em 3 segundos.
- **Logs sanitizados:** `collect_sanitized_logs` lê apenas as últimas `N` linhas (máximo 200) de `agent.log`, removendo `Bearer ...`, `koma_ag_*`, `X-Agent-Token`, segredos em query strings, e-mails, CPFs, telefones e IPs antes do envio.
- **Diagnóstico e impressão:** coleta passiva de CUPS e BlueZ sem abrir socket RFCOMM fora de impressão real; fila `PrintJob` (`/jobs/claim-batch`, `/jobs/complete-batch`) tem prioridade absoluta sobre comandos administrativos.
- **Atualização:** possui o mesmo bloqueio explícito do worker Windows; download/staging e limpeza de arquivo não homologam instalação nem rollback. A distribuição oficial com instalação local continua sendo o caminho disponível.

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
  - Instalar, atualizar ou desinstalar APKs pela Central como se o KÔMA controlasse o sistema operacional. Distribuição oficial e atualização autorizada pela adquirente seguem o processo específico abaixo.
  - Reiniciar o sistema operacional da maquininha ou alterar configurações de rede/OS da adquirente.
  - Iniciar, aprovar ou estornar cobrança financeira remotamente sem interação local no terminal/SDK.

### 2.5 Aplicações Web (Caixa / KDS / Garçom / Cardápio)
- **Configuração e atualização:**
  - Configurações operacionais sincronizam por API/WebSocket.
  - O Service Worker `public/koma-sw.js` registra apenas handlers de Web Push (`install` com `skipWaiting`, `activate` com `clients.claim`) e **não intercepta `fetch` nem cacheia bundles**, garantindo que novos deploys no Cloudflare Pages entrem em vigor no próximo carregamento sem chunk skew.
- **Revogação e limites:**
  - Revogação de acesso ocorre no servidor (invalidação de sessão/token JWT retornando `401`/`403`).
  - Não existe "desinstalação" remota de aba/atalho do navegador, nem acesso autônomo em background a impressoras USB/seriais sem o Print Agent local.


## 3. Caminhos oficiais de distribuição SmartPOS — consulta em 02/12/2026

Esta seção registra possibilidades documentadas pelas adquirentes, não integração, parceria ou homologação já obtidas pelo KÔMA. Não houve cadastro, envio de APK, vinculação, ativação, cobrança ou alteração de terminal nesta consulta. Os processos e acessos devem ser revalidados com a adquirente antes de uma implementação.

| Adquirente | Entrada e aprovação | Distribuição, atualização e limites |
| --- | --- | --- |
| **PagBank SmartPOS** | [Parceria comercial, terminal de desenvolvimento, integração ao SDK e homologação](https://developer.pagbank.com.br/docs/integracao-smartpos-1). A [FAQ oficial](https://developer.pagbank.com.br/docs/faq-smartpos) exige integração funcional de pagamentos e trata alterações de assinatura ou `packageName` como nova homologação. | [Loja fechada por Reseller](https://developer.pagbank.com.br/docs/producao-smartpos): o integrador solicita vinculação pelos números de série; um terminal vinculado passa a acessar os apps daquele grupo. Novas versões seguem a loja interna. A FAQ informa atualização automática de apps terceiros somente mediante habilitação pelo time de integrações; não vem configurada por padrão. Isso é um serviço autorizado da adquirente, não permissão de instalação pelo app KÔMA. |
| **Stone SmartPOS** | [Programa de parceria, integração, roteiro de testes e liberação para produção](https://sdkandroid.stone.com.br/reference/processo-de-integracao). [Homologação e deploy pelo Partner Hub](https://lp.stone.com.br/partnerprogram/homologacao/) dependem de acesso concedido pelo time comercial. A [FAQ POS Android](https://sdkandroid.stone.com.br/page/pos-android) distingue primeira homologação de novas versões e exige continuidade da chave de assinatura aplicável. | A [API oficial de ativação SDK Android](https://partnerhubapi.stone.com.br/reference/ativar-sdk-android) libera a versão em rollout pelo `StoneCode` e `application_id`; o terminal precisa estar conectado e pode precisar de reinício local. A [consulta de terminais](https://partnerhubapi.stone.com.br/reference/listar-terminais) permite relacionar `StoneCode` e serial. Essas fontes não comprovam distribuição seletiva por serial nem desinstalação remota de app; confirmar essas capacidades e escopos com a Stone. |
| **Cielo Smart / legado LIO** | [Jornada de publicação](https://docs.cielo.com.br/cielo-smart/docs/jornada-de-publicacao-de-um-aplicativo): conta no Dev Console, app preparado, certificação e promoção para piloto/produção. [Loja pública ou privada](https://docs.cielo.com.br/cielo-smart/docs/tipos-de-loja-na-cielo-store), com novas versões públicas sujeitas a certificação. | Na [loja privada](https://docs.cielo.com.br/cielo-smart/docs/distribuindo-aplicativos-na-loja-privada), o desenvolvedor associa/desassocia os ECs autorizados; essa seleção é por estabelecimento, não prova filtro individual por serial. Há [atualização pelo menu do terminal](https://docs.cielo.com.br/atendimento/docs/como-atualizar-aplicativos). [Desativar o app no Dev Console](https://docs.cielo.com.br/cielo-smart/docs/cielo-store-e-aplicativos) impede novas instalações, mas preserva instalações existentes. A documentação de [funcionalidades](https://docs.cielo.com.br/cielo-smart/docs/funcionalidades-1) declara Kiosk Mode/Device Owner indisponível. |

**Evolução proposta para a Central, ainda não implementada:** guardar separadamente o restaurante KÔMA, o vínculo do dispositivo, o identificador comercial da adquirente e o serial permitido; consultar estado de distribuição pelo canal oficial quando houver acesso aprovado; reconciliar versão realmente reportada pelo app. Liberação na loja, download, instalação e versão em execução são etapas diferentes. Desativação do vínculo KÔMA não desinstala o aplicativo; desativação da oferta na loja pode não bloquear cópias instaladas. Configurações próprias do KÔMA continuam sob as permissões e sincronização existentes, sem criar controle do SO ou interferir no pagamento. A falta de parceria ou homologação destas integrações não bloqueia as demais entregas da Central.
