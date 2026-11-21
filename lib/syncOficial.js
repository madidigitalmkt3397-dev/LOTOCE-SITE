// =====================================================================
// SINCRONIZAÇÃO COM A FONTE OFICIAL
// =====================================================================
// Regras (Fase 0):
//  - Nunca sobrescreve silenciosamente: um número DIFERENTE do que está
//    gravado gera evento de auditoria CORRECTION com valor antigo e novo.
//  - Nunca grava data fora do intervalo conhecido da fonte (05/01/2018
//    até hoje). A própria fonte já publicou um typo ("30/09/0206"); esses
//    blocos ficam de fora e são reportados em `datasInvalidas`, sem
//    adivinhar a data correta.
//  - Idempotente: rodar duas vezes não duplica nada.
//  - Lote por página: ~6 queries por página em vez de ~150 (Neon é lento
//    por round-trip; sem lote o backfill de 252 páginas levaria horas).
//  - Cada execução fica registrada em sync_runs.
// =====================================================================

const { buscarPagina, extrairBlocos, PAGINA_MAXIMA_CONHECIDA } = require('./fonteOficial');

const ATRASO_ENTRE_PAGINAS_MS = 300; // cortesia com o servidor oficial

// Horários oficiais das 4 extrações (regulamento LOTECE), fuso de Brasília.
const HORA_OFICIAL = {
  MANHA: '11:00:00-03:00',
  TARDE: '14:00:00-03:00',
  TARDE_II: '15:45:00-03:00',
  NOITE: '19:00:00-03:00'
};

const DATA_MINIMA = '2018-01-01'; // início do histórico público
function dataMaxima() {
  const d = new Date(Date.now() + 2 * 86400000); // margem p/ virada do dia
  return d.toISOString().slice(0, 10);
}

function dormir(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function resolverSessoes(pool) {
  const { rows } = await pool.query(
    'SELECT id, code FROM sessions_config ORDER BY sort_order'
  );
  const mapa = {};
  rows.forEach(r => { mapa[r.code] = r.id; });
  return mapa;
}

/**
 * Sincroniza um intervalo de páginas da fonte oficial.
 * @param {object} pool - Pool do pg
 * @param {object} opts - { paginaInicio, paginaFim, fonte? }
 */
async function sincronizarOficial(pool, opts = {}) {
  const paginaInicio = Math.max(1, parseInt(opts.paginaInicio, 10) || 1);
  const paginaFim = Math.min(
    PAGINA_MAXIMA_CONHECIDA,
    Math.max(paginaInicio, parseInt(opts.paginaFim, 10) || paginaInicio)
  );
  const fonte = opts.fonte || 'FONTE_OFICIAL';
  const sessoes = await resolverSessoes(pool);
  const maxData = dataMaxima();

  const run = await pool.query(
    `INSERT INTO sync_runs (pagina_inicio, pagina_fim) VALUES ($1, $2) RETURNING id`,
    [paginaInicio, paginaFim]
  );
  const runId = run.rows[0].id;

  const stats = {
    runId,
    paginas: 0,
    blocos: 0,
    drawsInseridos: 0,
    drawsAtualizados: 0,
    resultadosInseridos: 0,
    resultadosCorrigidos: 0,
    datasInvalidas: [],
    sessoesDesconhecidas: {},
    erros: []
  };

  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) { cheerio = null; }

  try {
    for (let pg = paginaInicio; pg <= paginaFim; pg++) {
      let html;
      try {
        html = await buscarPagina(pg);
      } catch (e) {
        stats.erros.push({ pagina: pg, erro: e.message });
        break; // rede/problema na fonte: para em vez de martelar
      }

      const todos = extrairBlocos(html, { cheerio });
      if (!todos.length && pg < PAGINA_MAXIMA_CONHECIDA) break; // fim do histórico

      stats.paginas++;

      // Validação de dados (seção 6): data dentro do intervalo conhecido e
      // sessão oficial. O que falha NÃO é gravado nem "consertado".
      const blocos = [];
      for (const b of todos) {
        if (!b.dataISO || b.numeros.length !== 10) continue;
        if (b.dataISO < DATA_MINIMA || b.dataISO > maxData) {
          stats.datasInvalidas.push({ pagina: pg, extracao: b.extracao, data: b.data, sessao: b.sessao });
          continue;
        }
        if (!sessoes[b.sessao]) {
          stats.sessoesDesconhecidas[b.sessao] = (stats.sessoesDesconhecidas[b.sessao] || 0) + 1;
          continue;
        }
        blocos.push(b);
      }
      if (!blocos.length) continue;

      try {
        await gravarPagina(pool, blocos, sessoes, fonte, pg, stats);
      } catch (e) {
        stats.erros.push({ pagina: pg, erro: e.message });
      }

      if (pg < paginaFim) await dormir(ATRASO_ENTRE_PAGINAS_MS);
    }

    await pool.query(
      `UPDATE sync_runs SET pages_fetched = $1, draws_inseridos = $2, draws_atualizados = $3,
        resultados_inseridos = $4, resultados_corrigidos = $5, erros_json = $6,
        status = $7, finished_at = now() WHERE id = $8`,
      [stats.paginas, stats.drawsInseridos, stats.drawsAtualizados,
       stats.resultadosInseridos, stats.resultadosCorrigidos,
       JSON.stringify({ erros: stats.erros, datasInvalidas: stats.datasInvalidas }),
       stats.erros.length ? 'DONE_WITH_ERRORS' : 'DONE', runId]
    );

    await pool.query(
      `INSERT INTO audit_events (event_type, payload_json) VALUES ('SYNC', $1)`,
      [JSON.stringify({
        runId,
        paginas: stats.paginas,
        blocos: stats.blocos,
        drawsInseridos: stats.drawsInseridos,
        drawsAtualizados: stats.drawsAtualizados,
        resultadosInseridos: stats.resultadosInseridos,
        resultadosCorrigidos: stats.resultadosCorrigidos,
        datasInvalidas: stats.datasInvalidas,
        sessoesDesconhecidas: stats.sessoesDesconhecidas,
        erros: stats.erros
      })]
    );
  } catch (e) {
    await pool.query(
      `UPDATE sync_runs SET status = 'FAILED', erros_json = $1, finished_at = now() WHERE id = $2`,
      [JSON.stringify([{ erro: e.message }]), runId]
    );
    throw e;
  }

  return stats;
}

