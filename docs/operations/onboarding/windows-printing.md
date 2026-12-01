# Impressão no Windows — roteiro de campo

Fonte canônica interna: [Print Agent](../../../print-agent/README.md)
e [install-windows.ps1](../../../print-agent/install-windows.ps1).
Use o ZIP público oficial de distribuição **produzido a partir da main
aprovada** no workflow `Publish public Print Agent release` e publicado
como GitHub Release em um **repositório público separado**. Enquanto este
repositório não tiver sido criado/publicado e validado, use o ZIP interno
entregue pelo suporte (workflow `Print agent`). Nunca forneça tokens
GitHub a clientes nem compartilhe checkout completo do backend. Confira
a integridade do ZIP com o SHA-256 registrado na execução que o gerou.

## Pré-requisitos

- Impressão efetiva liberada no tenant, inclusive override no Pocket.
- Usuário Windows que ficará conectado durante o expediente; tarefa inicia no **logon**, não antes de entrar no usuário.
- Internet e navegador com administrador do restaurante certo para parear.
- Impressora térmica ESC/POS conectada, ligada, com papel e fila física instalada no Spooler. Faça primeiro um teste do Windows/driver.
- No pacote oficial x64 com dependências incluídas, não instale Python nem WinGet: o próprio instalador configura o ambiente privado do KÔMA. Builds antigos ou sem esse conteúdo mantêm o caminho anterior de Python 3.10+.

Não avançar se o Windows não conseguir imprimir ou se houver apenas fila PDF/virtual.
Use a fila existente do fabricante/Anota AI; não criar duas filas na mesma porta
USB. O KÔMA memoriza o nome da fila e não altera a impressora padrão.

## Instalar e parear

Baixe a release oficial publicada no repositório público do Print Agent
(endereço divulgado pela equipe KÔMA) ou receba o ZIP validado do suporte.
Confira o SHA-256 com o manifesto de verificação disponibilizado. Extraia todos os arquivos e dê dois
cliques em `INSTALAR-KOMA-WINDOWS.cmd` na pasta extraída, usando o
usuário que operará o computador. O instalador deve encontrar a pasta
`print-agent` ao lado do arquivo `.cmd`. Não use o antigo instalador
`raw.githubusercontent.com`, que exige repositório público.

1. Aguarde preparação e abertura do navegador. Não fechar a janela antes do diagnóstico final.
2. No pareamento, confira nome/ID do restaurante e autorize o computador; não autorizar se estiver no tenant errado.
3. Resultado esperado: agente em segundo plano com `pythonw.exe`, tarefa `KomaPrintAgent` e atalho `koma-print://`, sem terminal permanente.
4. No KÔMA, abra **Configurações → Impressão** (painel também chamado Salão e impressão). Confirme agente online e impressora física pelo **nome exato**.
5. Confirme destinos cozinha/bar/conta conforme uso, largura e corte. Se nenhuma fila física aparecer, diagnostique antes de criar pedido.

Instalação fica em `$env:LOCALAPPDATA\KomaPrintAgent`; credenciais ficam em
`$env:APPDATA\Koma\PrintAgent`. Não copiar credenciais para outro computador,
chat ou relatório.

## Diagnóstico local e teste físico

Depois de instalar, execute no PowerShell:

```powershell
& "$env:LOCALAPPDATA\KomaPrintAgent\check-windows.ps1"
Get-ScheduledTask -TaskName KomaPrintAgent
Get-Printer | Select-Object Name, PortName, PrinterStatus
```

Esperado: agente instalado, tarefa `Running`/`Ready`, fila memorizada com nome
correto. `Ready` sozinho não comprova processo vivo: confira agente online no
painel e saída física. O diagnóstico é informativo, não aceite de hardware.

1. Clique **Imprimir teste** e acompanhe o papel. Confira acentos, legibilidade, largura e corte.
2. Crie pedido controlado com adicional/observação e destinos usados; imprima conta quando aplicável. Compare pedido, PrintJobs e papel.
3. Se conviver com Anota AI, imprima um teste nele e outro no KÔMA; confirmar dois cupons completos sem mistura/duplicidade.
4. Teste impressora desligada e falta de papel, recuperação sem job perdido/duplicidade. Não disparar repetidamente novos testes/reimpressões quando o estado for incerto.
5. **Reinicie Windows, entre no mesmo usuário**, sem abrir terminal manual. Repita diagnóstico, confira agente online e imprima novo cupom.

