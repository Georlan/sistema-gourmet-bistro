# PagBank Connect / Order Pix — decisões de homologação e diagnóstico (2026-10-28)

## Evidência confirmada pelo suporte

Fonte privada: correspondências com o time Integrações PagBank, chamados **1462968488** e **1461335012** (10–26/10/2026). Não copiar credenciais, senhas, documentos pessoais ou conteúdos de e-mail para o repositório.

- 12/10: a triagem aceitou o escopo e o schema dos logs reais da API Order; exigiu request/response reais e sanitizados, IDs emitidos pelo provedor, sem valores de cartão/CVV ou exemplos como evidência.
- 15/10: Connect Sandbox aceita conta principal com CPF/CNPJ; vendedor Sandbox antigo sem documento não é válido; ao enfrentar o erro de login do Sandbox, entrar no portal do desenvolvedor antes da autorização.
- 16/10: Connect Sandbox foi comprovado com troca `/oauth2/token` HTTP 200, mas em modo de evidência, sem transformar a conta proprietária da aplicação em recebedora.
- 16/10: o suporte alertou que conta PF perfil V pode enfrentar restrições de risco no Connect; em 26/10 foi enviada a **confirmação de homologação concluída em produção**. Não reutilizar restrições antigas como prova de rejeição atual.
- 20/10: criar a aplicação Connect com o **token de produção** e preservar os dados retornados; a liberação comercial do Connect é vinculada ao `client_id` de produção. Não recriar a aplicação automaticamente ao resolver OAuth.
- 21/10: token de produção gerado no iBanking em Vendas > Plataformas e Checkout > Integrações; é necessária chave Pix cadastrada. O suporte recomendou criar chave pública de produção, **sem confirmar no e-mail qual tipo (card ou webhook)**.
- 22–23/10: foi informado ao suporte que Pix real foi recebido, mas o webhook havia retornado HTTP 401; foi **solicitada** confirmação do token correto da assinatura para Order + OAuth Connect, do modelo ECDSA e dos identificadores `ORDE_`/`CHAR_`. **Não foi identificada resposta resolvendo essas três perguntas.**
- 28/10 (02:13–02:14 UTC-3): produção registrou `41012` no token exchange (`POST /oauth2/token`), `40002` no `customer.email`, e notificações não autenticadas HTTP 401 para o pedido #127 de R$ 18,90 (`candidate_count=3`).
- 28/10 (análise e comprovação técnica):
  - **Problema A (OAuth 41012):** O endpoint oficial `GET /oauth2/application/{client_id}` com `PAGBANK_PRODUCTION_APP_TOKEN` responde `HTTP 403 Access denied`. O código `41012` (`token_is_no_longer_active`) no `POST /oauth2/token` comprova que a credencial de aplicação configurada no Railway foi invalidada no PagBank (por exemplo, quando um novo token foi gerado no iBanking). A conexão ativa anterior do restaurante 8 permaneceu preservada com status `active` e permitiu a emissão de Pix normal.
  - **Problema B (Webhook 401):** As notificações de Order Pix utilizam o header `x-authenticity-token` (`sha256_hex`), calculado como `SHA256(token_da_conta_recebedora + "-" + raw_body)`. Como a conta recebedora do piloto 8 é a conta proprietária, o token assinado é o token ativo de produção do iBanking dessa conta. Como o token no Railway estava inativo e a variável `PAGBANK_PRODUCTION_PILOT8_WEBHOOK_IBANKING_TOKEN` não estava preenchida, nenhum dos candidatos autenticou. A lista de candidatos foi deduplicada no código para reportar a contagem real de chaves distintas.
  - **Problema C (customer.email):** Teste real executado contra a API Sandbox comprovou que omitir `customer.email` resulta em `HTTP 400 code 40001 (must not be null, parameter_name: customer.email)`. Portanto, o e-mail do comprador é estritamente obrigatório pelo contrato da API Order. A validação local foi corrigida para aceitar e-mails a partir de 6 caracteres (ex.: `a@b.cd`, `a@usp.br`, aceitos com HTTP 201 no PagBank) em vez do piso anterior de 10 caracteres, e falhas de formato/ausência agora retornam HTTP 422 para que o cliente possa corrigir o dado no checkout sem perder o pedido.

## Credenciais com papéis diferentes (não misturar)

| Credencial | Uso | Não usar para |
| --- | --- | --- |
| `PAGBANK_PRODUCTION_APP_TOKEN` | Bearer de **aplicação** nos endpoints OAuth Connect no código atual | Assumir automaticamente que é o token do recebedor que assina Order |
| `PAGBANK_PRODUCTION_CLIENT_ID` + `CLIENT_SECRET` | Identificação e segredo da aplicação Connect de produção | Criar chave Pix ou substituir token de conta |
| `RestaurantPaymentAccount.access_token` | OAuth delegado do restaurante, após autorização | Usar o token de plataforma para outro tenant |
| `PAGBANK_PRODUCTION_PILOT8_WEBHOOK_IBANKING_TOKEN` | **Opcional**; token da **conta recebedora** para validar SHA256 do webhook Order apenas do tenant 8, quando autorizado para o piloto | Chamar `/orders`, `/oauth2/token`, atribuir a outros restaurantes ou declarar webhook homologado antes de evento real |
| `PAGBANK_WEBHOOK_PUBLIC_KEY` | Chave pública X.509 Base64 do serviço **webhook**, apenas se origem/tipo confirmados | Usar uma chave `card`, `3DS` ou de recorrência como verificador |
| Chave pública `card` | Criptografia dos dados de cartão | Verificar `x-payload-signature` |

