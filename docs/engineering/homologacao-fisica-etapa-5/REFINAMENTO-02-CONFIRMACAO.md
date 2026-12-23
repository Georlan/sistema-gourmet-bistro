# Refinamento 02 — confirmação de cancelamento

06/12/2026. Baseline remoto consultado: `25a8f13524b184874aaf973d0e535a64f7160aca`.

## Problema e causa

O Garçom usava `window.confirm` ao cancelar um item. A decisão abria uma janela do navegador, sem apresentação própria do KÔMA. A confirmação estava no painel de apresentação, embora o componente indique que os diálogos pertencem ao dono da jornada.

## Correção e evidência

O dono do modal conserva o item selecionado e abre uma confirmação do KÔMA com nome do produto, consequência, “Manter item” e “Cancelar item”. O componente compartilhado usa portal, fundo inerte, foco inicial na alternativa conservadora, Tab contido, Escape e retorno de foco. Nenhuma chamada global de `alert`/`confirm` foi sobrescrita. Guardas do servidor, último item, pagamento e confirmação antes de retirar o item permanecem.

Na bancada local isolada PostgreSQL 17, Galaxy A17 5G USB `RXGL10881CE` e operador desktop de cozinha com cargo persistido observaram a mesma Mesa 70 sintética, tenant 2001. Desistência não enviou PUT; confirmação enviou um PUT 200 e o item saiu do Galaxy e do KDS desktop. Zero janelas nativas no reteste. Sem impressão física, cobrança real ou mudança no aplicativo operacional.

Evidências locais: `outputs/refinamento-02/cancel-before.json`, `cancel-after.json`, `cancel-confirmacao-galaxy.png`. O primeiro piloto desktop usou rota inexistente `view=kds` e caiu na apresentação pública; esse piloto não demonstra sincronização. O reteste corrigiu a instrumentação para `view=caixa` com perfil cozinha e verificou o card do item antes e depois.

## Limitações e próximos alvos

A leitura repetida permanece: baseline teve dois GETs completos e três leituras de família; reteste teve dois e duas, respectivamente. São observações isoladas com ações diferentes, sem comparação causal de latência. O tempo total do reteste inclui abrir, desistir e reabrir a confirmação. Não representa ganho ou regressão de performance.

Outros alertas nativos foram localizados em impressão, estoque, catálogo, equipe, complementos, cupons e onboarding; migração ainda pendente, por jornada e preservando as decisões humanas. Este ciclo não aprova novos IDs HF, rede representativa ou produção. RT02–RT05 e bloqueio da Etapa 6 permanecem.