Não concluir aceite sem papel e reinício aprovados. `printed` prova aceitação
pelo sistema operacional; não prova saída física. O [gate de aceite](../first-client-acceptance.md)
define casos/evidências; preflight usa o Python do agente instalado:

```powershell
$task = Get-ScheduledTask -TaskName KomaPrintAgent
$runtimeDir = Split-Path -Parent $task.Actions[0].Execute
& (Join-Path $runtimeDir "python.exe") "$env:LOCALAPPDATA\KomaPrintAgent\hardware_preflight.py" --report "$env:TEMP\koma-hardware-preflight.json"
```

Exige `status: PASSED`; `BLOCKED` impede aceite. Se este diagnóstico não conseguir
confirmar o hardware da conexão usada, registrar bloqueio e chamar suporte;
status de fila não substitui confirmação física.

## Atualizar futuramente

Faça fora do turno, com fila conferida e cliente avisado. Baixe a **nova versão**
do ZIP na distribuição pública oficial ou receba o ZIP do suporte; valide o
SHA-256, extraia todo o conteúdo e use o mesmo usuário do Windows. Abra
`INSTALAR-KOMA-WINDOWS.cmd` na nova pasta, tanto para instalar quanto para
atualizar. Não desinstale o agente anterior.

O agente deve estar efetivamente parado. “Pronta” ou “Desabilitada” no
Agendador não prova que não existem trabalhos pendentes ou de aceite incerto
no Caixa. Não use “Finalizar tarefa” ou outra parada forçada. Se o agente
permanece ativo, preserve a instalação e combine uma parada segura com o
suporte antes de repetir o mesmo instalador.

Depois execute:

```powershell
& "$env:LOCALAPPDATA\KomaPrintAgent\check-windows.ps1"
```

O instalador atualiza arquivos/dependências, recria a tarefa e preserva
credenciais/configuração. Depois confirme agente online, fila e teste físico;
repita logon/reinício quando validar atualização para operação. Se a atualização
falhar, guardar erro e corrigir a causa antes de repetir; não apagar credenciais.

## Quando não imprimir

1. Windows/driver imprime? Se não: energia, papel, cabo, fila pausada/offline e driver. Não culpar o pedido antes de testar localmente.
2. Há agente online no tenant correto? Execute diagnóstico e, se necessário:

   ```powershell
   Start-ScheduledTask -TaskName KomaPrintAgent
   Get-Content "$env:APPDATA\Koma\PrintAgent\agent.log" -Tail 80
   ```

3. Confira rede, pareamento, nome da fila memorizada e destino do job no monitor de impressão do KÔMA.
4. Agente antigo/erro de dependências: atualizar pelo ZIP novo validado e repetir diagnóstico/teste.
5. Job pendente/falho: guardar ID, hora, estado e erro. Confira se houve papel antes de reimprimir pela ação do painel; não apagar jobs, journal ou credenciais.
6. Sem recuperação: seguir [incidentes](../first-client-incident-response.md); registrar bloqueio, responsável e prazo. Logs compartilhados devem ter segredos/dados pessoais removidos.


### Se a instalação for interrompida

Abra novamente o mesmo instalador. Se a troca já tinha sido confirmada antes da
interrupção, ele verifica os arquivos instalados, a única tarefa em execução e
um novo sinal de conexão da mesma versão. Com essas evidências, finaliza a
preparação sem reiniciar o agente.

Se o instalador não puder comprovar essa etapa, não encerre o agente à força,
não desinstale e não apague arquivos locais. Procure o suporte KÔMA. O
instalador não tenta recuperar automaticamente uma troca interrompida antes da
confirmação, nem altera a fila ou as credenciais durante a verificação.

## Troca integral de computador: procedimento de manutenção

