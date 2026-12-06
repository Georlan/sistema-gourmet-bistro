# KÔMA | Última rodada corretiva e regressão final

**Recomendação:** encerrar a rodada de software após os gates e a validação de publicação abaixo. Manter a homologação de campo em trilha separada; não liberar a Etapa 6 nem avançar RT02–RT05.

## A. Software e versões

- Main de referência inicial `df46f348` (#1745); main revalidada no início da rodada `046cfaed`. O Billing #1747 já estava na main e não foi integrado por esta rodada. As correções de #1739, #1740, #1741, #1743 e #1745 já tinham publicação Cloudflare Pages e [convergência comprovada](https://github.com/Georlan/sistema-gourmet-bistro/actions/runs/47712049799); os workflows reutilizaram o backend Railway naqueles cinco commits.
- **PDV, problema:** a lista filtrada montava os 320 cartões de uma vez, inclusive fora da tela. O perfil apontou script, layout e estilo após a resposta; também há variação de requisições. A API de catálogo devolveu os mesmos 320 produtos (~233 kB, 13 SELECTs em uma sonda PostgreSQL local); não se isolou o parsing no Galaxy nem se atribuiu toda a espera ao React.
- **Correção:** [#1748](https://github.com/Georlan/sistema-gourmet-bistro/pull/1748), candidata `0abaf72e`: 40 cartões no primeiro lote, com mais por rolagem ou botão; busca/categorias continuam sobre o catálogo completo. Sem virtualização, mudança de payload/SQL, polling, timer novo ou alteração na recuperação idempotente do #1745. Imagens já eram lazy; configurador monta sob demanda. Outros módulos não foram alterados sem gargalo equivalente comprovado.
- **Status do novo frontend:** `afeca7f` integrado após os gates obrigatórios; acompanhar o deploy pelo [PR #1748](https://github.com/Georlan/sistema-gourmet-bistro/pull/1748). Documentação e matriz: [#1746](https://github.com/Georlan/sistema-gourmet-bistro/pull/1746).

### Galaxy A17: A/B com 320 produtos idênticos

Builds Web comparáveis (base `046cfaed`, candidata `0abaf72e`), backend local congelado `df46f348`, PG17/RLS, Chrome por USB. Sete amostras alternadas por variante e condição; aquecimentos excluídos. Medianas:

| Medida | Base | Candidata |
|---|---:|---:|
| Cartões montados inicialmente | 320 | 40 |
| Nós DOM iniciais, cache desabilitado | 9.549 | 3.392 |
| Depois da resposta do catálogo, cache desabilitado | 1,28 s | 1,11 s |
| Depois da resposta, cache aquecido | 1,21 s | 0,46 s |
| Navegação até o primeiro cartão, cache desabilitado | 2,63 s | 2,73 s |
| Navegação até o primeiro cartão, cache aquecido | 2,53 s | 2,29 s |

A intervenção confirma que montar menos cartões reduz trabalho inicial e o intervalo pós-resposta. O tempo total melhorou a quente nesta amostra, **não melhorou a frio**. Não extrapolar para percentis, redes de campo ou todos os gargalos. A cauda variou; sem contagens de React Profiler de produção.

## B. Android físico e regressão

- Galaxy/Chrome na bancada: toque abriu o teclado (Android reportou input visível), cores clara e escura da candidata conferidas em 384×725 sem overflow lateral, busca chegou ao produto 320, e a sacola ficou intacta ao trocar de app, aba e forçar o fechamento do WebSocket. O socket reconectou sem recarregar a página. Fechamento do socket foi controlado, não queda da rede móvel.
- Candidata em Galaxy → KDS desktop: item achado fora do primeiro lote, um pedido sintético, preparo confirmado na mesma conta após o ACK (HTTP 200), sem pagamento ou duplicação. A primeira leitura anterior à confirmação ainda mostrava preparo em curso; não foi necessário reenviar.
- Candidata: red/green 2/2→4/4 da montagem; 1.579 unitários, 52 E2E (12 skips de viewport) e 2 de viewport aprovados; TypeScript, build e orçamento JS verificados. Suite de produto inclui pesquisa, scroll/teclado, categorias, seleção, sacola e pagamentos locais/fixtures.
- Base `046cfaed`: 51 SQLite e 19 PG17 aprovados; navegador amplo 197 aprovados, 22 skips e cinco falhas iniciais (dois casos de scroll legado, dois de sincronização da fixture KDS e um timeout de carregamento que não se repetiu em três tentativas). Reteste focal 20/20; Entregador offline com Service Worker no Chromium 3/3. Estoque, concorrência, faturamento, RBAC, Mesa/Balcão/Retirada/Delivery, Garçom/Caixa/KDS/Cardápio/Entregador e replay verificados nos recortes identificados, não como uma nova execução de cada jornada no Galaxy. Os resultados físicos anteriores de cancelamento, lote, revisão v1, Bluetooth e recebimento continuam válidos no escopo registrado.

## C. Estado dos 28 HF e limites externos

**11 aprovados em bancada:** HF01, HF02, HF03, HF05, HF06, HF09, HF17, HF18, HF19, HF21 e HF28. **17 pendentes/parciais:** HF04, HF07, HF08, HF10–HF16, HF20 e HF22–HF27. Nenhuma reprovação vigente classificada na matriz. HF16/22/26 ganharam evidência, mas não fecham campo.

Permanecem separados: PWA instalada e retorno após bloqueio de tela no Galaxy, uso humano com uma mão, condições reais de rede móvel e virada de turno, hardware Windows/Print oficial/SmartPOS, iOS e gateway/extrato. O ensaio do Service Worker em Chromium não homologa a PWA instalada no Galaxy. Não houve cobrança real, carga em produção, alteração no ID 6 ou substituição do aplicativo operacional.

## D. Resíduos

RT02–RT05 (escala/conexões; SQL/turno/auth; índices/RLS; FinOps) permanecem separados, sem nova aprovação. A matriz no repositório é a referência canônica. Amostras instrumentadas e capturas estão na bancada reservada, não no repositório.
