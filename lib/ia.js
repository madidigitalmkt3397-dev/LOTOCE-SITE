// =====================================================================
// LABORATÓRIO DE IA EXPERIMENTAL — modelos de verdade, medição honesta
// =====================================================================
// Objetivo declarado: TESTAR se aprendizado de máquina encontra padrão em
// dados de loteria. A hipótese (e o que os dados já dizem: χ² p=0,094) é
// que NÃO existe padrão — logo os modelos devem empatar com o aleatório.
// O laboratório existe para provar isso com número, não para prometer
// vitória. Se algum dia um modelo vencer o baseline com p<0,05, isso é
// descoberta (suspeita de enviesamento da fonte), não mágica.
//
// Protocolo (o mesmo rigor do backtest dos motores clássicos):
//   - walk-forward por blocos: cada modelo é treinado SÓ com sorteios
//     anteriores ao bloco que vai prever (sem olhar o futuro);
//   - janela de treino deslizante (maxTreino) para o treino não ficar caro;
//   - comparação obrigatória contra baseline aleatório semeado, com
//     IC95 (Wilson) e teste de duas proporções (p-valor);
//   - features só usam histórico < t. Sorteio-alvo é conhecido com
//     antecedência (sessão/dia da semana fazem parte da agenda oficial).
//
// Modelos (JS puro, sem dependências): regressão logística (softmax) e
// MLP de 1 hidden layer (tanh) — ambos com Adam e semente reproduzível.
// =====================================================================

const { wilson, testeDuasProporcoes, esperadoTeorico } = require('./backtest.js');
const { mulberry32 } = require('./montecarlo.js');

const SESSOES = ['MANHA', 'TARDE', 'TARDE_II', 'NOITE'];
const ATRASO_MAX = 300;

// Layout do vetor de features (F = 111):
//   [0..29]   frequência do dígito na posição p (janelas 30/100/300)
//   [30..39]  atraso do dígito na posição p (cap 300, normalizado)
//   [40..49]  transição d_anterior→dígito na posição p (janela 300)
//   [50..59]  frequência global do dígito (todas as posições, janela 100)
//   [60..99]  4 dígitos do sorteio anterior (one-hot 4×10)
//   [100..103]sessão do alvo (one-hot; agenda conhecida — sem vazamento)
//   [104..110]dia da semana do alvo (one-hot; agenda conhecida — sem vazamento)
const F = 111;
const K = 10; // dígitos 0..9

// ---------------------------------------------------------------------
// Features — sempre com histórico ESTRITAMENTE anterior a t
// ---------------------------------------------------------------------
function digitoSorteio(sorteio) {
  const s = (sorteio && sorteio.nums && sorteio.nums[0]) || '0000'; // 1º prêmio
  return [+s[0] || 0, +s[1] || 0, +s[2] || 0, +s[3] || 0];
}

