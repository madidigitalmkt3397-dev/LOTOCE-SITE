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
  avaliarIA, gerarFeatures, preverTopK, treinarFinal, preverIA,
  preverTendencia, justificarTendencia, tendenciasDo1oPremio,
  prefixosPrimeiroPremio, momentumEm, pesosDaTendencia, aplicarTendencia,
  atrasoDoDigito, pesosValidos,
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
  assert.equal(rep.modelos.length, 5, '4 modelos de IA (logística, MLP, ensemble, tendência) + baseline');
  assert.equal(rep.blocos.length, 2);

  // anti-vazamento: treino termina exatamente onde o bloco começa
  for (const b of rep.blocos) assert.equal(b.treinoAte, b.de, 'treino não pode incluir o bloco');
  // estrutura de treinos: blocos × modelos treinados × posições
  // (ensemble e tendência não treinam — derivam do ensemble)
  assert.equal(rep.treinos.length, 2 * 2 * 4);
  for (const t of rep.treinos) {
    assert.ok(Number.isFinite(t.perdaFinal), 'perdaFinal finita');
    assert.ok(t.amostras > 0);
  }
  const vereditos = new Set(['SEM_DIFERENCA_SIGNIFICATIVA', 'SUPERA_ALEATORIO_95', 'PIOR_QUE_ALEATORIO_95', 'SEM_DADOS']);
  const ia = rep.modelos.filter(m => m.id.startsWith('ia_'));
  assert.equal(ia.length, 4, 'exatamente 4 modelos de IA no relatório (inclui ensemble e tendência)');
  const ens = rep.modelos.find(m => m.id === 'ia_ensemble');
  assert.ok(ens, 'linha do ensemble presente (é ela que vira o 6º motor)');
  assert.equal(ens.n, 400);
  assert.ok(ens.comparacaoAoAleatorio, 'ensemble comparado ao baseline');
  const tend = rep.modelos.find(m => m.id === 'ia_tendencia');
  assert.ok(tend, 'linha da tendência presente (é ela que vira o 7º motor)');
  assert.equal(tend.n, 400);
  assert.ok(tend.comparacaoAoAleatorio, 'tendência comparada ao baseline');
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
// 4b. Modelo final (6º motor das Previsões)
// ---------------------------------------------------------------------
test('treinarFinal: pesos completos e previsão sobrevive ao JSON do banco', async () => {
  const serie = serieSintetica(400, 31);
  const fin = await treinarFinal(serie, {
    maxTreino: 300, epocasLogistica: 4, epocasMlp: 3, hidden: 8, semente: 42
  });
  assert.ok(!fin.erro, fin.erro);
  assert.equal(fin.pesos.logistica.length, 4, '4 posições (logística)');
  assert.equal(fin.pesos.mlp.length, 4, '4 posições (MLP)');
  assert.ok(fin.pesos.treinadoEm, 'metadado de treino presente');
  assert.ok(fin.pesos.periodo.de && fin.pesos.periodo.ate);

  // roundtrip por JSON — é exatamente como fica gravado em models.parameters_json
  const pesos = JSON.parse(JSON.stringify(fin.pesos));
  const alvo = { sessao: 'NOITE', dt: new Date(Date.UTC(2024, 0, 1) + 400 * 5 * 3600 * 1000) };
  const a = preverIA(fin.pesos, serie, { topK: 10, alvo });
  const b = preverIA(pesos, serie, { topK: 10, alvo });
  assert.equal(a.length, 10, 'sugere 10 milhares');
  assert.equal(new Set(a.map(x => x.numero)).size, 10, '10 milhares distintos');
  for (const x of a) {
    assert.match(x.numero, /^\d{4}$/, 'milhar de 4 dígitos');
    assert.ok(x.score > 0 && Number.isFinite(x.score), 'score positivo e finito');
  }
  assert.deepEqual(a.map(x => x.numero), b.map(x => x.numero),
    'serialização por JSON não pode mudar a previsão');
  for (let i = 1; i < a.length; i++) {
    assert.ok(a[i - 1].score >= a[i].score, 'scores em ordem decrescente');
  }
});

test('preverIA: números do alvo NUNCA influenciam a previsão (só a agenda)', async () => {
  const serie = serieSintetica(300, 7);
  const fin = await treinarFinal(serie, {
    maxTreino: 300, epocasLogistica: 3, epocasMlp: 2, hidden: 6, semente: 5
  });
  assert.ok(!fin.erro, fin.erro);
  const dt = new Date(Date.UTC(2024, 0, 1) + 300 * 5 * 3600 * 1000);
  const comResultado = preverIA(fin.pesos, serie, { topK: 10, alvo: { sessao: 'MANHA', dt, nums: ['1234', '9999'] } });
  const soAgenda = preverIA(fin.pesos, serie, { topK: 10, alvo: { sessao: 'MANHA', dt } });
  assert.deepEqual(comResultado, soAgenda,
    'o "resultado" do alvo não pode vazar para a previsão');
  // determinística: mesma entrada → mesma saída (previsões auditáveis)
  const repetida = preverIA(fin.pesos, serie, { topK: 10, alvo: { sessao: 'MANHA', dt } });
  assert.deepEqual(soAgenda, repetida);
});

