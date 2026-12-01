# QA opt-in: Windows Print Spooler sem impressora física

O workflow **Windows Print Spooler QA** só executa no runner padrão, descartável
e público do GitHub. Acione manualmente com a opção de QA ou use o label
`qa:windows-spooler` numa PR do próprio repositório. Nunca execute o script
em PC de restaurante, runner self-hosted ou máquina de trabalho.

A bancada extrai o ZIP montado pelo empacotador, usa o CMD da operação e o
Agendador do Windows com o navegador fechado. O agente usa `windows_spooler`,
o driver genérico de texto do Windows (somente presente ou obtido do driver
store local) e uma porta Standard TCP/IP RAW privada em 127.0.0.1, sem SNMP.
API, credenciais, pedidos e destino são sintéticos. O teste falha explicitamente
se Spooler, driver inbox ou a porta RAW não puderem ser comprovados.

O coletor verifica os bytes ESC/POS recebidos, o registro no journal e o ACK.
Depois reinicia a tarefa, reapresenta o mesmo trabalho e imprime um segundo ID:
duas confirmações do primeiro ID, mas apenas uma entrega RAW daquele cupom.
O ensaio não seleciona a impressora padrão nem altera o serviço de Spooler.

Isso não vale como impressão física, homologação USB/Bluetooth, restart do
Windows, pareamento real ou instalação numa conta padrão sem Python.
