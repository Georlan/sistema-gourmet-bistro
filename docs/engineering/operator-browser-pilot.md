# Piloto: links de suporte e navegador confiável

Escopo: login operacional do Caixa, mediante opt-in em dispositivo confiável. Sessões de aba válidas têm prioridade. Sem sessão na aba, uma conta lembrada elegível abre o destino; várias contas exigem seleção; sem credencial reutilizável o login preserva `/ir/<destino>`. A URL não identifica o restaurante. PWA instalado, cliente do Cardápio, contas de suporte, Garçom, Entregador, SmartPOS e Super Admin não ganham retomada por este piloto. O ID 6 é recusado na allowlist. Perfis/sítios isolados pelo WhatsApp podem exigir login.

O auth existente faz o login e verifica vínculo, cargo, status e geração de revogação. A função guarda hashes de uma credencial aleatória, não JWTs ou senhas. O cookie first-party é HttpOnly, Secure, SameSite=Lax, host-only, e o grant expira em sete dias. As sessões emitidas após retomada duram no máximo 12 horas e nunca ultrapassam a expiração do grant. A operação Sair revoga os grants daquele navegador sem desconectar as outras abas já autenticadas; se estiver offline, termina a aba e bloqueia retomada daquele navegador até tentar revogar novamente. O banco usa uma transação por browser e não regrava o registro em uma retomada sem mudanças.

## Configuração: desligado por padrão

- Backend: `KOMA_BROWSER_SESSION_ENABLED=true`, `KOMA_BROWSER_SESSION_EDGE_KEY` aleatória com pelo menos 32 caracteres, `KOMA_BROWSER_SESSION_PILOT_TENANTS` explícita. Somente PostgreSQL migrado. Backend valida a chave autenticada pelo gateway e nunca confia em IP encaminhado pelo cliente direto.
- Worker Pages: mesmo segredo, flag `KOMA_BROWSER_SESSION_ENABLED=true` e API upstream configurada no build. Encaminha apenas três rotas exatas por POST. Não repassa bearer operacional, outros cookies ou redirecionamentos. Respostas sem cache.
- Frontend: `VITE_KOMA_BROWSER_SESSION_PILOT=1`. Quando desativado o fluxo anterior não faz requisição nova. Sem gateway disponível o login atual permanece disponível.
- Homologação física: primeiro proteja um **preview Pages com acesso restrito**; fixe `KOMA_BROWSER_SESSION_QA_ORIGIN` no Worker e backend ao mesmo preview HTTPS e `VITE_KOMA_BROWSER_SESSION_QA_HOST` ao hostname exato. A API de QA e seu banco devem ser independentes; não duplicar as variáveis de produção. Preview apontado à API produtiva é rejeitado pela configuração implementada. Use somente usuários e registros sintéticos. Não reutilizar credenciais da operação.
- Antes de um piloto em produção execute o gate PostgreSQL, verifique a role de runtime e proteja a conta/política de acesso. Faça login uma vez no próprio host de homologação, marque Lembrar e abra `/ir/online_pagamentos` pelo WhatsApp no mesmo contexto. Repita em navegador separado para comprovar o fallback. Separe Chrome emulado, iOS e WhatsApp/PWA em aparelho físico.

## Reversão

Desligar backend e edge interrompe emissão e retomada; remover flag do frontend no próximo build. Os links e o login anteriores continuam. Revogar os registros do piloto antes de reativar ou de qualquer downgrade; a migration se recusa a descartar grants retidos. Não deixar o piloto ativo depois do teste e não ampliar a retenção sem uma limpeza de expirados. Nenhuma configuração real foi feita pela inclusão deste arquivo.