Fontes públicas: [códigos Connect](https://developer.pagbank.com.br/reference/codigos-de-erro-connect), [assinatura SHA256 tradicional](https://developer.pagbank.com.br/reference/confirmar-autenticidade-da-notificacao), [assinatura ECDSA e type=webhook](https://developer.pagbank.com.br/reference/validacao-de-autenticidade), [tipos de chaves](https://developer.pagbank.com.br/reference/consultar-chave-publica).

A documentação ECDSA exemplifica o endpoint Sandbox `/public-keys?type=webhook`, mas orienta confirmar a URL de produção do serviço novo antes de usá-la. **Não implementar GET automático para URL de produção não homologada.** A configuração manual de chave deve vir de fonte oficial validada e não de captura de e-mail com chave genérica.

## Procedimento seguro no próximo incidente

1. Conferir SHA do deploy Railway vs main; pesquisar por código de suporte e janela UTC, mas **nunca** imprimir valor de variável, bearer, OAuth code/state, corpo de webhook nem dados do comprador.
2. `41012` ou `41008` durante `POST /oauth2/token`: HTTP 400 do provedor significa token não ativo/inválido. Conferir com PagBank se o `APP_TOKEN` de produção pertence à **mesma aplicação** e está ativo. Uma reconexão do vendedor não troca esse token. Se a credencial deve mudar, fazer procedimento explícito e auditado; verificar `client_id`, URL de callback, scopes e credenciais do mesmo ambiente. Não apagar a conta anteriormente conectada.
3. `40001` ou `40002` em `customer.email`: o backend informa 422 com orientação de revisar o e-mail. Existe relato público de conflito com e-mail do recebedor, e o campo é obrigatório pelo provedor. Não inventar e-mail e não repetir cobrança automaticamente.
4. Webhook 401: usar apenas telemetria do **piloto 8** (`origin`, formato da assinatura, presença de chave pública e número de candidatos). Para `x-authenticity-token`, o PagBank documenta `SHA256(token da conta recebedora + '-' + corpo bruto)`. A chave de conta iBanking pode ser configurada na variável opcional do piloto somente após verificar que pertence ao recebedor correto. Para `x-payload-signature`, utilizar exclusivamente chave pública `type=webhook` verificada. Ausência/divergência continuam HTTP 401.
5. Se pedido for pago, provar o caminho de confirmação (webhook autenticado **ou** worker de reconciliação) e conferir idempotência: uma cobrança, um pagamento, nenhum lançamento duplicado, tenant correto. O polling da página do comprador é caminho independente.
6. Enviar ao suporte sanitizados: horário UTC, endpoint, status HTTP, código de erro permitido, tipo de assinatura, request ID permitido e impacto. Nunca compartilhar senha, CPF, endereço, tokens, assinatura real ou corpo original contendo PII.

## Portões de liberação

- Testes automatizados, CI de segurança e `Merge verdict` verdes antes do merge.
- Deploy Railway/Cloudflare confirmado na versão correta, sem mudança de credenciais automática.
- A simples criação de QR Code não homologa o webhook. Até o método de assinatura ser confirmado, executar testes de geração de cobrança **sem pagar** e não repetir pagamentos reais.
- **Segurança operacional:** credenciais temporárias de login de homologação foram compartilhadas por e-mail em 20/10; solicitar revogação/rotação e verificar acessos desse usuário, fora da PR e sem publicar senha no repositório.

## Retorno de autorização no Connect (01/12/2026)

- A leitura HTTP do Railway mostrou um GET de início às 08:34:05 BRT, callback HTTP 400 às 08:48:23, outro GET de início às 08:50:44, callback HTTP 303 às 08:50:51 e conclusão HTTP 200 às 08:50:56. Os OPTIONS são preflight CORS, não iniciações. O intervalo de aproximadamente 14min18s é compatível com expiração **se** o primeiro callback era da primeira autorização; os logs disponíveis não permitem parear as duas requisições nem atribuir o acionamento a toque manual ou frontend.
- O KÔMA mantém 600 segundos para o **state**, a partir da iniciação, e mantém a proteção de assinatura, conta e restaurante. A [documentação oficial do PagBank](https://developer.pagbank.com.br/docs/connect-authorization) define 10 minutos e uso único para o **código** emitido após o aceite, não para o state. Não alterar o limite local sem evidência de casos legítimos, análise de risco e revisão específica.
- Com a correção, o callback vencido ou incompleto volta ao Caixa com aviso de nova tentativa em Integrações, sem transportar code/state no retorno de erro nem executar a troca. O evento de aplicação `PAGBANK_OAUTH_CALLBACK_RETRY` informa apenas a categoria: `state_expired`, `state_invalid` ou `callback_incomplete`; não inclui identificadores ou resposta do provedor. O aviso não significa desconexão da conta que já estava ativa. Consultar o status antes de pedir nova autorização.
- Em implantação escalonada, disponibilizar o frontend (reconhece os avisos e ainda aceita o callback anterior) antes ou junto do backend. Se precisar reverter, reverter o backend antes ou junto do frontend para não perder o aviso em um frontend antigo. Sem migração/credenciais novas. Confirmar SHAs e observar tentativa legítima/telemetria sanitizada, sem alterar contas em produção por teste.
