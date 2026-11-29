// =====================================================================
// LABORATÓRIO DE IA + MONTE CARLO — testes
// =====================================================================
// Regras provadas aqui:
//  1. features NUNCA enxergam o futuro (anti-vazamento temporal);
//  2. os modelos aprendem dado sintético de verdade (sanidade do treino);
//  3. o walk-forward de avaliarIA treina só com t < início do bloco;
//  4. o relatório é honesto (estrutura completa + veredito válido);
//  5. Monte Carlo: reprodutível, bate com o EV teórico, Kelly correto.
// =====================================================================
const { test } = require('node:test');
const assert = require('node:assert');
const {
  avaliarIA, gerarFeatures, preverTopK,
  novoLogistica, novoMLP, probsLogistica, probsMLP, treinarPosicao, F
} = require('../lib/ia.js');
const { simularMonteCarlo, kelly, mulberry32 } = require('../lib/montecarlo.js');

const SESSOES = ['MANHA', 'TARDE', 'TARDE_II', 'NOITE'];

// --- série sintética determinística ----------------------------------
function serieSintetica(n, semente = 1) {
  const rng = mulberry32(semente);
  const out = [];
  for (let i = 0; i < n; i++) {
    const dt = new Date(Date.UTC(2024, 0, 1) + i * 5 * 3600 * 1000);
    out.push({
      id: i,
      data: dt.toISOString().slice(0, 10),
      sessao: SESSOES[i % 4],
      dt,
      nums: Array.from({ length: 10 }, () => String(Math.floor(rng() * 10000)).padStart(4, '0'))
    });
  }
  return out;
}

// ---------------------------------------------------------------------
// 1. Anti-vazamento temporal nas features
// ---------------------------------------------------------------------
test('features de t não mudam se só o FUTURO mudar', () => {
  const base = serieSintetica(300, 5);
  const alterada = serieSintetica(300, 5);
  // troca todos os sorteios a partir de t=150 (futuro em relação a 150)
  for (let i = 150; i < alterada.length; i++) {
    alterada[i].nums = alterada[i].nums.map(() => '9999');
  }
  const A = gerarFeatures(base);
  const B = gerarFeatures(alterada);
  const t = 150;
  for (let p = 0; p < 4; p++) {
    const fa = A.feat[p].subarray(t * F, t * F + F);
    const fb = B.feat[p].subarray(t * F, t * F + F);
    assert.deepEqual([...fa], [...fb], `posição ${p}: features de t=150 viram com futuro alterado`);
  }
});

test('features de t mudam se o PASSADO (t-1) muda', () => {
  const base = serieSintetica(300, 5);
  const alterada = serieSintetica(300, 5);
  alterada[149].nums = ['1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '0000'];
  const A = gerarFeatures(base);
  const B = gerarFeatures(alterada);
  const t = 150;
  const iguais =
    A.feat[0].subarray(t * F, t * F + F).every((v, i) => v === B.feat[0][t * F + i]);
  assert.ok(!iguais, 'trocar o sorteio anterior deve alterar as features');
});

test('features são finitas e têm a dimensão certa', () => {
  const { feat, rot } = gerarFeatures(serieSintetica(120, 9));
  assert.equal(feat.length, 4);
  assert.equal(rot.length, 120 * 4);
  for (let p = 0; p < 4; p++) {
    for (const v of feat[p]) assert.ok(Number.isFinite(v), `NaN/Inf na posição ${p}`);
  }
  for (let i = 0; i < rot.length; i++) assert.ok(rot[i] >= 0 && rot[i] <= 9);
});

// ---------------------------------------------------------------------
// 2. Sanidade dos modelos (aprendem dado sintético)
// ---------------------------------------------------------------------
test('logística aprende separação linear (perda << ln(10))', () => {
  const rng = mulberry32(3);
  const n = 800, f = 8;
  const X = new Float32Array(n * f);
  const Y = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < f; j++) X[i * f + j] = rng();
    Y[i] = X[i * f] > 0.5 ? 3 : 7; // rótulo linearmente separável pelo 1º feature
  }
  const m = novoLogistica(f, 10, 11);
  const res = treinarPosicao(m, X, Y, { epocas: 40, lr: 0.05, semente: 2 });
  assert.ok(res.perdaFinal < 0.5, `perda ${res.perdaFinal} deveria cair bem abaixo de ln(10)≈2,30`);
  // acurácia no próprio treino
  let acertos = 0;
  const out = new Float32Array(10);
  for (let i = 0; i < n; i++) {
    probsLogistica(m, X.subarray(i * f, i * f + f), out);
    let arg = 0;
    for (let k = 1; k < 10; k++) if (out[k] > out[arg]) arg = k;
    if (arg === Y[i]) acertos++;
  }
  assert.ok(acertos / n > 0.95, `acurácia ${acertos / n} deveria ser > 0,95`);
});

