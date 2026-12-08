# KÔMA Print Android (Bluetooth Classic SPP 58 mm)

Agente Android nativo em Kotlin para impressão direta em impressoras térmicas **58 mm Bluetooth Classic SPP** (como a **Kapbom KA-1445**), sem computador e sem RawBT.

Reutiliza integralmente o **Core Universal de Impressão** e os endpoints oficiais `/api/print-agents/*` do backend KÔMA (`register`, `heartbeat`, `actions/{id}/complete`, `jobs/claim-batch`, `jobs/complete-batch`, `jobs/release-batch` e `jobs/{id}/fail`).

## Arquitetura e Módulos

- `:koma-print-android-core` (`print-android/src/main/kotlin/br/com/koma/print/core/`):
  - `Models.kt`: contratos de `BluetoothPrinterDevice` (`dispatchable`, `ready`, UUID SPP `00001101-0000-1000-8000-00805F9B34FB`), `PrinterPaperProfile` (detecção automática da **Kapbom KA-1445**: 58 mm, 32 colunas, 384 dots, sem guilhotina, `compact_58`, `ascii_safe`) e estágios de entrega (`RECEBIDO_LOCAL`, `ENVIADO_TRANSPORTE`, `CONFIRMADO_BACKEND`, `IMPRESSO_FISICAMENTE_VERIFICADO`).
  - `EscPos58Renderer.kt`: projeção fiel de 48 para 32 colunas (`ESC @`, `ESC t 3`, remoção de `[CUT]` e sem emissão de `GS V B 0` em bobinas sem corte automático).
  - `PrintJournalStore.kt`: diário local persistido em disco com escrita atômica (`FilePrintJournal`), garantindo que nenhum pedido que já atingiu `ENVIADO_TRANSPORTE` seja reimpresso fisicamente caso a rede oscile antes do retorno de `complete-batch`.
  - `BluetoothSppTransport.kt`: política de reconexão RFCOMM em 3 estratégias (`SECURE_SPP_UUID`, `INSECURE_SPP_UUID`, `RFCOMM_CHANNEL_1_FALLBACK`), escrita fatiada em blocos de 256 bytes (`writeChunked`) para evitar truncamento no buffer serial da KA-1445 e matriz multi-marca (`OemCompatibilityPolicy`) para Android 8.0+ (API 26+).
  - `KomaPrintAgentApi.kt`: cliente HTTP oficial para `/auth/login` e `/api/print-agents/*`.
  - `AndroidPrintWorker.kt`: ciclo completo de reconciliação de ACKs pendentes, execução de comando remoto `test_bluetooth`, reivindicação em lote (`claim-batch`) e liberação imediata de jobs não tocados (`release-batch`) se o Bluetooth desconectar no meio do lote.
- `:app` (`print-android/app/`):
  - `AndroidBluetoothSppAdapter.kt`: integração com `BluetoothAdapter` e `BluetoothSocket` Android.
  - `KomaPrintForegroundService.kt`: serviço em primeiro plano (`connectedDevice|dataSync`) com `PARTIAL_WAKE_LOCK` durante o envio para imprimir automaticamente com a tela bloqueada.
  - `BootCompletedReceiver.kt`: retomada automática após reinicialização do celular.
  - `MainActivity.kt`: tela do operador para pareamento KÔMA, seleção da impressora Bluetooth 58 mm, botão **Imprimir Teste 58mm** e guia de bateria por marca (Samsung One UI, Xiaomi MIUI/HyperOS, Motorola, Realme/OPPO).

## Testes e Build

```bash
gradle -p print-android test :app:assembleDebug --no-daemon
```


## Instalação rápida no restaurante

1. Ligue a impressora e pareie com o Android em Configurações → Bluetooth.
   O app trabalha com dispositivos pareados e não exige busca/localização.
2. No Chrome do celular, abra Caixa → Configurações → Impressão e baixe o APK oficial.
   Toque em **Abrir** no download do próprio Chrome e confirme **Instalar** no Android.
3. Volte à mesma tela do Caixa e toque em **Já instalei · Conectar**, depois em
   **Abrir KÔMA Print**. Confirme o nome da loja no app; não é necessário digitar
   código nem ID. No Android 12+, permita Dispositivos próximos quando solicitado.
4. Em Impressora Bluetooth, escolha a impressora de 58 mm. Se houver mais
   de uma, toque em Salvar impressora escolhida.
5. Toque em Imprimir Teste 58 mm e confira fisicamente o papel.
6. Confirme KÔMA online • monitorando pedidos. O serviço usa notificação de
   primeiro plano para continuar trabalhando com a tela bloqueada.

Bateria: a isenção de otimização não é pré-requisito de instalação.
Se o fabricante suspender a impressão com a tela bloqueada, abra a seção
Configuração Manual (Avançada) e use Liberar Bateria, somente quando necessário.

