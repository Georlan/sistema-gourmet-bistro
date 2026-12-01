# 01/12/2026: destino do link de suporte após login
- Relato entre 08h52 e 09h00 BRT: o link oficial de Pagamentos abriu login e, depois, Vendas → Pedidos.
- A versão de produção observada em /meta.json e a main identificavam o SHA 68654e7. A entrada HTTP dos 12 links solicitados e de Loja e aparência devolveu 200 sem redirecionamento de servidor. Isso não valida o destino após login.
- Na janela Railway 08h45–09h05 BRT, os registros visíveis de /auth/login e /api/onboarding/status retornaram 200. Não há vínculo entre uma requisição específica e o clique, portanto a causa exata do relato continua sem atribuição.
- Regressão reproduzida com URL canônica e API fictícia: após rejeitar a sessão, a fronteira de implantação limpava o destino e recarregava o login sem o parâmetro. Autenticar então abria Vendas → Pedidos. O teste novo falhou no código anterior e chegou a Pagamentos com a correção.
- O retorno usa só um identificador sintaticamente permitido, validado no catálogo e nas permissões após autenticar. A validação de implantação não libera áreas operacionais; logout e troca de identidade não propagam o destino. Não se usa localStorage para transferir sessão.
- O manifesto mantém a entrada original do PWA e o service worker operacional não intercepta requisições de navegação. Não há garantia de que o sistema abra no contexto instalado ao tocar num link do WhatsApp.
- Incidente PagBank independente: duas iniciações HTTP separadas, primeiro callback 400 e segundo callback 303 com conclusão 200. Intervalo de 14min18s entre primeira iniciação e primeiro callback, compatível com expiração do state KÔMA de 600 s se pertencerem à mesma tentativa. Sem prova do motivo ou de clique duplicado. Acompanhar no PR separado.
- Publicação: exigir revisão de autenticação, checks obrigatórios e autorização. Após merge, confirmar SHA via /meta.json, abrir link deslogado e validar com tenant QA autorizado; confirmar link para área permitida e aviso para destino indisponível. O fundador confirmou o destino de Pagamentos Online após login no WhatsApp/Android. Permanecem pendentes a retomada de sessão no WhatsApp e a homologação física de iOS e PWA. Sem login ou alteração no restaurante real durante esta investigação.
- Reversão: reverter somente a alteração via PR ou retornar o Cloudflare Pages ao último deploy aprovado pela operação; validar o SHA e o login do QA. Sem migration, alterações de sessão compartilhada, banco ou configuração financeira.

## Catálogo no SHA da reprodução
São 62 identificadores, não 62 permissões universais. O registro canônico é `listAllowedDeepLinkIds()`, derivado de `CASHIER_SIDEBAR_GROUPS`. Destinos ocultos continuam sujeitos aos controles e ações mutantes não são aceitas.
- Vendas: `operacao`, `vendas_pedidos`, `vendas_salao`, `vendas_cozinha`, `vendas_retiradas`, `vendas_entregas`.
- Caixa: `financeiro`, `caixa_turno_atual`, `caixa_movimentacoes`, `caixa_fechamento`.
- Cardápio: `cardapio`, `cardapio_produtos`, `cardapio_complementos`, `cardapio_promocoes`, `cardapio_preparo`.
- Cardápio online: `cardapio_digital`, `online_perfil`, `online_pedidos`, `online_entrega`, `online_pagamentos`, `online_divulgacao`, `online_marca`, `online_bloqueios`.
- Estoque: `estoque`, `estoque_ingredientes`, `estoque_historico`, `estoque_lotes`, `estoque_producao`, `estoque_inventario`, `estoque_fornecedores`.
- Clientes: `clientes`, `clientes_oportunidades`, `clientes_cadastro`, `clientes_campanhas`, `clientes_beneficios`, `clientes_resultados`, `clientes_fidelidade`, `clientes_cupons`.
- Relatórios: `relatorios`, `relatorios_visao_geral`, `relatorios_financeiro`, `relatorios_dre`, `relatorios_fluxo_caixa`, `relatorios_contas_financeiras`, `relatorios_produtos`, `relatorios_cardapio`, `relatorios_equipe`.
- Equipe: `permissoes_cargos`, `equipe_pessoas`, `equipe_funcoes_acessos`.
- Configurações: `impressao_salao`, `config_mesas`, `config_atendimento`, `config_impressao`, `config_fiscal`, `config_integracoes`, `config_aparencia`, `config_implantacao`.
- Assinatura: `assinatura_pix`, `assinatura_meu_plano`, `assinatura_planos_upgrade`, `assinatura_contrato_documentos`.

## Retomada entre abas: investigação na main `79804b8e`

A sessão da equipe está em `sessionStorage`. Web Locks impede que cópias da aba herdem a identidade por acidente. Só o PWA instalado restaura um snapshot cifrado do IndexedDB, antes de montar o login. O backend valida o vínculo, cargo, atividade e versão de revogação nos acessos operacionais. Em aba comum, pedir login de novo é consequência do [contrato vigente](../engineering/operational-auth-sessions.md), não outra perda do destino.

A solução proposta, não implementada, estende o auth canônico com retomada revogável no mesmo perfil. Depois de login normal em dispositivo confiável, guardar uma credencial opaca em cookie restrito ao host, HttpOnly e Secure, com SameSite ajustado após o teste dos links externos. Usar prazo absoluto e revogação imediata no servidor segundo o escopo acordado. Validar vínculo e permissões atuais antes de emitir uma sessão independente para a aba. Uma aba válida tem prioridade. Se houver mais de uma identidade elegível, exigir seleção, não adivinhar pela URL. Em dispositivo compartilhado, sem consentimento ou sem credencial válida, manter login + destino. Escopo inicial exclui Super Admin, suporte, SmartPOS e cliente do Cardápio.

Não se recomenda ampliar a cópia cifrada do PWA para abas comuns, compartilhar token por localStorage, substituir o auth operacional pelo do Cardápio nem introduzir segundo serviço. O [Android distingue](https://developer.android.com/develop/ui/views/layout/webapps/in-app-browsing-embedded-web) contextos com armazenamento independente de outros que usam o navegador. A equipe não deve prometer reaproveitamento de sessão entre esses contextos.

Gate para piloto: aprovar explicitamente a extensão do contrato do auth operacional; comprovar duas identidades/tenants em paralelo, retorno ao destino, logout, revogação e renovação no mesmo vínculo, além do fluxo negado a papéis sem permissão. A proposta é uma consulta de retomada por abertura sem sessão, sem polling nem infraestrutura nova permanente; latência e custo ainda não foram medidos. Flag desligada por padrão durante a validação do piloto; rollback deve parar emissão e retomada, revogar os registros de piloto e manter login legado e links `/ir/`.
