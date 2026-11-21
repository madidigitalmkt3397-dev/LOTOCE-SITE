// =====================================================================
// BACKTEST WALK-FORWARD — mede cada motor contra o baseline aleatório
// =====================================================================
// O desenho é o de uma validação honesta:
//  1. Percorre a série na ordem cronológica. No sorteio i, o estado só
//     contém os sorteios 0..i-1 (SEM VAZAMENTO DE FUTURO — teste de
//     regressão cobre isso).
//  2. Cada motor prevê o topK para o sorteio i.
//  3. Mede: o 1º prêmio entrou? algum dos 10 prêmios entrou?
//  4. Repete para todos os sorteios elegíveis (aquecimento = janela).
//  5. Compara as taxas do motor com as do motor `aleatorio` (mesmo nº de
//     avaliações) via teste de duas proporções, e com o valor teórico.
//
// O resultado é o que a UI mostra: taxa observada, intervalo de
// confiança de 95% (Wilson), lift e p-valor. Se nenhum motor bate o
// aleatório com significância, é EXATAMENTE isso que é reportado.
// =====================================================================

const { novoEstado, MOTORES, preverFrequencia, preverAtraso, preverMarkov,
        preverAleatorio, combinarListas, tamanhoListaCombinada } = require('./motores');

// ---------------------------------------------------------------------
// Intervalo de confiança de 95% (Wilson) para uma proporção
// ---------------------------------------------------------------------
function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n;
  const z2 = z * z;
  const centro = (p + z2 / (2 * n)) / (1 + z2 / n);
  const margem = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, centro - margem), Math.min(1, centro + margem)];
}

// ---------------------------------------------------------------------
// Teste de duas proporções (z com proporção agrupada)
// ---------------------------------------------------------------------
function testeDuasProporcoes(k1, n1, k2, n2) {
  if (!n1 || !n2) return { z: null, pValor: null };
  const p1 = k1 / n1, p2 = k2 / n2;
  const p = (k1 + k2) / (n1 + n2);
  const erro = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (erro === 0) return { z: 0, pValor: 1 };
  const z = (p1 - p2) / erro;
  return { z, pValor: 2 * (1 - normalCdf(Math.abs(z))) };
}

// CDF da normal padrão (Abramowitz & Stegun 7.1.26)
function normalCdf(z) {
  const s = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + s * y);
}

// ---------------------------------------------------------------------
// Valor teórico do baseline: escolher topK milhares distintos de um
// universo de 10.000 e ter ao menos 1 acerto entre os 10 prêmios.
//   P = 1 - prod_{i=0..k-1} (9990-i)/(10000-i)
// ---------------------------------------------------------------------
function esperadoTeorico(topK) {
  let pNenhum = 1;
  for (let i = 0; i < topK; i++) pNenhum *= (10000 - 10 - i) / (10000 - i);
  return {
    algumPremio: 1 - pNenhum,
    primeiroPremio: topK / 10000,
    mediaAcertos: (topK * 10) / 10000
  };
}