// Grava todos os blocos de UMA página numa única transação, em lote.
async function gravarPagina(pool, blocos, sessoes, fonte, pagina, stats) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const datas = blocos.map(b => b.dataISO);
    const sids = blocos.map(b => sessoes[b.sessao]);

    // 1) Quais draws já existem para (data, sessão) desta página?
    const existentes = await client.query(
      `SELECT d.id, to_char(d.draw_date, 'YYYY-MM-DD') AS dt, d.session_id
       FROM draws d
       JOIN unnest($1::text[], $2::int[]) AS u(dt, sid)
         ON d.draw_date = u.dt::date AND d.session_id = u.sid`,
      [datas, sids]
    );
    const mapaDraws = {};
    existentes.rows.forEach(r => { mapaDraws[`${r.dt}|${r.session_id}`] = r.id; });

    // 2) Insere os que faltam (lote).
    const faltantesDt = [];
    const faltantesSid = [];
    const faltantesHora = [];
    for (let i = 0; i < blocos.length; i++) {
      const b = blocos[i];
      const chave = `${b.dataISO}|${sids[i]}`;
      if (mapaDraws[chave] !== undefined) continue;
      faltantesDt.push(b.dataISO);
      faltantesSid.push(sids[i]);
      faltantesHora.push(`${b.dataISO}T${HORA_OFICIAL[b.sessao]}`);
    }
    if (faltantesDt.length) {
      const novos = await client.query(
        `INSERT INTO draws (draw_date, session_id, event_datetime, temporal_source, source, is_time_official)
         SELECT d.dt::date, d.sid, d.ev::timestamptz, 'OFFICIAL_SCHEDULE', $1, true
         FROM unnest($2::text[], $3::int[], $4::text[]) AS d(dt, sid, ev)
         RETURNING id, to_char(draw_date, 'YYYY-MM-DD') AS dt, session_id`,
        [fonte, faltantesDt, faltantesSid, faltantesHora]
      );
      novos.rows.forEach(r => { mapaDraws[`${r.dt}|${r.session_id}`] = r.id; });
      stats.drawsInseridos += novos.rows.length;
    }

    // 3) Resultados já gravados desses draws.
    const ids = Object.values(mapaDraws);
    const resExistentes = await client.query(
      `SELECT draw_id, position, number FROM draw_results WHERE draw_id = ANY($1::bigint[])`,
      [ids]
    );
    const mapaRes = {};
    resExistentes.rows.forEach(r => { mapaRes[`${r.draw_id}|${r.position}`] = r.number; });

    // 4) Separa inserções e correções.
    const insDt = [], insPos = [], insNum = [];
    const corId = [], corPos = [], corNum = [], corAntigo = [];
    const correcoes = [];
    let algumAtualizado = false;

    blocos.forEach((b, i) => {
      const drawId = mapaDraws[`${b.dataISO}|${sids[i]}`];
      b.numeros.forEach((num, idx) => {
        const pos = idx + 1;
        const atual = mapaRes[`${drawId}|${pos}`];
        if (atual === undefined) {
          insDt.push(drawId); insPos.push(pos); insNum.push(num);
        } else if (atual !== num) {
          corId.push(drawId); corPos.push(pos); corNum.push(num); corAntigo.push(atual);
          correcoes.push({ data: b.dataISO, sessao: b.sessao, pos, antigo: atual, novo: num });
          algumAtualizado = true;
        }
      });
    });

    // 5) Aplica em lote.
    if (insDt.length) {
      await client.query(
        `INSERT INTO draw_results (draw_id, position, number)
         SELECT v.draw_id, v.pos, v.num::char(4)
         FROM unnest($1::bigint[], $2::int[], $3::text[]) AS v(draw_id, pos, num)
         ON CONFLICT (draw_id, position) DO NOTHING`,
        [insDt, insPos, insNum]
      );
      stats.resultadosInseridos += insDt.length;
      algumAtualizado = true;
    }
    if (corId.length) {
      await client.query(
        `UPDATE draw_results dr SET number = v.num::char(4)
         FROM unnest($1::bigint[], $2::int[], $3::text[]) AS v(draw_id, pos, num)
         WHERE dr.draw_id = v.draw_id AND dr.position = v.pos AND dr.number IS DISTINCT FROM v.num::char(4)`,
        [corId, corPos, corNum]
      );
      stats.resultadosCorrigidos += corId.length;
      algumAtualizado = true;
    }

    if (algumAtualizado) stats.drawsAtualizados++;

    // 6) Auditoria das correções (a fonte mudou um número já gravado).
    if (correcoes.length) {
      await client.query(
        `INSERT INTO audit_events (event_type, payload_json) VALUES ('CORRECTION', $1)`,
        [JSON.stringify({ origem: 'FONTE_OFICIAL', pagina, correcoes })]
      );
    }

    stats.blocos += blocos.length;
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { sincronizarOficial, ATRASO_ENTRE_PAGINAS_MS, HORA_OFICIAL, DATA_MINIMA };
