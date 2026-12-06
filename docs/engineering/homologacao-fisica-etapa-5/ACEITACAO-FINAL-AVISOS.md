# Aceitação final — avisos próprios

Base inicial consultada: `b98fc674dd6c672f7cfe30dd814ae0ceba787493`,06/12/2026. Issue1737 permanece aberta até migração e revisão dos destinos.

## Impressão

14 chamadas nativas migradas: mesa/extratos, monitor, pareamento e troca de computador. Confirmação contextual mantém advertência sobre papel, envio incerto, vínculos e filas. `useActionDialog` reutiliza a apresentação existente; pertence ao componente/sessão, cancela decisão ao desmontar/trocar escopo e rejeita decisões concorrentes. Avisos usam texto de fallback para detalhes estruturados. Nenhuma sobrescrita global ou alteração no journal/transporte.

Validação: regressão red com o monitor anterior, green de28 E2E de impressão; lint, unitários, build e134 E2E focais verdes. Fixture recebeu viewport/CSS reais: a primeira apresentação Android sem metadados produzia coordenadas incorretas, sem evidência de defeito do produto. Galaxy USB com endpoints de impressão **interceptados**: cancelar não escreveu; confirmar enviou uma requisição simulada; troca de tenant com decisão pendente não escreveu. Zero popup nativo e zero impressão física. A apresentação mockada não equivale a homologação Windows ou transporte.

Evidências: `outputs/aceitacao-final/impressao-apresentacao-galaxy.json`, captura e logs red/green. Próximos blocos: cadastros, Cardápio/onboarding, administração/exceções e destinos. Sem nova aprovação HF ou liberação da Etapa6.

## Cadastros e estoque

Mais16 chamadas migradas: fornecedores, catálogo, complementos, cupons, clientes, equipe e utilitário de WhatsApp. Avisos do Caixa permanecem com seu dono; decisões usam o diálogo compartilhado. A confirmação agora usa a camada modal para funcionar acima de editores já abertos. O teste de complementos reproduziu o problema de sobreposição antes da correção e passou depois. Remover opção captura seu ID, evitando atingir outra linha caso o estado mude durante a decisão.

Gate local: lint/unitários/build e130 E2E verdes;16 skips condicionais de perfil/viewport, sem falha ignorada. Fornecedor no Galaxy/API local2004: nome inválido não escreveu, desistência não removeu e confirmação gerou uma remoção204. O primeiro verificador esperava200; a leitura autoritativa reconciliou o204 sem repetir a escrita. Cupons exercitam desistência, falha e sucesso mantendo histórico. Restam8 chamadas nativas dos blocos Cardápio/onboarding e administração/exceções.
