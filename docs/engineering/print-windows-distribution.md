# Windows: distribuição controlada no Caixa

A tela separa identificação local, conexão do restaurante e instalação. Uma falha
em loopback não prova que o agente não está instalado. O botão de download fica
indisponível sem configuração de release assinada; não usa a URL latest, o
repositório SaaS ou uma release Android. Não executa comandos no navegador.

## Preparação e autorização da release

1. A partir da main revisada, executar o empacotador oficial e validar o manifesto
   fechado, a versão do agente e os testes da distribuição. A release deve conter
   exclusivamente o pacote aprovado, seu checksum e os metadados assinados.
2. O repositório público dedicado é [Georlan/koma-print-distribution](https://github.com/Georlan/koma-print-distribution),
   não contém o histórico nem o código do SaaS.
   Não reaproveitar o projeto Impressora.
3. Em ambiente de assinatura autorizado, com chave RSA de pelo menos 2048 bits
   controlada pelo responsável pela distribuição, gerar o envelope:
   `python scripts/create_print_release_manifest.py --bundle dist/KOMA-print-agent.zip --repository OWNER/REPO --tag print-agent-RUN-SHA12 --source-sha SHA40 --signing-key CAMINHO_LOCAL --output release.json`.
   A chave privada nunca vai para o Git, o frontend ou o ZIP.
4. Publicar apenas após autorização e validação física/operacional exigida. O
   workflow manual assina o envelope e publica ZIP, checksum e envelope apenas
   com a chave oficial e a chave pública correspondente configuradas no
   ambiente print-agent-public-release. Use o envelope da release publicada.
5. Configurar no build do Caixa o repositório, a chave pública SPKI DER em base64
   e o envelope JSON nas três variáveis VITE_KOMA_PRINT documentadas em
   .env.example. Sem nenhuma dessas variáveis, o build usa o pin público e
   revisado em `src/components/printing/windowsPrintPublishedRelease.json`.
   Atualize esse pin somente depois de verificar os ativos da nova release pública.
   Uma variável de override incompleta, vazia ou inválida desabilita o botão;
   não é combinada com o pin. O navegador verifica a assinatura antes de
   habilitar o link.
   Exemplo de extração da chave pública, no ambiente seguro:
   `openssl pkey -in CAMINHO_LOCAL -pubout -outform DER | base64 -w0`.
6. Conferir o ZIP baixado no seletor local da tela (SHA-256, sem upload) e homologar em Windows de
   laboratório. A assinatura é de metadados de release, não Authenticode do
   instalador. A verificação local do ZIP é uma ação separada. Não declarar atualização
   concluída sem heartbeat da nova versão, consumidor único e rollback.

Sem chave oficial, release aprovada e validação do instalador, não habilitar
atualização no aparelho. O botão não baixa código da branch main nem dispara
instaladores automaticamente. Não mudar agentes instalados durante QA.


## Pré-requisitos incluídos (Windows x64)

O runner Windows confere o SHA-256 publicado pela Python Software Foundation
e a assinatura do instalador upstream, monta o Python privado com venv e
empacota as wheels fixadas com hash. O pacote público continua limitado ao
agente e aos pré-requisitos; não inclui o código do SaaS nem credenciais.
O instalador no cliente não executa o instalador upstream, não instala nada
globalmente, não chama WinGet e não baixa dependências. O primeiro
pareamento e a impressão exigem rede com a API do KÔMA.

O caminho de ativação, recuperação, rollback e a tarefa por usuário permanecem.
Pacotes sem componentes x64 continuam no caminho legado. O pacote ainda é um
ZIP com o instalador existente: não é um EXE assinado com Authenticode. Não
apresente a assinatura do manifesto como assinatura do executável ou como
garantia de que o Windows não mostrará avisos.

## Se o Windows reiniciar durante a substituição

Se o instalador indicar que uma ativação anterior ficou sem confirmação, não
desinstale, não encerre o agente à força e não apague arquivos locais. Preserve
o computador e acione o suporte KÔMA. O iniciador local atualizado também
bloqueia **Preparar impressão** enquanto essa confirmação estiver pendente; ele
não inicia o ambiente legado, não refaz o vínculo e não desfaz a instalação.
O Agendador do Windows ainda pode ter retomado a tarefa que já estava registrada;
isso, por si só, não confirma que a recuperação foi concluída.
