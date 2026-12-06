// =====================================================================
// TESTES — Fase 4 (análise, motores, backtest walk-forward, previsões)
// Rodar: npm test
// =====================================================================
const test = require('node:test');
const assert = require('node:assert/strict');

const { MOTORES, preverDaSerie, preverFrequencia, preverAtraso, preverMarkov,
        preverCombinado, combinarListas, tamanhoListaCombinada,
        novoEstado, mulberry32 } = require('../lib/motores');
const { rodarBacktest, wilson, testeDuasProporcoes, esperadoTeorico,
        normalCdf } = require('../lib/backtest');
const { testeChi2, distribuicaoDigitos, topCentenas,
        repeticaoEntreConsecutivos, resumoAnalise } = require('../lib/analise');
const { proximoSorteio, normalizarBacktest } = require('../lib/previsoes');

// ---------------------------------------------------------------------
// Fábricas de série sintética (determinística)
// ---------------------------------------------------------------------
function mkDraw(id, nums) {
  return {
    id: id + 1,
    data: `2026-01-01`,
    sessao: 'MANHA',
    dt: new Date(Date.UTC(2026, 0, 1 + id)),
    nums
  };
}

function serieSintetica(n, semente = 1) {
  const rnd = mulberry32(semente);
  return Array.from({ length: n }, (_, i) =>
    mkDraw(i, Array.from({ length: 10 }, () =>
      String(Math.floor(rnd() * 10000)).padStart(4, '0'))));
}

// 10 números distintos para o sorteio `i`, evitando os proibidos
function numsSem(i, proibidos = []) {
  const fora = new Set(proibidos);
  const out = [];
  let v = i * 10;
  while (out.length < 10) {
    let cand = String(v % 10000).padStart(4, '0');
    v += 137;
    if (!fora.has(cand) && !out.includes(cand)) out.push(cand);
    if (v > i * 10 + 100000) throw new Error('não consegui gerar números');
  }
  return out;
}

// ======================================================================
// AGENDA OFICIAL
// ======================================================================
test('proximoSorteio respeita os 4 horários oficiais no mesmo dia', () => {
  // sexta 20/11/2026 10:00 BRT (13:00 UTC) -> Manhã 11:00 BRT
  const a = proximoSorteio(new Date(Date.UTC(2026, 10, 20, 13, 0)));
  assert.equal(a.dataISO, '2026-11-20');
  assert.equal(a.sessao, 'MANHA');
  assert.equal(a.dt.toISOString(), '2026-11-20T14:00:00.000Z'); // 11:00 BRT

  // exatamente 11:00 -> o próximo é 14:00 (estrito: já passou)
  const b = proximoSorteio(new Date(Date.UTC(2026, 10, 20, 14, 0)));
  assert.equal(b.sessao, 'TARDE');
  assert.equal(b.dt.toISOString(), '2026-11-20T17:00:00.000Z'); // 14:00 BRT

  // último horário do dia já passou (19:30 BRT) -> sábado Manhã
  const e = proximoSorteio(new Date(Date.UTC(2026, 10, 20, 22, 30)));
  assert.equal(e.dataISO, '2026-11-21');
  assert.equal(e.sessao, 'MANHA');
});

test('proximoSorteio nunca cai em domingo', () => {
  // sábado 21/11 22:00 BRT -> segunda 23/11 (pula domingo 22/11)
  const c = proximoSorteio(new Date(Date.UTC(2026, 10, 22, 1, 0)));
  assert.equal(c.dataISO, '2026-11-23');
  assert.equal(c.sessao, 'MANHA');

  // domingo 22/11 12:00 BRT -> segunda 23/11
  const d = proximoSorteio(new Date(Date.UTC(2026, 10, 22, 15, 0)));
  assert.equal(d.dataISO, '2026-11-23');
  assert.equal(d.sessao, 'MANHA');
});

test('todo sorteio devolvido é estritamente no futuro', () => {
  const agora = new Date(Date.UTC(2026, 10, 20, 13, 0));
  const a = proximoSorteio(agora);
  assert.ok(a.dt.getTime() > agora.getTime());
  assert.ok(['MANHA', 'TARDE', 'TARDE_II', 'NOITE'].includes(a.sessao));
});

// ======================================================================
// MOTORES
// ======================================================================
test('os 5 motores estão registrados (incluindo o baseline aleatório)', () => {
  assert.deepEqual(MOTORES.map(m => m.id),
    ['frequencia', 'atraso', 'markov', 'combinado', 'aleatorio']);
});

