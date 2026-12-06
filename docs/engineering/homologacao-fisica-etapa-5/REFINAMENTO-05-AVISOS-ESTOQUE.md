# Refinamento 05 — avisos próprios do estoque

06/12/2026. Problema P2: nove `alert` de cadastro, edição e ajuste de ingrediente abriam janela padrão do navegador. A validação com nome composto só de espaços reproduziu o alerta sem escrever. Fechar cadastro media26×26 no desktop; no Galaxy, utilitário de altura ainda perdia para a regra global mobile de40px em `src/index.css`.

## Correção

O editor e seus formulários recebem o aviso já existente do Caixa. Erros de API/conexão e sucesso usam essa apresentação. Formulários mantêm rascunho em falha e só fecham após resposta válida. `onInvalidCapture` impede o balão nativo e mostra orientação do KÔMA, mantendo as restrições HTML e o bloqueio de envio inválido. Quantidade zero também não envia. Detalhe estruturado da API recebe texto de fallback, sem passar um objeto à renderização React. Nenhuma nova chamada, timer, cálculo, refresh ou regra de estoque.

Os três fechamentos do fluxo têm nome acessível e mínimo explícito44×44, restrito aos componentes. Não se alterou a regra global ou outros modais.

## Reteste real

Galaxy A17 5G USB, Chrome, tenant2001 sintético e PostgreSQL17 local. Cenários:

- Nome só de espaços e obrigatório vazio: aviso próprio, zero escrita.
- Cadastro válido: uma requisição real local, formulário fechado e aviso de sucesso.
- Ajuste zero: bloqueado, sem requisição adicional.
- HTTP422 com detalhe em lista, injetado somente na requisição QA desse ingrediente: aviso textual, formulário e quantidade2 preservados. É falha controlada, não defeito do servidor.
- Retirada da injeção, ajuste real: estoque final2kg, sem repetir o cadastro ou o ajuste bem-sucedido. Zero diálogo nativo na jornada.
- Fechar cadastro mediu44×44 no Galaxy. Evidência em `outputs/refinamento-02/estoque-galaxy.json` e capturas correspondentes.

O primeiro clique de automação após editar os campos foi interceptado durante mudança do viewport; repetição instrumentada concluiu o fluxo. O viewport visual estava menor que o de layout, mas a captura web não prova sozinha a apresentação do teclado Android. Não se classificou como defeito do produto nem se homologou ergonomia com teclado ou uma mão.

## Regressões e limites

O teste existente de ingredientes cobre aviso local, ausência de POST inválido, erro503, rascunho ao navegar entre áreas, sucesso e corpo monetário inalterado, mobile/desktop. Medição de alvo aguarda estabilidade da animação. Dois seletores “Mesas” foram restringidos à navegação da área. O teste de chunk agora provoca falha no script após interação, quando a política vigente exige recarga explícita; usa a mensagem vigente de atualização, em vez da antiga mensagem genérica. O carregamento inicial em servidor de desenvolvimento usa prazo de montagem, sem representar critério de performance do produto. Nenhum comportamento de recuperação foi alterado para passar os testes.

As38 chamadas nativas restantes em19 arquivos e destinos de notificações requerem ciclos próprios. Não houve impressão física, aplicativo operacional alterado, restaurante real ou cobrança. Sem novo HF aprovado; RT02–RT05 separados e Etapa6 bloqueada. Publicação requer observação do SHA público e smoke, registrados na saída que acompanha este documento.
