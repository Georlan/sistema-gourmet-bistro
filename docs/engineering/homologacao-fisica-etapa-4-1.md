# Complemento de homologação física · Etapa 5

Este roteiro acrescenta a revisão transacional do checkout ao registro de campo. As evidências das Etapas 1–4 continuam nos respectivos registros. A bancada Linux dispõe de ADB 1.0.41 (Platform Tools 34.0.4), Chrome, Playwright/CDP, Docker e PostgreSQL 17. Capturas e logs podem ser coletados com Playwright, ADB e FFmpeg. A passagem por USB fica pendente até que o Galaxy autorize a depuração.

## Primeira sessão

1. Conecte o Samsung Galaxy A17 5G por um cabo USB de dados. Com a tela desbloqueada, confirme a depuração USB para este computador.
2. Execute o preflight vigente. Guarde a série para selecionar o mesmo dispositivo em cada comando. Revalide antes de instalar, capturar ou testar e aguarde a reconexão se a checagem devolver 75.
3. Use o APK de bancada somente quando a campanha nativa exigir. O wrapper oficial escolhe a arquitetura do dispositivo. Para a campanha web, abra o Chrome no aparelho e use a sessão remota para inspecionar o navegador.
4. Registre SHA da API e do frontend, modelo, Android, Chrome, viewport real, escala, tema, cache, estado de sessão e tipo de rede. Vincule os tempos ao código de suporte da API.
5. Para teste local, mantenha a porta no loopback e use o encaminhamento USB controlado. Para tempos de campo, use Wi-Fi do estabelecimento ou rede móvel controlada e registre a topologia. USB serve à instrumentação. Separe sua medição das redes de campo.

```bash
serial_qa="$(/home/testuser/.cache/komi-qa-build/require-komi-usb.sh)" || exit
adb -s "$serial_qa" shell getprop ro.product.model
adb -s "$serial_qa" shell getprop ro.build.version.release
adb -s "$serial_qa" shell wm size
adb -s "$serial_qa" shell dumpsys package com.android.chrome | sed -n '/versionName=/p'
```

Use `chrome://inspect/#devices` no computador depois de abrir a página QA no Chrome do celular. Para APK, use `/home/testuser/.cache/komi-qa-build/build-usb.sh /caminho/do/checkout` após o preflight. Faça uma nova checagem com a série original antes de qualquer instalação ou teste. Cada campanha usa tenant e pagamento isolados. Impressão e cobrança reais exigem uma sessão controlada.

## Campanhas

| Campanha | Roteiro para a bancada |
| --- | --- |
| A · Garçom | Lançar, transferir total/parcial, mesclar, cancelar, conferir histórico e identidade e servir um item ou lote. |
| B · Cardápio | Abrir, rolar, personalizar, usar sugestões, retomar rascunho e finalizar. Introduzir uma mudança controlada no catálogo QA entre GET e POST, conferir o 409 e a sacola intacta, editar, revisar e enviar. Repetir após perda de resposta para conferir a mesma chave e pedido. Validar retorno de app bancário em ambiente autorizado. |
| C · Caixa, PDV e KDS | Aceite, preparo, lote, pagamentos integral/parcial/misto, troco, Pix, retirada, balcão, delivery, conclusão prematura e sincronização entre terminais. |
| D · Performance e rede | Carregamento, lançamento, transferência, feedback visual, confirmação, requisições, reconexão, retomada de aba, WebSocket, CPU, memória e fluidez por rede. |
| E · Equipamentos | Android Print, Bluetooth, tela bloqueada, reconexão, Windows Print Agent, SmartPOS disponível e conferência física das vias. |
| F · Turnos | Abertura contínua atravessando meia-noite, histórico operacional, instalação, expiração/revogação de sessão, recuperação e isolamento. |

Faça repetições frias e quentes separadas. Comece com 30 amostras por condição segura e repetível. Registre cada tentativa, incluindo falhas e extremos, total de chamadas, latência HTTP, feedback, confirmação e reconciliação. Calcule mediana, mínimo, máximo, taxa de sucesso e p95 quando a amostra permitir. Use simuladores em repetições de pagamentos e impressão. Separe o ensaio de virada simulada da campanha prolongada de turno real.
