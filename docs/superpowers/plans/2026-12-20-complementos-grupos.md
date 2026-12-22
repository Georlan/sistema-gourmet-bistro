# Entrada por grupos de complementos

**Goal:** abrir a mesma tela de grupos em todos os perfis e encurtar o caminho para opções, vínculos e manutenção.
**Architecture:** reaproveitar o catálogo e os fluxos de edição existentes em ComplementosTab. Cardápio do dia permanece uma ação especializada da marmitaria, com lote revisado. Sem mudança em API, dados, permissões, preços ou limites por produto.

- [x] Regressão: marmitaria e perfil comum abrem em Grupos; busca pelo nome da opção, vínculo e pausa/reativação continuam acessíveis.
- [x] Aplicar navegação e hierarquia compartilhadas; ordenar o editor por opções, vínculos e regras, sem alterar seu payload.
- [x] Rodar testes de grupos, lote diário e carregamento a 390 e 1366 px; checar foco, erro, grupos automáticos e screenshots com fixtures.
