# LOTOCE Quant Intelligence Engine — Plataforma

Backend + frontend para o jogo **LOTOCE (Loteria dos Sonhos Ceará)**, modalidades
**Milhar (4 dígitos)** e **Centena (3 últimos dígitos)**.

> **Honestidade matemática como regra do projeto.** Nenhum número é inventado,
> nenhuma métrica é fabricada, nenhuma previsão é apresentada sem backtest contra
> resultado real. Sorteios são eventos aleatórios — nada aqui garante ganhos.

## Fase 0: dados oficiais, auditoria, backup

- **Banco único** (PostgreSQL/Neon) com as **4 extrações oficiais**:
  MANHÃ (11h) · TARDE (14h) · **TARDE II (15h45)** · NOITE (19h).
- **Coleta da fonte oficial** `lotece.com.br/resultados` (HTML estático, 252 páginas
  de 05/01/2018 até hoje), com gravação em lote, idempotente e auditada.
- **Correções auditadas**: se a fonte mudar um número já gravado, o valor antigo e o
  novo ficam em `audit_events` (`CORRECTION`) — nunca sobrescreve em silêncio.
- **Dados rejeitados, não adivinhados**: blocos com data fora do intervalo conhecido
  (a própria fonte já publicou o typo `30/09/0206`) entram em `datasInvalidas`.
- **Importação manual (colagem) e Excel** com pré-visualização, revalidação no
  servidor e confirmação explícita. Sessões desconhecidas exigem decisão do usuário.
- **Backup** em JSON (`/api/backup` ou `npm run backup`).
- **Zero botões decorativos**: todo botão desta UI fala com um endpoint real.

### Duas grafias da Tarde II

O site oficial alterna entre `Extração Tarde II` e `Extração Tarde 2` em dias
diferentes (verificado na página 104: 22/04 usa "II", 23/04 usa "2"). O coletor
normaliza ambas para `TARDE_II`; qualquer outra variação é reportada como sessão
desconhecida em vez de convertida silenciosamente.

### Três eras de rótulo na fonte oficial

A varredura das 252 páginas mostrou que **o próprio site muda de formato ao
longo do histórico**. Isso não é detalhe: sem tratar, 2.943 de 7.534 blocos
(39%) ficariam de fora do banco.

| Era | Período | Rótulos | Sorteios/dia | Situação |
|---|---|---|---|---|
| **Moderna** | 15/07/2021 → hoje | `Extração Manhã/Tarde/Noite/Tarde II` (+ `da Manhã`, `xtração…`, `Tarde ll`) | 3–4 | ✅ mapeada (1.001 variantes de digitação) |
| **Ordinal** | 14/02/2019 → 14/07/2021 | `Primeira Extração` / `Segunda Extração` | **2** | ⏸ 1.375 blocos — **aguardando decisão** |
| **Horária** | 05/01/2018 → 05/02/2019 | `9:00` / `4:00` | **2** | ⏸ 566 blocos — **aguardando decisão** |

As eras antigas **não são convertidas por chute**: são 2 sorteios por dia e não
sabemos se correspondem a MANHÃ/TARDE/NOITE. O coletor as conta em
`sessoesDesconhecidas` e elas ficam de fora até haver uma decisão explícita.
`scripts/fronteirasEras.js` procura dias em que dois esquemas convivem na mesma
data — se os números coincidirem, o mapeamento vira evidência em vez de suposição.

### Lacunas reais (não preenchidas por invenção)

- **2020-04 e 2020-05**: a fonte não publica nada (a varredura não achou bloco algum).
- **2018-01 a 2018-04**: contagem muito baixa na própria fonte (12, 23, 50, 9 blocos/mês).
- **4 datas com typo de ano** na fonte (`30/09/0206`, `15/11/0222`, `06/09/0202`, `30/09/0206`)
  são rejeitadas e reportadas — nunca "consertadas" por chute.

### Eras antigas: como decidir

```bash
node --env-file=.env scripts/fronteirasEras.js   # busca dias com rótulos mistos
```

## Fase 4: análise, backtest e previsões congeladas

- **Módulos puros** em `lib/`: `serie.js` (série cronológica), `analise.js` (χ²,
  dígitos, soma, atrasos, centenas, repetição), `motores.js` (5 motores),
  `backtest.js` (walk-forward + estatística), `previsoes.js` (agenda e congelamento).