Falha ou troca de impressora: se a preferida desaparecer, o KÔMA não desvia
comandas para outro dispositivo. Pareie novamente ou escolha e salve outra.
Confira a fila no Caixa antes de reconfigurar o agente. O diário local protege
contra reimpressões acidentais após oscilações de rede.

Atualizações: o APK precisa ser atualizado para instalar mudanças do aplicativo.
Alterações do texto da comanda no backend passam a valer para novos pedidos
sem nova instalação.

### Instalar e atualizar fora de lojas

Em **Caixa → Configurações → Impressão**, no Android, baixe o APK oficial,
toque em **Abrir** no aviso de download (ou em **Downloads** do próprio
Chrome) e confirme a instalação do sistema. Se aparecer **Abrir com**, escolha
**Instalador do pacote**. Autorize a origem somente se o Android pedir.
Se tocar no APK não abrir nada, feche e reabra o Chrome e toque no mesmo
arquivo em Downloads (ou Transferências). No Galaxy de QA, o mesmo arquivo
assinado e íntegro abriu depois de reiniciar o Chrome, sem limpar dados ou
mudar permissões. Não há evidência de que seja necessário mudar flags do
Chrome ou desativar Play Protect.
O botão **Abrir** do instalador abre o aplicativo sem identificar a loja;
volte ao Caixa e use o botão de vínculo para que o app receba esse contexto.
Em atualizações, use o mesmo arquivo e **não desinstale o anterior**. Android
aceita a atualização sobre o mesmo pacote e certificado, com versão nova.
Se a assinatura não coincidir (inclusive um APK antigo de debug), o sistema
deve recusar; preserve o app e o diário. Planeje migração assistida somente
depois de reconciliar a fila e verificar se saiu papel.

O pacote permanece `br.com.koma.print.app`. O app guarda vínculo em
SharedPreferences e o diário no armazenamento privado. Ao substituir o
pacote, o receptor de atualização tenta retomar a impressão automática
se já habilitada; confira no aparelho, incluindo permissões e tela bloqueada.
Se um fabricante impedir a retomada, abra o app uma vez.

O workflow manual **Build approved Android Print APK** usa a chave Android
persistente e o certificado esperado no ambiente protegido. Produz APK
assinado e manifesto assinado com pacote, versionCode, SHA da origem, SHA-256
do arquivo e do certificado. Ele não publica. Depois de teste físico isolado,
publique o APK com o nome e a tag exatos do manifesto no repositório separado
`Georlan/koma-print-distribution`. Somente então configure as três variáveis
`VITE_KOMA_PRINT_ANDROID_*` com a chave pública de metadados, envelope e
certificado público correto. Sem manifesto verificado, o Caixa não oferece
arquivo, exceto quando o build usa a release pública fixada e revisada em
`src/components/printing/androidPrintPublishedRelease.json`. Se qualquer variável
de ambiente de override estiver presente, todas as três devem ser válidas;
não combinar override parcial com o pin. Atualizar o pin apenas depois de
verificar os ativos da release publicada. Nunca substitua uma chave de
distribuição só para passar o build.
Teste limpo, substituição sobre o APK anterior, Bluetooth e retorno da
impressão após reinício são gates antes de liberar. Em fila ativa ou aceite
incerto, aguarde e confira o papel antes de atualizar fora de turno.

### Vínculo temporário (Android 1.4+)

Após a promoção do APK oficial 1.4, o Caixa cria um código válido por cinco
minutos, sem registrar dispositivo. O app consulta a loja e só cria o agente
após a confirmação. Fechar ou cancelar antes de confirmar não deixa fila nem
agente pendente. O primeiro celular que confirma consome o código; o mesmo
aparelho pode repetir se perder a resposta, sem criar outra instalação. Não
compartilhe esse link. Em um Android novo, reinstalado ou sem sinal recente,
o Caixa oferece **Conectar à loja no KÔMA Print**, não uma abertura genérica:
prepara primeiro o vínculo da loja autenticada e, após o toque que o Android
usa para abrir o app, o próprio app confirma o nome no servidor e espera a
confirmação do operador. O Caixa mantém o vínculo anterior até receber sinal
do novo aparelho; o código nunca vai para o armazenamento do navegador. Em uma
sessão ativa, o atalho de retomada leva o ID da loja como referência, não como
credencial. O app já vinculado mantém sua configuração e recusa outra loja.
Vincular um aparelho e escolher uma térmica não transfere a fila principal. O Caixa conserva o caminho antigo enquanto não houver
um APK compatível oficialmente fixado. As instalações em uso não precisam
refazer vínculo. Um novo vínculo só fica disponível após validar a release
oficial; o Caixa não cria mais uma instalação legada como alternativa. O
passo de teste só aparece após receber os dados deste aparelho e detectar
que a térmica selecionada pode receber um trabalho. Envio por Bluetooth
não comprova que houve papel; confira a primeira via.

