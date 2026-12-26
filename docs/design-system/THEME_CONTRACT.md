# Contrato de aparência por contexto

Decisão do fundador de 26/12/2026. Requisito e critérios de aceite, **não declaração de que já estão implementados**. O design canônico fica em [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md); este contrato detalha estado e evidência. Não altera plano, autorização, pagamentos, pedido ou configuração operacional.

## Ownership e isolamento

| Contexto | Fonte de verdade |
| --- | --- |
| Caixa, Garçom, KDS, Entregador, SmartPOS e outros apps operacionais existentes | Preferência local do dispositivo, chave versionada por identidade de tenant confirmada da sessão + identificador canônico de aplicativo. Aliases de rota/host do mesmo app não criam outro escopo. |
| Cardápio público, checkout e acompanhamento público | Aparência publicada do restaurante, com política de personalização existente. Nunca lê/escreve preferência do operador. |
| Super Admin | Espaço administrativo próprio, sem herdar tema operacional; ao assumir contexto tenant/app, aplicar somente sua identidade autorizada e limpar o anterior. |
| Autenticação, landing e contexto ainda desconhecido | Padrão seguro da superfície, não último tenant/app visitado. Sem persistência em escopo escolhido por slug arbitrário. |

Trocar o tema não envia configuração ao backend. Não introduzir tabela/sincronização remota sem decisão de produto e necessidade comprovada. A recuperação inicial (antes do React), runtime, troca rápida, navegação, login/logout, reload, storage bloqueado e eventos entre abas devem convergir no mesmo resolvedor e identidade. No tema claro, o shell inteiro clareia; um cartão semântico aprovado pode manter sua cor própria, com contraste verificado. Não usar `html`/body como canal de acoplamento entre superfícies coexistentes; portals pertencem ao escopo do consumidor e não herdam tema alheio. Se só há uma superfície montada, atributo raiz pode ser projeção daquele escopo, nunca fonte de persistência.

Legacy `@koma:theme` não contém autoria suficiente para repartir preferência. Limpar/ignorar ou migrar conservadoramente quando o contexto de origem for comprovável, não copiar para todas as lojas/apps. Acesso sem localStorage continua funcional; nenhuma falha de tema bloqueia operação. Sem flash visível de tema do contexto anterior. Preferência de tamanho de texto e outros atributos mantêm seus contratos; não ampliá-los por inferência. Animação curta, funcional, reduced motion respeitado; preservar foco e rolagem na simples alternância.

## Cor e legibilidade como contrato

Usar `komaFoundation.css`, tokens semânticos e variantes explícitas. Medir a superfície efetiva no browser, não apenas os tokens declarados nem só `color` e `backgroundColor` do próprio nó. Compor alpha/opacity e ancestrais, examinar fundo de gradiente/imagem no pior caso, SVG `fill/stroke`, bordas, foco, ícones, placeholder, seleção, badges, gráficos, skeletons, overlays e seus estados reais. Texto normal ≥4,5:1; texto grande ≥3:1; indicadores essenciais ≥3:1; disabled tem exceção WCAG mas deve ser identificável sem imitar ação. Informação crítica legível sem depender de cor (rótulo ou símbolo acessível). Evitar amarelo pálido/luminoso e cores lavadas; aviso em âmbar/ocre contrastante. Não forçar tema escuro em toda lateral clara. Esmeralda primário, vinho integral do cartão de turno fechado, verde para aberto e âmbar para pausa/atenção preservam decisões aprovadas. Marca personalizada do cardápio não autoriza texto ilegível: manter contraste seguro com par de cores/adaptação de superfície, sem alterar arbitrariamente a identidade publicada.

## Aceite e anti-regressão

1. Criar teste vermelho reproduzindo a falha; não alterar expectativa só para ficar verde. Exercitar sessão autorizada sintética A e B, no mesmo origin: A/Caixa claro, A/Garçom escuro, B/Caixa escuro. Alternar um e conferir os outros, abrir nova aba, reload, login/logout, troca rápida de app/loja, storage bloqueado e mudança fora de ordem. Cobrir as demais superfícies existentes e aparência publicada independente de dois cardápios.
2. Em alteração de tema/fundação/CSS global: rodar todos os 9 viewports configurados no projeto, pelo menos 360, 390 e 1366 explicitamente em evidência claro/escuro e grade desktop ampla. Lateral em repouso/expandida/recolhida, estados aberto/fechado/pausado; navegação, modais, popovers, alertas e gráficos. Não diminuir fonte para encaixar. Testar seis alternâncias rápidas, teclado/foco, reduced motion, rede lenta e primeiro quadro. Prints antes/depois com dados sintéticos idênticos; não publicar dados de clientes.
3. Validar contraste calculado a partir do browser e acessibilidade (axe ou equivalente disponível), não só `audit:light`. Usar `npm run focus:check -- --e2e` e testes de tema/contraste/isolamento focais, lint, unit, build, perf e gates oficiais. Se o escopo for global, testes focais não substituem a matriz completa. Nenhuma exclusão/supressão de falhas, nem captura manual isolada como prova. Não alegar homologação em celular físico por viewport.
4. Atualizar regressões que esperam chave global antiga ou UI que foi descontinuada por decisão comprovada. O teste deve clicar no controle legítimo atual; preservar comportamento validado, especialmente seleção, sessão, valores e autorização. Cada bug novo exige prova que falha antes e passa depois. Guardar baseline, arquivo/linha, estado, contraste, SHA e links de evidência no PR.
5. Sem escrita em produção nem teste no ID 6; branch local isolada, revisão independente, checks protegidos e aceite visual antes da publicação autorizada. Sem novo serviço pago. Preservar rollback e compatibilidade de chaves sem reabrir vazamento.

## Lacunas observadas na base 8e5f2f58 (#2046)

- `src/config/theme.ts`, `public/theme-init.js` e os testes de tema compartilham a chave global `@koma:theme`. Super Admin pode herdar o atributo raiz quando a preferência não existe. São pontos de migração, não contratos aprovados.
- `cashierChrome.css` impõe `--kc-chrome-brand` na lateral inclusive com `!important`; `superAdmin.css` usa o mesmo valor de marca em perfis claro e escuro. Demonstrar o comportamento visual e corrigir os donos, sem cobertura cosmética global.
- `scripts/light_mode_contrast_check.mjs` mede pares de tokens sólidos; não substitui contraste composto. Na base observada, `quality-gate.yml` chama `test:unit` e `audit:perf`, mas não chama `audit:light` explicitamente. A lane de frontend deve incluir a auditoria de tokens e browser focal de tema/contraste/isolamento quando seus owners mudarem; manter a matriz integral como aceite de CSS global. Implementação dos gates é uma entrega separada da documentação.
- `e2e/cashier-light-sidebar-contrast.spec.ts` espera `#online-orders-emergency-trigger` no contexto de uma lateral cuja versão atual não contém mais o controle; e o helper lê RGB do nó ignorando transparência. Atualizar somente com evidência do destino operante, não ressuscitar UI histórica.