test('preverIA: sem pesos válidos retorna vazio (nunca inventa número)', () => {
  const serie = serieSintetica(80, 3);
  assert.deepEqual(preverIA(null, serie, { alvo: null }), []);
  assert.deepEqual(preverIA({}, serie, { alvo: null }), []);
  assert.deepEqual(preverIA({ logistica: [], mlp: [] }, serie, { alvo: null }), []);
});

// ---------------------------------------------------------------------
// 4c. 7º MOTOR — Tendência do 1º Prêmio
// ---------------------------------------------------------------------
function sorteio(id, primeiro) {
  const nums = Array.from({ length: 10 }, () => '0000');
  nums[0] = primeiro;
  return { id, data: '2026-01-01', sessao: 'MANHA',
           dt: new Date(Date.UTC(2026, 0, id)), nums };
}

test('prefixosPrimeiroPremio: conta apenas sorteios ANTERIORES a t', () => {
  const serie = [sorteio(1, '1234'), sorteio(2, '5678'), sorteio(3, '1234')];
  const pref = prefixosPrimeiroPremio(serie);
  // dígito 1 na posição 0 saiu nos sorteios 0 e 2 (índices 0 e 2)
  assert.equal(pref[0 * 40 + 1], 0, 't=0: nenhum sorteio anterior');
  assert.equal(pref[1 * 40 + 1], 1, 't=1: só o sorteio 0');
  assert.equal(pref[2 * 40 + 1], 1, 't=2: sorteio 1 foi 5, não conta');
  assert.equal(pref[3 * 40 + 1], 2, 't=3: sorteios 0 e 2');
  assert.equal(pref[3 * 40 + 0 * 10 + 5], 1, 'dígito 5 na posição 0 saiu 1 vez');
});

test('momentumEm: não muda se o futuro mudar (só história < t)', () => {
  const base = serieSintetica(200, 11);
  const alterada = base.map((d, i) =>
    i >= 100 ? { ...d, nums: d.nums.map(() => '9999') } : d);

  const pb = prefixosPrimeiroPremio(base);
  const pa = prefixosPrimeiroPremio(alterada);

  // em t=100 as duas séries são idênticas em0..99 → mesmo momentum
  assert.deepEqual(Array.from(momentumEm(pb, 100)), Array.from(momentumEm(pa, 100)),
    'momentum em t não pode enxergar sorteios >= t');
  // em t=200 o futuro já virou passado → agora difere
  assert.notDeepEqual(Array.from(momentumEm(pb, 200)), Array.from(momentumEm(pa, 200)));
});

test('pesosDaTendencia/aplicarTendencia: tilt limitado e posições normalizadas', () => {
  const probs = [0, 1, 2, 3].map(() => { const a = new Float32Array(10); a.fill(0.1); return a; });
  const mom = new Float32Array(40);
  mom[0] = 0.5;    // subindo forte → peso no teto
  mom[1] = -0.5;   // caindo forte → peso no piso
  const w = pesosDaTendencia(mom);
  for (let i = 0; i < 40; i++) {
    assert.ok(w[i] >= 0.4 && w[i] <= 2.5, `peso ${w[i]} dentro de [piso, teto]`);
  }
  const out = aplicarTendencia(probs, w);
  for (let p = 0; p < 4; p++) {
    const soma = Array.from(out[p]).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(soma - 1) < 1e-5, `posição ${p} soma 1 (veio ${soma})`);
  }
  assert.ok(out[0][0] > out[0][1], 'momentum positivo puxa o dígito para cima');
});

test('atrasoDoDigito: conta sorteios desde a última saída, sem incluir t', () => {
  const serie = [sorteio(1, '1234'), sorteio(2, '5678'), sorteio(3, '1234')];
  assert.equal(atrasoDoDigito(serie, 3, 0, 1), 1, 'saiu no sorteio imediatamente anterior');
  assert.equal(atrasoDoDigito(serie, 3, 0, 5), 2, 'saiu 2 sorteios atrás');
  assert.equal(atrasoDoDigito(serie, 2, 0, 1), 2, 'em t=2 só olha 0 e 1');
  assert.equal(atrasoDoDigito(serie, 3, 0, 9), null, 'nunca saiu → null, não chute');
});