Homologar antes de promover: cancelar, expirar, reafirmar em outro celular
(recusa), perder a resposta e repetir no mesmo aparelho, permissão da loja
correta, loja já com impressora principal e rede intermitente. Usar apenas loja
e impressora de laboratório. O painel deve mostrar o celular só após receber
seu sinal, não após gerar o link.

### Economizar requisições sem atrasar pedidos

O Android 1.4.1 usa o mesmo canal de aviso do agente desktop. Com o canal
saudável, um novo pedido acorda o agente; a busca de segurança da fila em
repouso cai para uma vez por minuto. O sinal de vida de 30 segundos e os
ACKs pendentes permanecem ativos, mas não disparam busca da fila por si só.
Se cair, o agente volta ao polling adaptativo de 4 a 12 segundos. Em operação,
meça disponibilidade do canal, volume de claims (sem dados de pedidos) e
p95 de chegada ao agente; não confundir redução teórica em repouso com tráfego
ou economia de bateria comprovados numa loja.

Sobre o APK de CI: app-debug.apk é um build de teste. A assinatura debug
pode mudar entre runners do GitHub e impedir atualização sobre outra build.
Não desinstale um agente com trabalhos pendentes: reconcilie a fila antes de
reinstalar e reconfigurar. A distribuição final precisa de assinatura de
release persistente controlada pelo projeto.

### Versão oficial no Caixa

A [versão Android 1.4.7 (código 12)](https://github.com/Georlan/koma-print-distribution/releases/tag/print-android-12-c5671e65a88d)
está disponível por **Caixa → Configurações → Impressão** ([#1783](https://github.com/Georlan/sistema-gourmet-bistro/pull/1783)).
Atualize sem desinstalar: o pacote, a assinatura, o vínculo da loja e o diário
de impressão são preservados. O ícone oficial reutiliza a cloche e o K de
`public/koma-logo-on-light.svg`.

**Pareada** significa que o Android confirmou o pareamento. **Conectada**
só aparece enquanto o app observa um socket RFCOMM aberto. A impressora pode
estar pareada e mesmo assim não responder. Se a impressão de teste do celular
funciona, mas a do Kanban não, confira o **agente principal** e as **rotas
por destino** no Caixa: o teste dirigido ao aparelho não valida a fila padrão.
Mude o principal somente depois de conferir os trabalhos reservados e as rotas
existentes. Não remova uma instalação com múltiplas filas para forçar a troca.

O teste nativo envia uma via curta com identificação e amostra de caracteres,
sem corte. O Caixa confirma o envio; a saída física deve ser conferida no papel.

### Bancada móvel isolada

`gradle -p print-android -PkomaPrintQa=true :app:assembleDebug` gera somente o
APK de bancada **KÔMA Print QA Mobile** (`br.com.koma.print.app.qa.mobile`),
com `koma-print-qa://pair` e `koma-print-qa://start`. Não substitui o app
operacional ou instalações anteriores de QA. O binário aceita vínculo somente
com `http://127.0.0.1:4286` via encaminhamento USB autorizado, com dados
sintéticos, sem credenciais reais e sem transporte de papel. Sem o servidor
local, a tela pode ser revisada, mas o vínculo não é simulado como confirmado.
O certificado desse APK é o debug da bancada e não serve para a distribuição
oficial.

### Prazo do socket Bluetooth (1.4.7)

No Galaxy de QA, uma térmica pareada mas sem responder deixou três tentativas
RFCOMM consecutivas bloqueadas por aproximadamente 30–33 segundos cada.
Como o envio e o heartbeat usam o mesmo ciclo, o Caixa marcou o aparelho
offline enquanto uma via de teste aguardava o transporte. Pareamento por si
só não comprovava que a impressora aceitava a conexão.

Cada tentativa de conexão passa a ter prazo de 7 segundos. O temporizador
fecha somente o socket daquela tentativa, antes de qualquer byte. O fluxo
mantém as alternativas RFCOMM e o intervalo entre tentativas. O temporizador
não atua depois que o socket foi entregue à escrita; o diário continua
protegendo contra reimpressão de um envio incerto. A alteração não muda a
impressora de destino nem libera a fila de outro agente.


### Evidência física de 7 de dezembro de 2026

- Galaxy A17, Android 16, APK oficial 1.4.7, impressora Bluetooth KA-1445/58 mm e loja de QA.
- A atualização preservou o vínculo. Após reiniciar a térmica, o Galaxy enviou
  os três testes que já estavam na fila; o operador confirmou três vias legíveis.
- Com a fila vazia e sem destinos explícitos, o Galaxy passou a ser o principal.
  O Linux de teste foi parado e removido da inicialização automática; o cadastro
  foi preservado porque a transferência completa protege as múltiplas filas.
  Uma reimpressão do Kanban saiu uma vez na KA-1445 e a fila ficou vazia.
- O APK publicado e o manifesto foram baixados novamente e verificados.
  Este registro valida o recorte Android/58 mm em QA, não 80 mm, múltiplos
  agentes simultâneos ou todas as condições da Etapa 5.