test('todo motor devolve topK distintos de 4 dígitos, de forma determinística', () => {
  const serie = serieSintetica(600, 7);
  for (const m of MOTORES) {
    const p1 = preverDaSerie(serie, m.id, { topK: 10, janela: 100, semente: 5 });
    const p2 = preverDaSerie(serie, m.id, { topK: 10, janela: 100, semente: 5 });
    assert.equal(p1.length, 10, `${m.id} deve devolver 10`);
    assert.deepEqual(p1, p2, `${m.id} deve ser determinístico`);
    const set = new Set(p1.map(x => x.numero));
    assert.equal(set.size, 10, `${m.id} deve devolver números distintos`);
    p1.forEach(x => assert.match(x.numero, /^\d{4}$/, `${m.id}: número inválido`));
  }
});

test('frequência aponta o mais sorteado da janela (com contagem real)', () => {
  const serie = [];
  for (let i = 0; i < 50; i++) serie.push(mkDraw(i, numsSem(i, ['4242'])));
  for (let i = 50; i < 55; i++) {
    serie.push(mkDraw(i, ['4242', '4242', '4242', ...numsSem(i + 500, ['4242']).slice(0, 7)]));
  }
  const p = preverDaSerie(serie, 'frequencia', { topK: 5, janela: 50 });
  assert.equal(p[0].numero, '4242');
  assert.equal(p[0].score, 15); // 3 aparições x 5 sorteios dentro da janela
});

test('atraso aponta o maior atraso e NÃO inclui nunca sorteados', () => {
  const serie = [mkDraw(0, Array(10).fill('0777'))];
  for (let i = 1; i < 60; i++) serie.push(mkDraw(i, numsSem(i, ['0777'])));

  const p = preverDaSerie(serie, 'atraso', { topK: 5, janela: 50 });
  assert.equal(p[0].numero, '0777');
  assert.equal(p[0].score, 59); // 60 sorteios conhecidos, última aparição no índice 0

  // nenhum candidato pode ser um milhar que nunca saiu
  const vistos = new Set(serie.flatMap(d => d.nums));
  p.forEach(x => assert.ok(vistos.has(x.numero), `${x.numero} nunca saiu e não pode ser "atrasado"`));
});

test('o baseline aleatório respeita a semente (reproduzível e distinto)', () => {
  const serie = serieSintetica(60, 2);
  const a = preverDaSerie(serie, 'aleatorio', { topK: 10, semente: 99 });
  const b = preverDaSerie(serie, 'aleatorio', { topK: 10, semente: 99 });
  const c = preverDaSerie(serie, 'aleatorio', { topK: 10, semente: 100 });
  assert.deepEqual(a, b, 'mesma semente => mesma lista');
  assert.notDeepEqual(a, c, 'semente diferente => lista diferente');
  assert.equal(new Set(a.map(x => x.numero)).size, 10);
});

// ======================================================================
// PROPRIEDADE DE PREFIXO (o que o backtest mede é o motor real)
// ======================================================================
test('medir com lista grande e cortar no topK = medir o motor direto', () => {
  const serie = serieSintetica(300, 3);
  const est = novoEstado({ janela: 100 });
  serie.forEach(d => est.adicionar(d));

  const pares = [['frequencia', preverFrequencia], ['atraso', preverAtraso], ['markov', preverMarkov]];
  for (const [nome, fn] of pares) {
    const direto = fn(est, { topK: 10 });
    const viaLista = fn(est, { topK: 100 }).slice(0, 10);
    assert.deepEqual(direto, viaLista, nome);
  }

  // o combinado do backtest é exatamente o motor combinado
  const n = tamanhoListaCombinada(10);
  const listas = [
    preverFrequencia(est, { topK: n }),
    preverAtraso(est, { topK: n }),
    preverMarkov(est, { topK: n })
  ];
  assert.deepEqual(combinarListas(listas, 10), preverCombinado(est, { topK: 10 }));
});

// ======================================================================
// BACKTEST — ausência de vazamento temporal (o teste central)
// ======================================================================
test('o alvo do corte NÃO entra no estado (sem olhar o futuro)', () => {
  const n = 120;
  const serie = [];
  // sorteio 0: apenas '5555'
  serie.push(mkDraw(0, Array(10).fill('5555')));
  // sorteios 1..118: nunca contêm '5555'
  for (let i = 1; i < n - 1; i++) serie.push(mkDraw(i, numsSem(i, ['5555'])));
  // sorteio 119 (alvo): contém '5555' — se vazasse para o estado, o
  // atraso dele viraria 0 e deixaria de ser o topo.
  serie.push(mkDraw(n - 1, ['5555', ...numsSem(999, ['5555']).slice(0, 9)]));

  const observados = [];
  rodarBacktest(serie, {
    topK: 10, janela: 50, passo: 1, ultimos: 1,
    observador: (i, previstos) => observados.push({ i, previstos })
  });

  assert.equal(observados.length, 1);
  const { i, previstos } = observados[0];
  assert.equal(i, n - 1, 'a última avaliação deve ser o último sorteio');

  // No corte 119 o estado tem 119 sorteios (0..118); '5555' saiu só no 0,
  // logo gap = 118, maior de todos. Com vazamento, gap seria 0.
  assert.equal(previstos.atraso[0].numero, '5555');
  assert.equal(previstos.atraso[0].score, 118);

  // A frequência só pode conter milhares que já existiam no histórico
  const historico = new Set(serie.slice(0, n - 1).flatMap(d => d.nums));
  previstos.frequencia.forEach(p => assert.ok(historico.has(p.numero)));
});