test('preverTendencia: 10 milhares distintos, determinístico e justificados', async () => {
  const serie = serieSintetica(400, 13);
  const fin = await treinarFinal(serie, {
    maxTreino: 400, epocasLogistica: 3, epocasMlp: 2, hidden: 6, semente: 9
  });
  assert.ok(!fin.erro, fin.erro);
  const alvo = { sessao: 'NOITE', dt: new Date(Date.UTC(2024, 0, 1) + 400 * 5 * 3600 * 1000) };
  const a = preverTendencia(fin.pesos, serie, { topK: 10, alvo });
  const b = preverTendencia(fin.pesos, serie, { topK: 10, alvo });
  assert.equal(a.length, 10, '10 oportunidades');
  assert.equal(new Set(a.map(x => x.numero)).size, 10, '10 milhares distintos');
  assert.deepEqual(a, b, 'determinístico (previsão auditável)');
  for (const x of a) {
    assert.match(x.numero, /^\d{4}$/, 'milhar de 4 dígitos');
    assert.ok(x.score > 0 && Number.isFinite(x.score), 'score positivo e finito');
    assert.equal(x.digitos.length, 4, 'justifica as 4 posições');
    for (const dg of x.digitos) {
      assert.ok(Number.isFinite(dg.momentum), 'momentum finito');
      assert.ok(Number.isFinite(dg.pIA) && dg.pIA > 0, 'probabilidade da rede > 0');
      assert.ok(dg.atraso === null || dg.atraso >= 1, 'atraso válido');
    }
  }
  for (let i = 1; i < a.length; i++) {
    assert.ok(a[i - 1].score >= a[i].score, 'ordenado por score decrescente');
  }
});

test('preverTendencia: números do alvo NUNCA influenciam (só a agenda)', async () => {
  const serie = serieSintetica(300, 7);
  const fin = await treinarFinal(serie, {
    maxTreino: 300, epocasLogistica: 3, epocasMlp: 2, hidden: 6, semente: 5
  });
  assert.ok(!fin.erro, fin.erro);
  const dt = new Date(Date.UTC(2024, 0, 1) + 300 * 5 * 3600 * 1000);
  const comResultado = preverTendencia(fin.pesos, serie, { topK: 10, alvo: { sessao: 'MANHA', dt, nums: ['1234', '9999'] } });
  const soAgenda = preverTendencia(fin.pesos, serie, { topK: 10, alvo: { sessao: 'MANHA', dt } });
  assert.deepEqual(comResultado, soAgenda, 'o resultado do alvo não vaza');
});

test('preverTendencia: sem pesos válidos retorna vazio (nunca inventa número)', () => {
  const serie = serieSintetica(80, 3);
  assert.deepEqual(preverTendencia(null, serie, { alvo: null }), []);
  assert.deepEqual(preverTendencia({}, serie, { alvo: null }), []);
  assert.deepEqual(preverTendencia({ logistica: [], mlp: [] }, serie, { alvo: null }), []);
  assert.equal(pesosValidos({ logistica: [1, 2, 3], mlp: [1, 2, 3] }), false);
  assert.equal(pesosValidos({ logistica: [1, 2, 3, 4], mlp: [1, 2, 3, 4] }), true);
});

test('justificarTendencia: devolve exatamente os números já congelados', async () => {
  const serie = serieSintetica(350, 4);
  const fin = await treinarFinal(serie, {
    maxTreino: 350, epocasLogistica: 3, epocasMlp: 2, hidden: 6, semente: 2
  });
  assert.ok(!fin.erro, fin.erro);
  const alvo = { sessao: 'TARDE', dt: new Date(Date.UTC(2024, 0, 1)) };
  const congelados = ['0000', '9999', '1234'];
  const j = justificarTendencia(fin.pesos, serie, congelados, { alvo });
  assert.deepEqual(j.map(x => x.numero), congelados,
    'não re-sorteia: justifica o que foi congelado');
  for (const x of j) assert.equal(x.digitos.length, 4);
  assert.deepEqual(justificarTendencia(fin.pesos, serie, [], { alvo }), []);
  assert.deepEqual(justificarTendencia(null, serie, congelados, { alvo }), []);
});

test('tendenciasDo1oPremio: 4 posições com dígitos ordenados por momentum', () => {
  const t = tendenciasDo1oPremio(serieSintetica(400, 5));
  assert.equal(t.length, 4, 'uma tendência por posição do 1º prêmio');
  for (const pos of t) {
    assert.equal(pos.digitos.length, 3, 'top-3 por posição');
    for (let i = 1; i < pos.digitos.length; i++) {
      assert.ok(pos.digitos[i - 1].momentum >= pos.digitos[i].momentum,
        'ordenado por momentum decrescente');
    }
    for (const d of pos.digitos) assert.ok(Number.isFinite(d.momentum));
  }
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