function gerarFeatures(serie) {
  const n = serie.length;
  const feat = [
    new Float32Array(n * F), new Float32Array(n * F),
    new Float32Array(n * F), new Float32Array(n * F)
  ];
  const rot = new Int32Array(n * 4);

  // buffers reutilizados (limpos a cada uso)
  const f30 = new Int16Array(10), f100 = new Int16Array(10), f300 = new Int16Array(10);
  const cnt = new Int16Array(10), gcnt = new Int16Array(10);

  for (let t = 0; t < n; t++) {
    const dig = digitoSorteio(serie[t]);
    rot[t * 4] = dig[0]; rot[t * 4 + 1] = dig[1]; rot[t * 4 + 2] = dig[2]; rot[t * 4 + 3] = dig[3];

    const alvo = serie[t];
    const prev = t > 0 ? serie[t - 1] : null;
    const prevDig = prev ? digitoSorteio(prev) : null;

    // sessão e dia (conhecidos antes do sorteio: agenda oficial)
    const sess = SESSOES.indexOf(alvo.sessao);
    const dow = alvo.dt ? new Date(alvo.dt).getUTCDay() : 0;

    for (let p = 0; p < 4; p++) {
      const x = feat[p];
      const base = t * F;

      // frequências por janela (somente índices < t)
      f30.fill(0); f100.fill(0); f300.fill(0);
      let w30 = 0, w100 = 0, w300 = 0;
      const ini30 = Math.max(0, t - 30), ini100 = Math.max(0, t - 100), ini300 = Math.max(0, t - 300);
      for (let i = ini300; i < t; i++) {
        const d = rot[i * 4 + p];
        f300[d]++;
        if (i >= ini100) { f100[d]++; w100++; }
        if (i >= ini30) { f30[d]++; w30++; }
        w300++;
      }
      for (let d = 0; d < 10; d++) {
        x[base + d] = w30 ? f30[d] / w30 : 0;
        x[base + 10 + d] = w100 ? f100[d] / w100 : 0;
        x[base + 20 + d] = w300 ? f300[d] / w300 : 0;
      }

      // atraso: quantos sorteios desde a última saída do dígito na posição
      for (let d = 0; d < 10; d++) x[base + 30 + d] = 0;
      for (let i = t - 1, atr = 1; i >= 0 && atr <= ATRASO_MAX; i--, atr++) {
        const d = rot[i * 4 + p];
        if (x[base + 30 + d] === 0) x[base + 30 + d] = atr / ATRASO_MAX;
      }
      for (let d = 0; d < 10; d++) if (x[base + 30 + d] === 0) x[base + 30 + d] = 1; // nunca saiu

      // transição do dígito anterior (posição p) → dígito (janela 300)
      cnt.fill(0);
      if (prevDig) {
        const ant = prevDig[p];
        let tot = 0;
        for (let i = Math.max(1, t - 300); i < t; i++) {
          if (rot[(i - 1) * 4 + p] === ant) { cnt[rot[i * 4 + p]]++; tot++; }
        }
        if (tot) for (let d = 0; d < 10; d++) x[base + 40 + d] = cnt[d] / tot;
        else for (let d = 0; d < 10; d++) x[base + 40 + d] = 0;
      } else {
        for (let d = 0; d < 10; d++) x[base + 40 + d] = 0;
      }

      // frequência global (todas as posições, janela 100)
      gcnt.fill(0);
      let gtot = 0;
      for (let i = Math.max(0, t - 100); i < t; i++) {
        gcnt[rot[i * 4]]++; gcnt[rot[i * 4 + 1]]++; gcnt[rot[i * 4 + 2]]++; gcnt[rot[i * 4 + 3]]++;
        gtot += 4;
      }
      for (let d = 0; d < 10; d++) x[base + 50 + d] = gtot ? gcnt[d] / gtot : 0;

      // sorteio anterior one-hot (4×10)
      for (let i = 0; i < 40; i++) x[base + 60 + i] = 0;
      if (prevDig) for (let i = 0; i < 4; i++) x[base + 60 + i * 10 + prevDig[i]] = 1;

      // sessão e dia da semana
      for (let i = 0; i < 4; i++) x[base + 100 + i] = i === sess ? 1 : 0;
      for (let i = 0; i < 7; i++) x[base + 104 + i] = i === dow ? 1 : 0;
    }
  }
  return { feat, rot, F };
}

// ---------------------------------------------------------------------
// Utilidades numéricas
// ---------------------------------------------------------------------
function softmax(z, out) {
  let max = -Infinity;
  for (let k = 0; k < K; k++) if (z[k] > max) max = z[k];
  let soma = 0;
  for (let k = 0; k < K; k++) { z[k] = Math.exp(z[k] - max); soma += z[k]; }
  for (let k = 0; k < K; k++) out[k] = z[k] / soma;
  return out;
}

