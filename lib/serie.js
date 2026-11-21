// =====================================================================
// SÉRIE — carregamento ordenado dos sorteios para análise/previsão
// =====================================================================
// Uma "série" é a sequência cronológica de sorteios:
//   [{ id, data, sessao, dt, nums: ['8626', ...10 números] }, ...]
// Nada é inventado aqui: só o que existe em draws/draw_results.
// =====================================================================

/**
 * Carrega a série completa (ou filtrada por sessão) em ordem cronológica.
 * @param {object} pool - Pool do pg
 * @param {object} opts - { sessao?: 'MANHA'|..., limite?: number }
 *                        `limite` mantém os N sorteios MAIS RECENTES.
 */
async function carregarSerie(pool, { sessao = null, limite = null } = {}) {
  const params = [];
  let where = '';
  if (sessao) {
    params.push(sessao);
    where = `WHERE sc.code = $${params.length}`;
  }

  const { rows } = await pool.query(
    `SELECT d.id, to_char(d.draw_date, 'YYYY-MM-DD') AS data, sc.code AS sessao,
            d.event_datetime AS dt, dr.position, dr.number
     FROM draws d
     JOIN sessions_config sc ON sc.id = d.session_id
     JOIN draw_results dr ON dr.draw_id = d.id
     ${where}
     ORDER BY d.event_datetime, dr.position`,
    params
  );

  const porId = new Map();
  for (const r of rows) {
    let d = porId.get(r.id);
    if (!d) {
      d = { id: r.id, data: r.data, sessao: r.sessao, dt: r.dt, nums: [] };
      porId.set(r.id, d);
    }
    d.nums.push(r.number);
  }

  let serie = [...porId.values()];
  if (limite && serie.length > limite) serie = serie.slice(-limite);
  return serie;
}

module.exports = { carregarSerie };