- **5 motores**: `frequencia`, `atraso`, `markov` (posicional, beam fixo 32),
  `combinado` (soma de posições/Borda) e `aleatorio` (baseline semeado — o
  padrão que todos precisam superar).
- **Backtest walk-forward incremental**: arrays tipados indexados por 0000–9999;
  5.083 cortes completos em ~4,5 s. A propriedade de prefixo garante que o
  backtest mede **exatamente** o mesmo motor que a UI usa.
- **Previsões congeladas antes do sorteio**: cada previsão é gravada em
  `prediction_runs` com hash dos dados; só é avaliada quando o resultado oficial
  chega. Sem olhar o futuro, sem remarcar previsão depois do sorteio.
- **Estatística honesta**: cada motor é comparado ao baseline aleatório com
  teste de duas proporções (p-valor) e IC95 de Wilson. Resultado real nos dados
  oficiais: χ²=1,017 (consistente com aleatório) e nenhum motor supera o
  baseline (p entre 0,61 e 0,92) — dito como está, sem embelezamento.
- **Agenda oficial**: seg–sáb, 11h · 14h · 15h45 · 19h (Brasília), sem domingo.

### Endpoints da Fase 4

| Método | Rota | O que faz |
|---|---|---|
| GET | `/api/analysis/summary` | resumo + χ², dígitos, soma, atrasos, centenas |
| POST | `/api/analysis/backtest` | roda walk-forward (`topK`, `janela`, `passo`, `persistir`) |
| GET | `/api/analysis/motores` | lista oficial dos motores |
| GET | `/api/predictions` | previsão congelada do próximo sorteio + histórico avaliado |
| POST | `/api/sync/auto` | coleta resultados da fonte em segundo plano (throttle 30 min) e reavalia previsões |

### Correção de paginação da fonte (21/11/2026)

A fonte mudou o índice do parâmetro `pg` (de 1-indexada para 0-indexada). Quem
pedia `pg=1..3` perdia os **30 blocos mais recentes** (~7,5 dias de defasagem
permanente). `lib/fonteOficial.js` agora **detecta** o esquema comparando a
página sem parâmetros (sempre a mais recente) com `pg=1` e resolve um offset
cacheado — funciona nos dois esquemas, com teste de regressão em
`test/paginacao.test.js`.

## Fase 5: Laboratório de IA Experimental + Monte Carlo de Banca

Duas ferramentas que respondem perguntas diferentes — nenhuma delas "prevê
número" (regra do projeto: nada de promessa de acerto em loteria).

### Laboratório de IA (`lib/ia.js`)

Treina **modelos de verdade** em JS puro (sem dependências): regressão
logística (softmax) e MLP de 1 hidden layer (tanh), ambos com backprop +
Adam e semente reproduzível, sobre **111 features** de histórico por posição
(frequências em janelas 30/100/300, atraso, transições, sessão/dia da semana
— agenda conhecida antecipadamente, sem vazamento).

Protocolo **walk-forward por blocos** (anti-vazamento com teste automatizado):
cada bloco de teste é prevido por modelos treinados **exclusivamente** com
sorteios anteriores ao bloco. Cada modelo é comparado contra o **baseline
aleatório semeado** com IC95 (Wilson) e p-valor (duas proporções) — e o
relatório publica **o veredito que sair**, mesmo que a IA perca. A hipótese
dos dados (χ² p=0,094 = ruído uniforme) é de empate; se um dia aparecer
p<0,05, isso é suspeita de enviesamento da fonte para investigar, não mágica.

- `POST /api/ia/treinar` — dispara o treino em background (progresso via status)
- `GET /api/ia/status` — progresso + último relatório (persistido em `backtest_runs`, sobrevive a cold start)
- Perda de treino é reportada **junto** com a taxa futura: perda baixa com
  taxa empilhada = overfitting no passado (é o esperado quando não há padrão).

### Monte Carlo de Banca (`lib/montecarlo.js`)

Gestão de risco estilo *advantage player*: com probabilidade real de acerto,
prêmio e banca informados, simula milhares de carreiras e mostra **EV por
sorteio**, probabilidade de lucro/meta/stop-loss, distribuição da banca final
e a fração **Kelly** (fórmula verificada por teste: só recomenda apostar quando
o EV é positivo). Semente fixa = mesma simulação sempre reproduzível.