// ---------------------------------------------------------------------
// MODELO 1 — Regressão logística (softmax) por posição
// ---------------------------------------------------------------------
function novoLogistica(f, k, semente) {
  const rng = mulberry32(semente);
  const lim = Math.sqrt(6 / (f + k));
  const W = new Float32Array(k * f);
  for (let i = 0; i < W.length; i++) W[i] = (rng() * 2 - 1) * lim;
  return { tipo: 'logistica', f, k, W, b: new Float32Array(k) };
}

function probsLogistica(m, x, out) {
  const z = new Float32Array(m.k);
  for (let kk = 0; kk < m.k; kk++) {
    let s = m.b[kk];
    const off = kk * m.f;
    for (let i = 0; i < m.f; i++) s += m.W[off + i] * x[i];
    z[kk] = s;
  }
  return softmax(z, out);
}

// ---------------------------------------------------------------------
// MODELO 2 — MLP (1 hidden, tanh) por posição
// ---------------------------------------------------------------------
function novoMLP(f, h, k, semente) {
  const rng = mulberry32(semente);
  const W1 = new Float32Array(f * h);
  const esc1 = Math.sqrt(2 / f);
  for (let i = 0; i < W1.length; i++) W1[i] = (rng() * 2 - 1) * esc1;
  const W2 = new Float32Array(h * k);
  const esc2 = Math.sqrt(1 / h);
  for (let i = 0; i < W2.length; i++) W2[i] = (rng() * 2 - 1) * esc2;
  return { tipo: 'mlp', f, h, k, W1, b1: new Float32Array(h), W2, b2: new Float32Array(k) };
}

function probsMLP(m, x, out) {
  const h = new Float32Array(m.h);
  for (let j = 0; j < m.h; j++) {
    let s = m.b1[j];
    const off = j * m.f;
    for (let i = 0; i < m.f; i++) s += m.W1[off + i] * x[i];
    h[j] = Math.tanh(s);
  }
  const z = new Float32Array(m.k);
  for (let kk = 0; kk < m.k; kk++) {
    let s = m.b2[kk];
    const off = kk * m.h;
    for (let j = 0; j < m.h; j++) s += m.W2[off + j] * h[j];
    z[kk] = s;
  }
  return softmax(z, out);
}

// ---------------------------------------------------------------------
// Adam — passo por grupo de parâmetros (view compartilha o buffer)
// ---------------------------------------------------------------------
function adamPasso(w, g, mw, vw, t, lr, l2) {
  const b1 = 0.9, b2 = 0.999, eps = 1e-8;
  const c1 = 1 - Math.pow(b1, t), c2 = 1 - Math.pow(b2, t);
  for (let i = 0; i < w.length; i++) {
    const gi = g[i] + l2 * w[i];
    mw[i] = b1 * mw[i] + (1 - b1) * gi;
    vw[i] = b2 * vw[i] + (1 - b2) * gi * gi;
    w[i] -= lr * (mw[i] / c1) / (Math.sqrt(vw[i] / c2) + eps);
  }
}