test('o backtest é determinístico e conta as avaliações certas', () => {
  const serie = serieSintetica(200, 11);
  const cfg = { topK: 10, janela: 50, passo: 10 };
  const r1 = rodarBacktest(serie, cfg);
  const r2 = rodarBacktest(serie, { ...cfg });

  const limpar = r => { const { executadoEm, ...resto } = r; return resto; };
  assert.deepEqual(limpar(r1), limpar(r2), 'mesmo resultado em duas execuções');

  // índices elegíveis: 50, 60, ..., 190 => 15 avaliações
  assert.equal(r1.nAvaliacoes, 15);
  assert.equal(r1.motores.length, 5);
  r1.motores.forEach(m => {
    assert.equal(m.n, 15);
    assert.ok(m.taxaAlgum >= 0 && m.taxaAlgum <= 1);
    assert.ok(m.icAlgum[0] <= m.taxaAlgum && m.taxaAlgum <= m.icAlgum[1],
      `${m.id}: a taxa deve ficar dentro do IC de Wilson`);
  });
});

test('o baseline teórico bate com a conta combinatória', () => {
  const t = esperadoTeorico(10);
  assert.ok(Math.abs(t.algumPremio - 0.00996) < 1e-4, `obtido ${t.algumPremio}`);
  assert.equal(t.primeiroPremio, 0.001);
  assert.ok(Math.abs(t.mediaAcertos - 0.01) < 1e-12);
});

// ======================================================================
// ESTATÍSTICAS APOIADAS
// ======================================================================
test('Wilson devolve intervalo válido (inclusive para 0 acertos)', () => {
  const [lo, hi] = wilson(0, 0);
  assert.equal(lo, 0); assert.equal(hi, 0);
  const [lo2, hi2] = wilson(50, 100);
  assert.ok(lo2 < 0.5 && 0.5 < hi2, '50% deve cair dentro do intervalo');
  const [lo3, hi3] = wilson(0, 1000);
  assert.equal(lo3, 0);
  assert.ok(hi3 > 0 && hi3 < 0.01, '0/1000 tem IC estreito perto de zero');
});

test('teste de duas proporções: igualdade passa, diferença forte rejeita', () => {
  const igual = testeDuasProporcoes(50, 1000, 50, 1000);
  assert.ok(igual.pValor > 0.9, `p=${igual.pValor}`);
  const forte = testeDuasProporcoes(50, 1000, 5, 1000);
  assert.ok(forte.pValor < 0.001, `p=${forte.pValor}`);
});

test('normalCdf nos pontos conhecidos', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-3);
  assert.ok(Math.abs(normalCdf(-1.96) - 0.025) < 1e-3);
});

test('χ²: contagens uniformes passam, contagens enviesadas rejeitam', () => {
  const uniforme = Array(10000).fill(10);
  const r1 = testeChi2(uniforme, 10);
  assert.equal(r1.veredito, 'CONSISTENTE_COM_ALEATORIO');
  assert.ok(r1.pValor >= 0.05);

  const enviesado = Array(10000).fill(5);
  enviesado[0] = 50005; // mesma soma, distribuição bem diferente
  const r2 = testeChi2(enviesado, 10);
  assert.ok(r2.pValor < 0.001, `p=${r2.pValor}`);
  assert.equal(r2.veredito, 'DISTRIBUICAO_NAO_UNIFORME_MAIS_CONCENTRADA');
});

test('distribuição de dígitos soma 4x o total (4 casas por milhar)', () => {
  const serie = serieSintetica(120, 5);
  const d = distribuicaoDigitos(serie);
  const somaGeral = d.geral.reduce((a, b) => a + b, 0);
  assert.equal(somaGeral, d.total * 4);
  assert.equal(d.porPosicao.length, 4);
  d.porPosicao.forEach(pos => assert.equal(pos.length, 10));
  const somaPos = d.porPosicao.flat().reduce((a, b) => a + b, 0);
  assert.equal(somaPos, d.total * 4);
});

test('topCentenas devolve as 3 últimas casas, ordenadas por contagem', () => {
  const serie = [
    mkDraw(0, ['1234', '1234', '9999']),
    mkDraw(1, ['1234', '5555'])
  ];
  const t = topCentenas(serie, { limite: 3 });
  assert.equal(t[0].centena, '234');
  assert.equal(t[0].freq, 3);
  assert.ok(t.every(x => /^\d{3}$/.test(x.centena)));
});

