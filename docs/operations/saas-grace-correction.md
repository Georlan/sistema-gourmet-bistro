# Retificação de carência excepcional de ciclo realinhado

Não altera trial, fatura histórica, vencimento, valor, nem autoriza emissão.
O prazo padrão continua em cinco dias após o vencimento contratual
(00h no fuso Fortaleza quando o vencimento é à meia-noite).

## Operação no SuperAdmin

1. Financeiro > Gerenciar assinatura > Realinhar calendário da mensalidade.
2. Abra **Retificar carência excepcional** e confira prévia.
3. Registre motivo e confirme **Publicar aviso corretivo**. A publicação só
   cria registro auditável interno; não reduz a carência. A emissão já
   autorizada continua independente.
4. Administrador da loja abre Início > Novidades e avisos. A interface só
   registra a exibição se o texto estiver realmente visível. A ciência
   opcional (Marcar como lido) não é requisito.
5. Releia o estado no SuperAdmin, confira prévia e selecione **Aplicar
   retificação** até o prazo novo, depois da exibição. Não alterar ao
   expirar o prazo novo, após quitação ou em caso de fatura divergente.
   O prazo informado inicialmente permanece se a aplicação não se concluir.

Trilha existente append-only e com isolamento por restaurante:
publicação, exibição, aplicação e leitura opcional geram registros distintos.
Ativação, liberação original e histórico não são atualizados. A projeção de
competência distingue janela de autorização original da carência efetiva.
Uma cobrança devida e previamente autorizada permanece disponível mesmo
se a carência for reduzida; o bloqueio de vendas não cancela a dívida.
O primeiro ciclo quitado volta ao calendário mensal ordinário.

Resta provar a exibição da publicação na interface real do administrador
e aplicar somente com autorização operacional específica. Testes usam
tenants sintéticos, fornecedor simulado e PostgreSQL restrito; nenhum
registro comercial ou gateway real é modificado por eles.