// ---------------------------------------------------------------------
// Treino (Adam, lote, semente reproduzível). X: Float32Array(n·f),
// Y: Int32Array(n). Devolve a entropia cruzada média do último epoch.
// ---------------------------------------------------------------------
function treinarPosicao(m, X, Y, { epocas, lr = 0.01, l2 = 1e-4, lote = 64, semente = 7, aoEpocho = null } = {}) {
  const n = Y.length;
  if (!n) return { perdaFinal: null, epocas: 0 };
  const f = m.f, k = m.k;
  const ehMlp = m.tipo === 'mlp';
  const nW1 = ehMlp ? f * m.h : k * f;
  const nW2 = ehMlp ? m.h * k : 0;
  const nB1 = ehMlp ? m.h : k;
  const nB2 = ehMlp ? m.k : 0;

  const gW = new Float32Array(nW1 + nW2);
  const mW = new Float32Array(nW1 + nW2);
  const vW = new Float32Array(nW1 + nW2);
  const gb = new Float32Array(nB1 + nB2);
  const mb = new Float32Array(nB1 + nB2);
  const vb = new Float32Array(nB1 + nB2);

  const rng = mulberry32(semente);
  const idx = new Int32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;

  const z = new Float32Array(k), p = new Float32Array(k);
  const dh = ehMlp ? new Float32Array(m.h) : null;
  const dz = ehMlp ? new Float32Array(k) : null;
  const dH = ehMlp ? new Float32Array(m.h) : null;
  let perdaFinal = 0, passoAdam = 0;

  const aplicarPasso = () => {
    passoAdam++;
    if (ehMlp) {
      adamPasso(m.W1, gW.subarray(0, nW1), mW.subarray(0, nW1), vW.subarray(0, nW1), passoAdam, lr, l2);
      adamPasso(m.b1, gb.subarray(0, nB1), mb.subarray(0, nB1), vb.subarray(0, nB1), passoAdam, lr, l2);
      adamPasso(m.W2, gW.subarray(nW1), mW.subarray(nW1), vW.subarray(nW1), passoAdam, lr, l2);
      adamPasso(m.b2, gb.subarray(nB1), mb.subarray(nB1), vb.subarray(nB1), passoAdam, lr, l2);
    } else {
      adamPasso(m.W, gW, mW, vW, passoAdam, lr, l2);
      adamPasso(m.b, gb, mb, vb, passoAdam, lr, l2);
    }
    gW.fill(0); gb.fill(0);
  };

  for (let ep = 0; ep < epocas; ep++) {
    // embaralhamento (Fisher-Yates com a semente do treino)
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
    }
    let somaPerda = 0;

    for (let s = 0; s < n; s++) {
      const i = idx[s];
      const x = X.subarray(i * f, i * f + f);
      const y = Y[i];

      if (!ehMlp) {
        for (let kk = 0; kk < k; kk++) {
          let acc = m.b[kk];
          const off = kk * f;
          for (let j = 0; j < f; j++) acc += m.W[off + j] * x[j];
          z[kk] = acc;
        }
        softmax(z, p);
        somaPerda += -Math.log(Math.max(p[y], 1e-12));
        for (let kk = 0; kk < k; kk++) {
          const g = (p[kk] - (kk === y ? 1 : 0)) / lote;
          gb[kk] += g;
          const off = kk * f;
          for (let j = 0; j < f; j++) gW[off + j] += g * x[j];
        }
      } else {
        // forward
        for (let j = 0; j < m.h; j++) {
          let acc = m.b1[j];
          const off = j * f;
          for (let i2 = 0; i2 < f; i2++) acc += m.W1[off + i2] * x[i2];
          dh[j] = Math.tanh(acc);
        }
        for (let kk = 0; kk < k; kk++) {
          let acc = m.b2[kk];
          const off = kk * m.h;
          for (let j = 0; j < m.h; j++) acc += m.W2[off + j] * dh[j];
          z[kk] = acc;
        }
        softmax(z, p);
        somaPerda += -Math.log(Math.max(p[y], 1e-12));
        // backward
        for (let kk = 0; kk < k; kk++) dz[kk] = (p[kk] - (kk === y ? 1 : 0)) / lote;
        for (let j = 0; j < m.h; j++) {
          let acc = 0;
          for (let kk = 0; kk < k; kk++) acc += dz[kk] * m.W2[kk * m.h + j];
          dH[j] = acc * (1 - dh[j] * dh[j]);
        }
        for (let kk = 0; kk < k; kk++) {
          gb[nB1 + kk] += dz[kk];
          const off = kk * m.h;
          for (let j = 0; j < m.h; j++) gW[nW1 + off + j] += dz[kk] * dh[j];
        }
        for (let j = 0; j < m.h; j++) {
          gb[j] += dH[j];
          const off = j * f;
          for (let i2 = 0; i2 < f; i2++) gW[off + i2] += dH[j] * x[i2];
        }
      }

      if ((s + 1) % lote === 0 || s === n - 1) aplicarPasso();
    }
    perdaFinal = somaPerda / n;
    if (aoEpocho) aoEpocho(ep, perdaFinal);
  }
  return { perdaFinal, epocas };
}