- `POST /api/montecarlo` — simulação síncrona (≤1s) com validação de parâmetros

### Endpoints da Fase 5

| Método | Rota | O que faz |
|---|---|---|
| POST | `/api/ia/treinar` | treina logística + MLP walk-forward em background |
| GET | `/api/ia/status` | progresso do treino + último relatório honesto |
| POST | `/api/montecarlo` | simula carreiras de banca (Kelly, EV, meta, stop-loss) |

## Rodando

```bash
npm install
cp .env.example .env          # cole o DATABASE_URL do Neon/Supabase
npm run migrate               # aplica schema.sql (idempotente)
npm test                      # 65 testes (parser, coletor, motores, backtest, paginação, IA, Monte Carlo)
npm start                     # servidor em http://localhost:3000
npm run backtest -- 10 500 1  # backtest walk-forward via CLI (topK janela passo)
```

### Ingestão do histórico oficial

```bash
npm run sync -- --de 1 --ate 10   # páginas recentes
npm run sync -- --tudo            # histórico completo (~12 min, com pausa entre páginas)
npm run backup                    # exporta JSON para backups/
```

Também existe o botão **Sincronizar** na interface (a página 1 cobre ~7,5 dias).

## Deploy no Render

O `render.yaml` define um **Web Service** (não Static Site — há backend):

1. Push deste repositório para o GitHub.
2. Render → **New → Web Service** → apontar para o repositório (Render detecta o `render.yaml`).
3. No painel do serviço, adicionar a env var **`DATABASE_URL`** com a connection string
   do Neon/Supabase (não versionar).
4. `buildCommand: npm install` · `startCommand: npm run start:prod` · health check `/api/health`.

Após o deploy, rodar `npm run migrate` uma vez (localmente ou via Render Shell).

## Estrutura

```
server.js                  Express: endpoints reais (import, sync, analysis, backtest, predictions, audit, backup)
schema.sql                 PostgreSQL: sessions_config, draws, draw_results, prediction_runs, backtest_runs…
parser/textParser.js       Parser estrito de colagem (preserva zero à esquerda)
lib/fonteOficial.js        Fetch + parse do HTML oficial (cheerio + fallback regex, offset de pg detectado)
lib/syncOficial.js         Sincronização em lote, idempotente, com auditoria
lib/serie.js               Série cronológica para os motores
lib/analise.js             χ², dígitos, soma, atrasos, centenas, repetição
lib/motores.js             5 motores (frequência, atraso, markov, combinado, aleatório)
lib/backtest.js            Walk-forward, Wilson, teste de duas proporções, cache
lib/previsoes.js           Agenda oficial, congelamento e avaliação de previsões
lib/ia.js                  Lab de IA: features, logística/MLP (Adam), walk-forward por blocos
lib/montecarlo.js          Monte Carlo de banca: Kelly, EV, meta/stop-loss, semente fixa
scripts/migrate.js         Aplica o schema
scripts/syncOficial.js     Backfill do histórico oficial
scripts/backtestCli.js     Backtest via linha de comando
scripts/backup.js          Exporta JSON
test/fase0.test.js         19 testes (parser, sessões, coletor com fixture real)
test/fase4.test.js         22 testes (motores, backtest, previsões, anti-vazamento temporal)
test/paginacao.test.js      9 testes (detecção de índice da fonte)
test/ia.test.js            15 testes (anti-vazamento das features, sanidade dos modelos, walk-forward, Monte Carlo/Kelly)
test/fixtures/…            Página 104 real da fonte oficial
public/index.html          UI: Dashboard, Previsões, Laboratório, IA & Monte Carlo, Sincronizar, Histórico, Auditoria, Roadmap
render.yaml                Deploy gratuito no Render
```

## O que NÃO está aqui (ainda)

ML e Monte Carlo **existem** (Fase 5) — mas como instrumentos de medição, não
como promessa: o Laboratório de IA publica o veredito contra o baseline
aleatório (nos dados atuais: esperado empate, χ² p=0,094) e o Monte Carlo
mostra o EV em reais (que, com os parâmetros reais, é o que é — nenhuma
simulação transforma EV negativo em lucro). Continuam pendentes: **Bayes**
(só com benchmark real) e a decisão humana sobre as **eras antigas**
(1.941 blocos de 2018–2021 aguardando mapeamento de sessão — ver
`scripts/fronteirasEras.js`).