test('MLP aprende XOR (tarefa não-linear) — perda << ln(10)', () => {
  const rng = mulberry32(4);
  const n = 800, f = 8;
  const X = new Float32Array(n * f);
  const Y = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < f; j++) X[i * f + j] = rng();
    // XOR: nenhuma fronteira linear resolve (logística falharia aqui)
    Y[i] = (X[i * f] > 0.5) !== (X[i * f + 1] > 0.5) ? 1 : 2;
  }
  const m = novoMLP(f, 16, 10, 13);
  const res = treinarPosicao(m, X, Y, { epocas: 80, lr: 0.01, semente: 6 });
  assert.ok(res.perdaFinal < 0.3, `perda ${res.perdaFinal} deveria cair abaixo de 0,3 no XOR`);
  let acertos = 0;
  const out = new Float32Array(10);
  for (let i = 0; i < n; i++) {
    probsMLP(m, X.subarray(i * f, i * f + f), out);
    let arg = 0;
    for (let k = 1; k < 10; k++) if (out[k] > out[arg]) arg = k;
    if (arg === Y[i]) acertos++;
  }
  assert.ok(acertos / n > 0.9, `acurácia ${acertos / n} no XOR deveria ser > 0,9 (acaso ≈ 0,5)`);
});

test('probabilidades somam 1 (ambos os modelos)', () => {
  const x = new Float32Array(F);
  for (let i = 0; i < F; i++) x[i] = Math.sin(i);
  const out1 = new Float32Array(10), out2 = new Float32Array(10);
  probsLogistica(novoLogistica(F, 10, 1), x, out1);
  probsMLP(novoMLP(F, 8, 10, 1), x, out2);
  assert.ok(Math.abs([...out1].reduce((a, b) => a + b, 0) - 1) < 1e-5);
  assert.ok(Math.abs([...out2].reduce((a, b) => a + b, 0) - 1) < 1e-5);
});

// ---------------------------------------------------------------------
// 3. Top-K
// ---------------------------------------------------------------------
test('preverTopK devolve 10 milhares distintos de 4 dígitos', () => {
  const u = new Float32Array(10).fill(0.1);
  const top = preverTopK([u, u, u, u], 10);
  assert.equal(top.length, 10);
  assert.equal(new Set(top).size, 10);
  top.forEach(t => assert.match(t, /^\d{4}$/));
});

test('preverTopK respeita a distribuição enviesada', () => {
  const u = new Float32Array(10).fill(0.1);
  const p0 = new Float32Array(10).fill(0.01);
  p0[7] = 0.91; // posição 0 quase sempre 7
  const top = preverTopK([p0, u, u, u], 10);
  top.forEach(t => assert.equal(t[0], '7', `top deveria começar com 7, veio ${t}`));
});

// ---------------------------------------------------------------------
// 4. Walk-forward do laboratório
// ---------------------------------------------------------------------
test('avaliarIA: relatório completo, sem vazamento e veredito válido', async () => {
  const serie = serieSintetica(700, 21);
  const rep = await avaliarIA(serie, {
    minTreino: 300, blocos: 2, maxTreino: 3000,
    epocasLogistica: 5, epocasMlp: 3, hidden: 8, semente: 42
  });
  assert.ok(!rep.erro, rep.erro);
  assert.equal(rep.nAvaliacoes, 400, 'avaliações = sorteios após minTreino');
  assert.equal(rep.modelos.length, 3, '2 modelos de IA + baseline');
  assert.equal(rep.blocos.length, 2);

  // anti-vazamento: treino termina exatamente onde o bloco começa
  for (const b of rep.blocos) assert.equal(b.treinoAte, b.de, 'treino não pode incluir o bloco');
  // estrutura de treinos: blocos × modelos × posições
  assert.equal(rep.treinos.length, 2 * 2 * 4);
  for (const t of rep.treinos) {
    assert.ok(Number.isFinite(t.perdaFinal), 'perdaFinal finita');
    assert.ok(t.amostras > 0);
  }
  const vereditos = new Set(['SEM_DIFERENCA_SIGNIFICATIVA', 'SUPERA_ALEATORIO_95', 'PIOR_QUE_ALEATORIO_95', 'SEM_DADOS']);
  const ia = rep.modelos.filter(m => m.id.startsWith('ia_'));
  assert.equal(ia.length, 2, 'exatamente 2 modelos de IA no relatório');
  const base = rep.modelos.find(m => m.id === 'aleatorio');
  assert.ok(base, 'baseline aleatório presente');
  assert.equal(base.comparacaoAoAleatorio.veredito, 'BASELINE');
  for (const m of ia) {
    assert.ok(vereditos.has(m.comparacaoAoAleatorio.veredito), `veredito inválido: ${m.comparacaoAoAleatorio.veredito}`);
    assert.equal(m.n, 400);
  }
  assert.ok(['IA_VENCEU_ALEATORIO_95', 'IA_NAO_VENCEU_ALEATORIO_95'].includes(rep.vereditoGeral));
  assert.ok(rep.periodo.de && rep.periodo.ate);
});