test('repetição entre consecutivos detecta série idêntica', () => {
  const serie = Array.from({ length: 5 }, (_, i) => mkDraw(i, ['1111', '2222']));
  const r = repeticaoEntreConsecutivos(serie);
  assert.equal(r.pares, 4);
  assert.equal(r.repeticoes, 8); // 2 números x 4 transições
  assert.ok(r.mediaPorPar > r.esperadoTeorico);
  assert.ok(r.razaoVsEsperado > 1);
});

test('resumoAnalise devolve estrutura coerente com período e veredito', () => {
  const serie = serieSintetica(400, 9);
  const r = resumoAnalise(serie, { janelaFrequencia: 100, limiteTop: 5 });
  assert.equal(r.totalSorteios, 400);
  assert.equal(r.totalResultados, 4000);
  assert.equal(r.dataMaisAntiga, serie[0].data);
  assert.equal(r.dataMaisRecente, serie[399].data);
  assert.equal(r.topMaisFrequentes.length, 5);
  assert.equal(r.topAtrasados.length, 5);
  assert.ok(r.testeUniformidade.pValor > 0 && r.testeUniformidade.pValor <= 1);
  assert.ok(r.milharesDistintos <= 10000);
  assert.equal(r.centenas.length, 5);
});

// ======================================================================
// FORMA ÚNICA DO BACKTEST NA RESPOSTA DE PREVISÕES
// Regressão: o selo da IA vem do Laboratório com campos PLANOS, enquanto
// os motores clássicos trazem comparacaoAoAleatorio aninhado. Sem a
// ponte, /api/predictions morria com "Cannot read properties of
// undefined (reading 'lift')" — a aba Previsões inteira em 500.
// ======================================================================
test('normalizarBacktest: forma aninhada (motores clássicos) vira a forma plana', () => {
  const btClassico = {
    n: 5000, taxa1o: 0.001, taxaAlgum: 0.009, icAlgum: [0.008, 0.010],
    comparacaoAoAleatorio: {
      taxaAleatorio: 0.0096, lift: 0.94, pValor: 0.41, z: -0.8, veredito: 'SEM_DIFERENCA_SIGNIFICATIVA'
    }
  };
  const r = normalizarBacktest(btClassico, 0.0096);
  assert.equal(r.n, 5000);
  assert.equal(r.taxaAlgum, 0.009);
  assert.equal(r.taxaAleatorio, 0.0096);
  assert.equal(r.lift, 0.94);
  assert.equal(r.pValor, 0.41);
  assert.equal(r.veredito, 'SEM_DIFERENCA_SIGNIFICATIVA');
});

test('normalizarBacktest: selo da IA (campos planos) NÃO lança erro', () => {
  // é exatamente o objeto que carregarBadgeIA devolve
  const seloIA = {
    n: 400, taxa1o: 0.002, taxaAlgum: 0.0079, icAlgum: [0.005, 0.012],
    taxaAleatorio: 0.0096, lift: 0.825, pValor: 0.41,
    veredito: 'SEM_DIFERENCA_SIGNIFICATIVA', laboratorio: { de: 'x', ate: 'y' }
  };
  const r = normalizarBacktest(seloIA, 0.0101);
  assert.equal(r.n, 400);
  assert.equal(r.lift, 0.825, 'lift lido do campo plano');
  assert.equal(r.pValor, 0.41, 'p-valor lido do campo plano');
  assert.equal(r.veredito, 'SEM_DIFERENCA_SIGNIFICATIVA');
  // o baseline do PRÓPIO laboratório (n igual) é o certo para este selo,
  // não o do backtest clássico passado como fallback
  assert.equal(r.taxaAleatorio, 0.0096);
  for (const k of ['n', 'taxa1o', 'taxaAlgum', 'icAlgum', 'taxaAleatorio', 'lift', 'pValor', 'veredito']) {
    assert.ok(k in r, `campo ${k} presente na forma normalizada`);
  }
});

test('normalizarBacktest: null devolve null; campos ausentes viram null, não exceção', () => {
  assert.equal(normalizarBacktest(null, 0.01), null);
  assert.equal(normalizarBacktest(undefined), null);
  const r = normalizarBacktest({ n: 10, comparacaoAoAleatorio: { veredito: 'SEM_DADOS' } }, 0.01);
  assert.equal(r.n, 10);
  assert.equal(r.veredito, 'SEM_DADOS');
  assert.equal(r.lift, null, 'lift ausente vira null (a UI mostra —)');
  assert.equal(r.pValor, null);
  assert.equal(r.taxaAleatorio, 0.01, 'fallback passado pelo chamador');
});