// ---------------------------------------------------------------------
// Walk-forward
// ---------------------------------------------------------------------
function rodarBacktest(serie, {
  topK = 10,
  janela = 500,
  passo = 1,
  ultimos = null,
  semente = 42,
  observador = null // opcional: (indice, previstosPorMotor) — usado em testes
} = {}) {
  const n = serie.length;
  if (n < 10) return { erro: 'Série pequena demais para backtest (mínimo 10 sorteios).', nAvaliacoes: 0 };

  const inicio = Math.min(janela, n - 1); // aquecimento: janela sorteios conhecidos
  const indices = [];
  for (let i = inicio; i < n; i++) if ((i - inicio) % passo === 0) indices.push(i);
  const usados = ultimos && ultimos > 0 ? indices.slice(-ultimos) : indices;
  if (!usados.length) return { erro: 'Nenhum sorteio elegível para avaliação.', nAvaliacoes: 0 };

  const stats = new Map();
  MOTORES.forEach(m => stats.set(m.id, {
    n: 0, acertos1o: 0, acertosAlgum: 0, somaAcertos: 0, tamTotal: 0
  }));

  const estado = novoEstado({ janela });
  let conhecido = 0; // quantos sorteios o estado já conhece

  for (const i of usados) {
    while (conhecido < i) { estado.adicionar(serie[conhecido]); conhecido++; }
    // estado conhece exatamente 0..i-1 => previsão para o sorteio i

    const alvo = serie[i];
    const alvoSet = new Set(alvo.nums);
    const premio1 = alvo.nums[0];

    // Cada lista é calculada UMA vez por corte e reutilizada: os rankings
    // têm a propriedade de prefixo (topK de uma lista maior começa igual),
    // então medir o topo-K de uma lista maior é medir o motor de verdade.
    const nLista = tamanhoListaCombinada(topK);
    const listaFreq = preverFrequencia(estado, { topK: nLista });
    const listaAtraso = preverAtraso(estado, { topK: nLista });
    const listaMarkov = preverMarkov(estado, { topK: nLista });
    const previstosPorMotor = {
      frequencia: listaFreq.slice(0, topK),
      atraso: listaAtraso.slice(0, topK),
      markov: listaMarkov.slice(0, topK),
      combinado: combinarListas([listaFreq, listaAtraso, listaMarkov], topK),
      aleatorio: preverAleatorio(estado, { topK, semente: semente + i })
    };

    for (const motor of MOTORES) {
      const previstos = previstosPorMotor[motor.id];
      const set = new Set(previstos.map(p => p.numero));
      const st = stats.get(motor.id);
      st.n++;
      st.tamTotal += set.size;
      if (set.has(premio1)) st.acertos1o++;
      if (alvo.nums.some(x => set.has(x))) st.acertosAlgum++;
      for (const x of alvoSet) if (set.has(x)) st.somaAcertos++;
    }

    if (observador) observador(i, previstosPorMotor);
  }

  const teorico = esperadoTeorico(topK);
  const base = stats.get('aleatorio');
  const motores = MOTORES.map(m => {
    const st = stats.get(m.id);
    const taxa1o = st.acertos1o / st.n;
    const taxaAlgum = st.acertosAlgum / st.n;
    const teste = testeDuasProporcoes(st.acertosAlgum, st.n, base.acertosAlgum, base.n);
    const lift = base.acertosAlgum > 0 ? taxaAlgum / (base.acertosAlgum / base.n) : null;
    let veredito;
    if (m.id === 'aleatorio') veredito = 'BASELINE';
    else if (teste.pValor == null) veredito = 'SEM_DADOS';
    else if (teste.pValor >= 0.05) veredito = 'SEM_DIFERENCA_SIGNIFICATIVA';
    else if (lift != null && lift > 1) veredito = 'SUPERA_ALEATORIO_95';
    else veredito = 'PIOR_QUE_ALEATORIO_95';

    return {
      id: m.id,
      nome: m.nome,
      desc: m.desc,
      n: st.n,
      acertos1o: st.acertos1o,
      taxa1o,
      ic1o: wilson(st.acertos1o, st.n),
      acertosAlgum: st.acertosAlgum,
      taxaAlgum,
      icAlgum: wilson(st.acertosAlgum, st.n),
      mediaAcertosPorPrevisao: st.somaAcertos / st.n,
      tamMedioPrevisao: st.tamTotal / st.n,
      comparacaoAoAleatorio: {
        taxaAleatorio: base.n ? base.acertosAlgum / base.n : null,
        lift,
        pValor: teste.pValor,
        z: teste.z,
        veredito
      }
    };
  });

  return {
    config: { topK, janela, passo, ultimos, semente, aquecimento: inicio },
    periodo: { de: serie[usados[0]].data, ate: serie[usados[usados.length - 1]].data },
    nAvaliacoes: usados.length,
    totalSorteios: n,
    esperadoTeorico: teorico,
    motores,
    executadoEm: new Date().toISOString()
  };
}

// ---------------------------------------------------------------------
// Cache (a UI chama o backtest padrão em toda abertura; invalida quando
// a série muda — chave inclui tamanho + último id da série).
// ---------------------------------------------------------------------
const cache = new Map();

function rodarBacktestComCache(serie, params = {}) {
  const ultimoId = serie.length ? serie[serie.length - 1].id : 0;
  const chave = JSON.stringify({ ...params, n: serie.length, ultimoId });
  if (cache.has(chave)) return cache.get(chave);
  const r = rodarBacktest(serie, params);
  cache.set(chave, r);
  if (cache.size > 4) cache.delete(cache.keys().next().value);
  return r;
}

module.exports = { rodarBacktest, rodarBacktestComCache, wilson, testeDuasProporcoes, esperadoTeorico, normalCdf };