test('avaliarIA: série pequena demais retorna erro, não inventa', async () => {
  const rep = await avaliarIA(serieSintetica(100, 1), { minTreino: 300 });
  assert.ok(rep.erro);
  assert.equal(rep.nAvaliacoes, 0);
});

// ---------------------------------------------------------------------
// 5. Monte Carlo
// ---------------------------------------------------------------------
test('Monte Carlo: p=1 sempre bate meta; p=0 nunca lucra', () => {
  const sempre = simularMonteCarlo({ banca: 100, aposta: 10, premio: 50, p: 1, sorteios: 50, simulacoes: 200, meta: 200 });
  assert.equal(sempre.resultados.probMeta, 1);
  const nunca = simularMonteCarlo({ banca: 1000, aposta: 10, premio: 50, p: 0, sorteios: 100, simulacoes: 200 });
  assert.equal(nunca.resultados.probLucro, 0);
  assert.equal(nunca.resultados.acertosMedios, 0);
});

test('Monte Carlo: média final bate com o EV teórico', () => {
  // EV/sorteio = p·premio − aposta = 0,2·20 − 10 = −6
  const r = simularMonteCarlo({ banca: 10000, aposta: 10, premio: 20, p: 0.2, sorteios: 500, simulacoes: 3000, semente: 7 });
  const esperado = 10000 + 500 * r.evPorSorteio;
  assert.equal(r.evPorSorteio, -6);
  assert.ok(Math.abs(r.resultados.bancaFinalMedia - esperado) < 0.1 * Math.abs(esperado),
    `média ${r.resultados.bancaFinalMedia} vs esperado ${esperado}`);
  // EV positivo: 0,5·30 − 10 = +5
  const pos = simularMonteCarlo({ banca: 10000, aposta: 10, premio: 30, p: 0.5, sorteios: 500, simulacoes: 2000, semente: 7 });
  assert.equal(pos.evPorSorteio, 5);
  assert.ok(pos.resultados.probLucro > 0.9, 'EV positivo deve lucrar quase sempre');
});

test('Monte Carlo: mesma semente = mesma simulação', () => {
  const params = { banca: 500, aposta: 10, premio: 2000, p: 0.00925, sorteios: 300, simulacoes: 500 };
  const a = simularMonteCarlo({ ...params, semente: 42 });
  const b = simularMonteCarlo({ ...params, semente: 42 });
  const c = simularMonteCarlo({ ...params, semente: 43 });
  assert.equal(a.resultados.bancaFinalMedia, b.resultados.bancaFinalMedia);
  assert.notEqual(a.resultados.bancaFinalMedia, c.resultados.bancaFinalMedia);
});

test('Kelly: fórmula conhecida e corte em EV negativo', () => {
  // b=2, p=0,5 → f* = (0,5·2 − 0,5)/2 = 0,25
  const k = kelly({ p: 0.5, premio: 30, aposta: 10 });
  assert.ok(Math.abs(k.fração - 0.25) < 1e-9, `Kelly ${k.fração}`);
  // prêmio menor que aposta → não apostar
  const ruim = kelly({ p: 0.5, premio: 5, aposta: 10 });
  assert.equal(ruim.fração, 0);
});

test('Monte Carlo: parâmetros inválidos retornam erro (nunca inventa)', () => {
  const r = simularMonteCarlo({ banca: -5, aposta: 10, premio: 100, p: 2 });
  assert.ok(r.erro);
  assert.ok(r.erro.includes('banca') && r.erro.includes('p'));
});
