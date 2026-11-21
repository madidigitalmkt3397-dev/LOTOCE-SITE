// =====================================================================
// PAGINAÇÃO DA FONTE — detecção automática do índice do parâmetro `pg`
// =====================================================================
// Regressão do bug real (21/11/2026): a fonte mudou de 1-indexada
// ("pg=1" = mais recente) para 0-indexada ("sem params" = "pg=0" =
// mais recente). O sync pedia pg=1..3 e perdia os 30 blocos mais novos
// (~7,5 dias de defasagem permanente). Aqui provamos que buscarPagina(pg)
// devolve a página LÓGICA 1 = mais recente nos DOIS esquemas.
// =====================================================================
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const {
  buscarPagina,
  resolverOffsetPagina,
  __resetarOffsetPagina
} = require('../lib/fonteOficial');

// --- fixtures: 4 páginas falsas de 30 blocos cada, deterministicas ----
function paginaHtml(indice) {
  const blocos = [];
  for (let j = 0; j < 30; j++) {
    const idx = indice * 30 + j;
    const dia = String((idx % 28) + 1).padStart(2, '0');
    const numeros = [];
    for (let k = 0; k < 10; k++) numeros.push(String((idx * 10 + k) % 10000).padStart(4, '0'));
    blocos.push(`
      <div class="data branco">
        <div class="texto-extracao"> Extração Manhã</div>
        <div class="texto-dia"> Dia ${dia}/11/2026 </div>
      </div>
      <div class="descricao"></div>
      <ul>${numeros.map(n => `<li><div class="premio">1º PRÊMIO</div><div class="numeros">${n}</div></li>`).join('')}</ul>
    `);
  }
  return `<div class="resultado"><div class="dataResultado">${blocos.join('')}</div></div>`;
}
const PAGES = [paginaHtml(0), paginaHtml(1), paginaHtml(2), paginaHtml(3)];

function lerPg(url) {
  const m = url.match(/[?&]pg=(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}
function resposta(html) {
  return { ok: true, status: 200, text: async () => html };
}

// Esquema ATUAL da fonte (comprovado em 21/11/2026): 0-indexado.
function servidorZeroIndexado(url) {
  const pg = lerPg(url);
  if (pg === null || pg === 0) return resposta(PAGES[0]);
  return PAGES[pg] !== undefined ? resposta(PAGES[pg]) : resposta('');
}

// Esquema ANTIGO (documentado até ~15/11/2026): 1-indexado.
function servidorUmIndexado(url) {
  const pg = lerPg(url);
  if (pg === null || pg === 0) return resposta(PAGES[0]);
  return PAGES[pg - 1] !== undefined ? resposta(PAGES[pg - 1]) : resposta('');
}

beforeEach(() => __resetarOffsetPagina());

// ---------------------------------------------------------------------
// Detecção
// ---------------------------------------------------------------------
test('detecção: esquema 0-indexado vira offset -1', async () => {
  const offset = await resolverOffsetPagina({ fetchImpl: servidorZeroIndexado });
  assert.equal(offset, -1);
});

test('detecção: esquema 1-indexado vira offset 0', async () => {
  const offset = await resolverOffsetPagina({ fetchImpl: servidorUmIndexado });
  assert.equal(offset, 0);
});

test('detecção fica cacheada (uma única resolução por processo)', async () => {
  let chamadas = 0;
  const contando = url => { chamadas++; return servidorZeroIndexado(url); };
  await resolverOffsetPagina({ fetchImpl: contando });
  const n = chamadas;
  await resolverOffsetPagina({ fetchImpl: contando });
  assert.equal(chamadas, n, 'não deve refazer a detecção');
});

test('falha de rede na detecção NÃO contamina o cache', async () => {
  const instavel = async url => {
    if ((url.match(/[?&]pg=(\d+)/) || [])[1] === '1') throw new Error('rede fora');
    return servidorZeroIndexado(url);
  };
  await assert.rejects(buscarPagina(1, { fetchImpl: instavel }), /rede fora/);
  // segunda tentativa, rede ok: a detecção roda de novo e funciona
  const ok = await buscarPagina(1, { fetchImpl: servidorZeroIndexado });
  assert.equal(ok, PAGES[0]);
});

// ---------------------------------------------------------------------
// O bug real: pg lógico 1..3 precisa entregar os 30 blocos MAIS NOVOS
// ---------------------------------------------------------------------
test('0-indexado: página lógica 1 é a mais recente (bug de 7,5 dias)', async () => {
  const html = await buscarPagina(1, { fetchImpl: servidorZeroIndexado });
  assert.equal(html, PAGES[0], 'pg lógico 1 deve mapear para o parâmetro 0 (mais recente)');
});

test('0-indexado: páginas lógicas 1..3 são contíguas e na ordem', async () => {
  const p1 = await buscarPagina(1, { fetchImpl: servidorZeroIndexado });
  const p2 = await buscarPagina(2, { fetchImpl: servidorZeroIndexado });
  const p3 = await buscarPagina(3, { fetchImpl: servidorZeroIndexado });
  assert.deepEqual([p1, p2, p3], [PAGES[0], PAGES[1], PAGES[2]]);
});

test('1-indexado (esquema antigo): página lógica 1 continua sendo a mais recente', async () => {
  const p1 = await buscarPagina(1, { fetchImpl: servidorUmIndexado });
  const p2 = await buscarPagina(2, { fetchImpl: servidorUmIndexado });
  assert.deepEqual([p1, p2], [PAGES[0], PAGES[1]]);
});

test('os dois esquemas entregam a MESMA página lógica (contrato de pg)', async () => {
  for (const pg of [1, 2, 3]) {
    const novo = await buscarPagina(pg, { fetchImpl: servidorZeroIndexado });
    __resetarOffsetPagina();
    const antigo = await buscarPagina(pg, { fetchImpl: servidorUmIndexado });
    assert.equal(novo, antigo, `página lógica ${pg} divergiu entre esquemas`);
    __resetarOffsetPagina();
  }
});

test('pg lógico abaixo de 1 nunca gera parâmetro negativo', async () => {
  // offset -1 e pg 0 dariam parâmetro -1; precisa ficar em 0
  await resolverOffsetPagina({ fetchImpl: servidorZeroIndexado });
  const html = await buscarPagina(0, { fetchImpl: servidorZeroIndexado });
  assert.equal(html, PAGES[0]);
});
