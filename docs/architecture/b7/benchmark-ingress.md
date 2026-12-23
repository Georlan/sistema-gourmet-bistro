# B7 · Benchmark da recepção de eventos

Medições de 04/12/2026 em PostgreSQL 17.12 descartável, migrações até `20261204b7ifood1`, FORCE RLS e role com grants de `koma_app`, sem superuser ou BYPASSRLS. A bancada usou `IfoodEventIngress`, `IfoodAPI` e `httpx.MockTransport`. Três rodadas por etapa, com um pedido sintético de quatro envelopes por loja a cada rodada. O script verificou os IDs gravados por tenant e zero linhas visíveis sem escopo.

O tempo evento → ACK começa quando a rajada fica disponível no mock. Inclui polling, persistência e confirmação. O RTT externo foi zero. O `BenchSqlRecorder` do B11 adicionou o RTT simulado por statement e commit. Atraso de agendamento, KDS, processamento do pedido, despachos e impressão ficam fora da medição.

## Resultado com gravação em lote

| RTT DB | Lojas | Eventos únicos | Eventos/s | ACK p50 / p95 / p99 (ms) | Pico → fila final | CPU Python (ms) | RSS processo (MiB) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 ms | 1 | 12 | 1.428,02 | 1,73 / 4,76 / 4,76 | 4 → 0 | 6,14 | 88,52 |
| 0 ms | 10 | 120 | 2.697,66 | 7,58 / 14,57 / 16,46 | 40 → 0 | 34,56 | 88,77 |
| 0 ms | 25 | 300 | 2.091,27 | 25,21 / 45,50 / 47,41 | 100 → 0 | 113,61 | 88,90 |
| 0 ms | 50 | 600 | 2.235,75 | 45,23 / 85,03 / 88,93 | 200 → 0 | 191,64 | 89,40 |
| 0 ms | 100 | 1.200 | 2.581,86 | 78,56 / 159,52 / 178,16 | 400 → 0 | 344,66 | 90,02 |
| 25 ms | 1 | 12 | 49,27 | 79,56 / 83,89 / 83,89 | 4 → 0 | 12,41 | 88,68 |
| 25 ms | 10 | 120 | 49,50 | 444,64 / 811,71 / 815,12 | 40 → 0 | 78,41 | 88,80 |
| 25 ms | 25 | 300 | 50,30 | 1.024,52 / 1.925,59 / 2.005,53 | 100 → 0 | 201,64 | 88,93 |
| 25 ms | 50 | 600 | 49,44 | 2.066,29 / 3.882,04 / 4.048,76 | 200 → 0 | 424,45 | 89,18 |
| 25 ms | 100 | 1.200 | 50,07 | 4.056,35 / 7.629,26 / 7.941,98 | 400 → 0 | 794,28 | 89,68 |

Com 100 lojas e RTT de 25 ms, passar de inserts individuais (`044d2e25`) para lote por tenant reduziu o p95 de **15,16 s para 7,63 s** e elevou a vazão de **25,14 para 50,07 eventos/s**. Caíram de seis para três as operações de banco por pedido sintético, incluindo a configuração do escopo e o commit. O volume externo permaneceu em um token a frio por processo, três pollings por etapa e um ACK por tenant ativo por rodada. Houve zero duplicidades, rejeições e timeouts de pool nas rodadas nominais. O RSS é o máximo acumulado da execução Python.

Na recuperação de HTTP 503, 40 eventos voltaram no polling seguinte. O inbox reaproveitou quatro já persistidos, inseriu os 36 restantes e deixou a fila vazia. O retry induzido drenou a fila em 14,89 ms com RTT local e 790,37 ms com RTT de 25 ms. Antes do lote eram 43,77 ms e 1.654,73 ms, respectivamente. Backoff e execução periódica precisam ser medidos quando houver worker ativo.

A capacidade medida se limita à borda de ingestão sintética. O custo marginal em operações foi registrado pelo script. Consumo da infraestrutura de produção, perfil de carga real e cobrança efetiva do provedor são necessários para estimar custo monetário ou capacidade operacional.

## Agrupamento de ACK por ciclo de polling

A recepção mantém o commit separado por tenant. Até 20 tenants já persistidos compartilham o ACK, com limite de 2.000 eventos por chamada. Se uma gravação falha no meio do grupo, os eventos já gravados ficam na inbox e entram na deduplicação na próxima entrega. Grupos previamente confirmados seguem independentes.

Comparação em PostgreSQL 17.12 descartável com role sem superusuário ou `BYPASSRLS`, baseline `11d9d3eb`, duas rajadas por etapa e RTT simulado de 25 ms no banco e 20 ms no transporte do provedor. O volume foi de quatro eventos por loja por rajada.

| Lojas | POSTs de ACK por polling antes → depois | p50 antes → depois | p95 antes → depois |
|---:|---:|---:|---:|
| 1 | 1 → 1 | 0,13 → 0,13 s | 0,14 → 0,14 s |
| 10 | 10 → 1 | 0,57 → 0,83 s | 1,01 → 0,83 s |
| 25 | 25 → 2 | 1,31 → 1,60 s | 2,40 → 2,01 s |
| 50 | 50 → 3 | 2,56 → 3,20 s | 4,76 → 4,06 s |
| 100 | 100 → 5 | 5,00 → 4,75 s | 9,40 → 7,91 s |

No cenário de 100 lojas, a vazão subiu de 40,47 para 50,60 eventos/s. Em 10 lojas, as primeiras confirmações aguardaram os commits do grupo, o que elevou o p50. Após HTTP 503 no primeiro ACK, os 40 eventos já estavam no banco e foram deduplicados na segunda chamada. A recuperação drenou a fila externa em 815,36 ms, ante 1.008,10 ms no caso de ACK por tenant. A medição ainda termina no ACK.

## Reprodução

Rodar [`benchmark_b7_ingress.py`](../../../backend/scripts/benchmark_b7_ingress.py) a partir de `backend`, com dependências do KÔMA e `PYTHONPATH=.`. Definir `ENVIRONMENT=test`, `DATABASE_URL` da role de aplicação e `MIGRATION_DATABASE_URL` do setup. Usar o mesmo PostgreSQL 17 em loopback em ambos os DSNs, com banco descartável `b7_bench_*`. Aplicar `alembic upgrade head` e executar com `--db-rtt-ms 0` e `--db-rtt-ms 25`, em dois bancos vazios. `--provider-rtt-ms` controla a latência externa artificial.

Para reproduzir a comparação de ACK, use `--db-rtt-ms 25 --provider-rtt-ms 20 --waves 2` no baseline e no código com agrupamento, sempre em bancos descartáveis separados.