// ---------------------------------------------------------------------
// Top-K a partir das probabilidades por posição: pontua os 10.000
// milhares por P(d0)·P(d1)·P(d2)·P(d3) e pega os K maiores (empate
// determinístico: menor índice vence).
// ---------------------------------------------------------------------
function preverTopK(probsPorPosicao, topK = 10) {
  const scores = new Float64Array(10000);
  const [pa, pb, pc, pd] = probsPorPosicao;
  for (let a = 0; a < 10; a++) {
    const va = Math.max(pa[a], 1e-12);
    for (let b = 0; b < 10; b++) {
      const vb2 = va * Math.max(pb[b], 1e-12);
      for (let c = 0; c < 10; c++) {
        const vc = vb2 * Math.max(pc[c], 1e-12);
        const off = (a * 1000) + (b * 100) + (c * 10);
        for (let d = 0; d < 10; d++) scores[off + d] = vc * Math.max(pd[d], 1e-12);
      }
    }
  }
  const escolhidos = [];
  const usado = new Uint8Array(10000);
  for (let q = 0; q < topK; q++) {
    let melhor = -1, melhorV = -Infinity;
    for (let i = 0; i < 10000; i++) {
      if (!usado[i] && scores[i] > melhorV) { melhorV = scores[i]; melhor = i; }
    }
    usado[melhor] = 1;
    escolhidos.push(String(melhor).padStart(4, '0'));
  }
  return escolhidos;
}

