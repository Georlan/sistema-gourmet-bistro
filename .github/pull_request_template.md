## Problema e comportamento resultante

Descreva o efeito para quem usa o sistema.

## Validação e segurança operacional

- Evidência antes/depois e testes executados no SHA final:
- Fluxos/consumidores afetados e compatibilidade com versões instaladas:
- Para eficiência/refatoração: comportamento preservado, simulação além dos TTLs e recuperação de falhas (ou justificar não aplicável):
- Publicação: reversão, risco de fila acumulada/duplicação e verificação de runtime (ou não aplicável):
- ID 6: confirmar que não houve testes ou alterações operacionais fora do escopo autorizado.

Healthcheck/HTTP 200 não substituem confirmação do fluxo. Separar implementado, testado, publicado, confirmado pelo agente/provedor e fisicamente verificado.

## Guia Vivo

- Se mudar a integração iFood/B7, atualize o trecho canônico de B7 no Guia Vivo neste PR. Registre o que mudou, a evidência (SHA/teste/Portal) e a próxima pendência; não marque operação real como homologada só porque o código foi integrado.