No Caixa, abra **Impressão → Impressoras → Trocar de computador**. A opção
aparece para um principal Windows sem comunicação quando outro Windows do
restaurante relata impressora pronta.

Na instalação em um novo Windows, mantenha aberta a aba de pareamento do Caixa.
Quando esse computador informar a impressora pronta, a aba oferece a substituição
do principal Windows anterior se ele estiver sem comunicação e não tiver múltiplas
filas identificadas. Confira a fila local e as dependências do antigo antes de
confirmar. Cancelar mantém a nova instalação como adicional. Se o diagnóstico
demorar, a manutenção continua disponível pelo caminho acima. Atualizações no
mesmo PC preservam o vínculo existente.

Use a troca completa somente se nenhuma outra impressora do KÔMA depender
do PC antigo. O sistema bloqueia o desligamento de um principal com mais
de uma fila identificada; a troca individual de rota não é este comando.

Isto não é uma atualização na máquina antiga. Use outro pareamento, no mesmo
restaurante, e faça a troca fora do turno. Não copie token, pasta de pareamento
ou journal entre máquinas.

1. Confira a fila do KÔMA, o Spooler do Windows antigo e o papel. Resolva
   trabalhos pendentes no computador antigo e qualquer resultado incerto.
   O aceite do Spooler não garante que o cupom saiu.
2. Pare o agente antigo com segurança e desabilite a inicialização automática.
   Mantenha os arquivos para contingência. Aguarde o Caixa indicar que a
   instalação principal está sem comunicação. Estar offline, sozinho, **não**
   prova que o serviço parou, nem que a fila física está vazia.
3. Conecte a impressora no PC novo, pareie com o restaurante correto e
   confirme o equipamento. Na manutenção, confira os identificadores dos dois
   computadores e confirme **Transferir para** o Windows escolhido. O KÔMA recusa
   trocar de computador se o antigo ainda aparece conectado, há trabalho
   aberto atribuído a ele, há ação local pendente ou o novo não informa
   uma impressora pronta para receber trabalhos.
4. A transferência revoga o pareamento anterior e habilita o novo principal
   na mesma transação. Não desloca trabalhos reservados nem dispara nova
   impressão. Verifique um cupom no papel e teste após reiniciar o novo
   Windows antes de assumir um turno.
5. Se precisar voltar, faça a mesma conferência, pare o PC novo e pareie
   o PC antigo novamente antes de transferir no sentido inverso. Não
   reative as duas instalações juntas, nem reenvie um trabalho incerto.

Este fluxo transfere o papel de principal do restaurante, não usa o nome da
impressora como identidade global e não executa comandos no PC remoto.

## Mais de uma impressora no mesmo restaurante

- Pareie cada computador separadamente com o mesmo restaurante. Não copie
  arquivos de credencial. Instalar no segundo computador não muda o primeiro.
- Instale os drivers necessários e confira cada fila física no Windows antes
  de atribuir comandas. Pode haver duas filas USB separadas. Para Bluetooth
  no Windows, use a fila do Windows instalada e funcional para a impressora:
  não suponha que detectar ou parear o rádio prove que há uma fila imprimível.
- Com agentes que anunciam roteamento por endpoint, abra **Impressoras →
  Impressoras por destino**. Escolha a fila de cada área pelo computador e
  pela fila identificada. Deixe **Usar a configuração padrão** onde não
  quiser mudar a operação. Nesta primeira versão, só filas com perfil de 80 mm
  reconhecido aparecem como elegíveis. Não altere todos os destinos para
  testar uma fila.
- Se uma fila atribuída ficar offline, sua comanda aguarda. As outras filas
  continuam independentes. Não remapeie nem reenvie trabalhos de resultado
  incerto sem conferir o papel e o Spooler.
- Antes de liberar ao restaurante, valide em QA: duas filas USB distintas;
  USB e uma fila Bluetooth instalada; dois computadores com o mesmo
  restaurante; impressora desconectada e retorno; trabalhos concorrentes; e
  reinício do Windows com o usuário de operação. Em cada caso confirme o
  destino e a quantidade em papel. O smoke do servidor e o aceite do Spooler
  não substituem esse aceite.