// ---------------------------------------------------------------------
// Walk-forward por blocos + comparação com o baseline aleatório.
// Assíncrona de propósito: devolve o event loop entre treinos/avaliações
// para o servidor continuar respondendo (status de progresso) durante o
// treino — que pode levar minutos em série real.
// ---------------------------------------------------------------------
async function avaliarIA(serie, {
  topK = 10,
  minTreino = 1500,
  blocos = 3,
  maxTreino = 3000,
  epocasLogistica = 80,
  epocasMlp = 50,
  hidden = 24,
  semente = 42,
  aoProgresso = null
} = {}) {
  const n = serie.length;
  if (n < minTreino + 200) {
    return { erro: `Série pequena demais para o laboratório (mínimo ${minTreino + 200} sorteios; tem ${n}).`, nAvaliacoes: 0 };
  }

  const t0 = Date.now();
  const ceder = () => new Promise(r => setImmediate(r)); // devolve o event loop
  if (aoProgresso) aoProgresso('features', 0);
  const { feat, rot } = gerarFeatures(serie);
  await ceder();
  if (aoProgresso) aoProgresso('treino', 0);

  const inicioTeste = minTreino;
  const tamBloco = Math.ceil((n - inicioTeste) / blocos);
  const stats = new Map();
  const modelosIds = ['logistica', 'mlp'];
  modelosIds.forEach(id => stats.set(id, { n: 0, acertos1o: 0, acertosAlgum: 0, somaAcertos: 0 }));
  stats.set('aleatorio', { n: 0, acertos1o: 0, acertosAlgum: 0, somaAcertos: 0 });

  const detalheBlocos = [];
  const detalheTreinos = [];

  for (let b = 0; b < blocos; b++) {
    const de = inicioTeste + b * tamBloco;
    const ate = Math.min(n, de + tamBloco);
    if (de >= ate) continue;
    const treinoDe = Math.max(60, de - maxTreino);
    const treinoAte = de; // NUNCA inclui o bloco (nem o futuro)
    detalheBlocos.push({
      de, ate, treinoDe, treinoAte,
      dataDe: serie[de].data, dataAte: serie[ate - 1].data
    });

    // --- treino por modelo, por posição, apenas com t < treinoAte
    const treinados = { logistica: [], mlp: [] };
    const indicesTreino = [];
    for (let t = treinoDe; t < treinoAte; t++) indicesTreino.push(t);

    for (let mi = 0; mi < modelosIds.length; mi++) {
      const tipo = modelosIds[mi];
      for (let p = 0; p < 4; p++) {
        const X = new Float32Array(indicesTreino.length * F);
        const Y = new Int32Array(indicesTreino.length);
        for (let i = 0; i < indicesTreino.length; i++) {
          const t = indicesTreino[i];
          X.set(feat[p].subarray(t * F, t * F + F), i * F);
          Y[i] = rot[t * 4 + p];
        }
        const sementeModelo = semente + b * 101 + p * 13 + (tipo === 'mlp' ? 7777 : 0);
        const tTreino = Date.now();
        let modelo, res;
        if (tipo === 'logistica') {
          modelo = novoLogistica(F, K, sementeModelo);
          res = treinarPosicao(modelo, X, Y, { epocas: epocasLogistica, semente: sementeModelo + 1 });
        } else {
          modelo = novoMLP(F, hidden, K, sementeModelo);
          res = treinarPosicao(modelo, X, Y, { epocas: epocasMlp, lr: 0.008, semente: sementeModelo + 1 });
        }
        treinados[tipo].push(modelo);
        detalheTreinos.push({
          modelo: tipo, bloco: b, posicao: p, amostras: Y.length,
          epocas: res.epocas, perdaFinal: +res.perdaFinal.toFixed(4),
          perdaUniforme: +Math.log(10).toFixed(4), // entropia de um chute uniforme
          tempoMs: Date.now() - tTreino
        });
        await ceder(); // um treino por vez sem congelar o servidor
      }
      if (aoProgresso) {
        aoProgresso('treino', ((b * modelosIds.length + mi + 1) / (blocos * modelosIds.length)) * 0.7);
      }
    }

    // --- avaliação do bloco (previsão ANTES de ver o resultado)
    const probs = [
      new Float32Array(K), new Float32Array(K),
      new Float32Array(K), new Float32Array(K)
    ];
    for (let t = de; t < ate; t++) {
      const alvo = serie[t];
      const alvoSet = new Set(alvo.nums);
      const premio1 = alvo.nums[0];

      for (const tipo of modelosIds) {
        for (let p = 0; p < 4; p++) {
          const modelo = treinados[tipo][p];
          const x = feat[p].subarray(t * F, t * F + F);
          if (tipo === 'logistica') probsLogistica(modelo, x, probs[p]);
          else probsMLP(modelo, x, probs[p]);
        }
        const previstos = preverTopK(probs, topK);
        const set = new Set(previstos);
        const st = stats.get(tipo);
        st.n++;
        if (set.has(premio1)) st.acertos1o++;
        if (alvo.nums.some(x => set.has(x))) st.acertosAlgum++;
        for (const x of alvoSet) if (set.has(x)) st.somaAcertos++;
      }

      // baseline aleatório semeado por sorteio (mesmo protocolo dos motores)
      const rng = mulberry32(semente + t);
      const setAle = new Set();
      while (setAle.size < topK) setAle.add(String(Math.floor(rng() * 10000)).padStart(4, '0'));
      const stA = stats.get('aleatorio');
      stA.n++;
      if (setAle.has(premio1)) stA.acertos1o++;
      if (alvo.nums.some(x => setAle.has(x))) stA.acertosAlgum++;
      for (const x of alvoSet) if (setAle.has(x)) stA.somaAcertos++;

      if (aoProgresso && ((t - de) % 50 === 0)) {
        aoProgresso('avaliacao', 0.7 + ((b * tamBloco + (t - de)) / (n - inicioTeste)) * 0.3);
        await ceder();
      }
    }
  }

  const teorico = esperadoTeorico(topK);
  const base = stats.get('aleatorio');
  const nomes = {
    logistica: { nome: 'IA · Regressão Logística', desc: 'Softmax linear treinado por bloco (Adam).' },
    mlp: { nome: 'IA · Rede Neural (MLP)', desc: '1 hidden layer (tanh), backprop + Adam.' }
  };

  const resultados = modelosIds.map(id => {
    const st = stats.get(id);
    const taxa1o = st.n ? st.acertos1o / st.n : null;
    const taxaAlgum = st.n ? st.acertosAlgum / st.n : null;
    const teste = testeDuasProporcoes(st.acertosAlgum, st.n, base.acertosAlgum, base.n);
    const lift = base.n && base.acertosAlgum ? taxaAlgum / (base.acertosAlgum / base.n) : null;
    let veredito;
    if (!st.n || teste.pValor == null) veredito = 'SEM_DADOS';
    else if (teste.pValor >= 0.05) veredito = 'SEM_DIFERENCA_SIGNIFICATIVA';
    else if (lift != null && lift > 1) veredito = 'SUPERA_ALEATORIO_95';
    else veredito = 'PIOR_QUE_ALEATORIO_95';
    return {
      id: 'ia_' + id,
      nome: nomes[id].nome,
      desc: nomes[id].desc,
      n: st.n,
      acertos1o: st.acertos1o,
      taxa1o,
      ic1o: st.n ? wilson(st.acertos1o, st.n) : null,
      acertosAlgum: st.acertosAlgum,
      taxaAlgum,
      icAlgum: st.n ? wilson(st.acertosAlgum, st.n) : null,
      mediaAcertosPorPrevisao: st.n ? st.somaAcertos / st.n : null,
      comparacaoAoAleatorio: {
        taxaAleatorio: base.n ? base.acertosAlgum / base.n : null,
        lift,
        pValor: teste.pValor,
        z: teste.z,
        veredito
      }
    };
  });

  resultados.push({
    id: 'aleatorio',
    nome: 'Aleatório (baseline)',
    desc: 'Sorteio uniforme reproduzível — o padrão que a IA precisa superar.',
    n: base.n,
    acertos1o: base.acertos1o,
    taxa1o: base.n ? base.acertos1o / base.n : null,
    ic1o: base.n ? wilson(base.acertos1o, base.n) : null,
    acertosAlgum: base.acertosAlgum,
    taxaAlgum: base.n ? base.acertosAlgum / base.n : null,
    icAlgum: base.n ? wilson(base.acertosAlgum, base.n) : null,
    mediaAcertosPorPrevisao: base.n ? base.somaAcertos / base.n : null,
    comparacaoAoAleatorio: { taxaAleatorio: null, lift: 1, pValor: null, z: null, veredito: 'BASELINE' }
  });

  const venceu = resultados.some(r => r.comparacaoAoAleatorio.veredito === 'SUPERA_ALEATORIO_95');
  if (aoProgresso) aoProgresso('pronto', 1);

  return {
    config: { topK, minTreino, blocos, maxTreino, epocasLogistica, epocasMlp, hidden, semente, features: F },
    periodo: { de: serie[inicioTeste].data, ate: serie[n - 1].data },
    nAvaliacoes: resultados[0].n,
    totalSorteios: n,
    esperadoTeorico: teorico,
    blocos: detalheBlocos,
    treinos: detalheTreinos,
    modelos: resultados,
    vereditoGeral: venceu ? 'IA_VENCEU_ALEATORIO_95' : 'IA_NAO_VENCEU_ALEATORIO_95',
    executadoEm: new Date().toISOString(),
    tempoMs: Date.now() - t0
  };
}

module.exports = {
  avaliarIA, gerarFeatures, preverTopK,
  novoLogistica, novoMLP, probsLogistica, probsMLP, treinarPosicao,
  F, K
};
