// Verdade do banco: distribuição por mês/era e por sessão.
const { Pool } = require('pg');

async function main() {
  const p = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

  const r = await p.query(`SELECT count(*)::int n, min(draw_date)::text mn, max(draw_date)::text mx FROM draws`);
  console.log('TOTAL:', JSON.stringify(r.rows[0]));

  const porAno = await p.query(
    `SELECT to_char(draw_date,'YYYY') ano, count(*)::int n,
            min(draw_date)::text mn, max(draw_date)::text mx
     FROM draws GROUP BY 1 ORDER BY 1`);
  console.log('POR_ANO:');
  porAno.rows.forEach(x => console.log(`   ${x.ano}: ${x.n} sorteios (${x.mn} .. ${x.mx})`));

  const lacunas = await p.query(
    `WITH meses AS (
       SELECT DISTINCT to_char(draw_date,'YYYY-MM') m FROM draws
     ), seq AS (
       SELECT to_char(generate_series('2018-01-01'::date, '2026-11-01'::date, '1 month'), 'YYYY-MM') m
     )
     SELECT s.m FROM seq s LEFT JOIN meses x ON x.m = s.m
     WHERE x.m IS NULL ORDER BY s.m`);
  console.log('MESES_SEM_DADOS_NO_BANCO:', lacunas.rows.map(x => x.m).join(', ') || 'nenhum');

  const porSessaoAno = await p.query(
    `SELECT to_char(d.draw_date,'YYYY') ano, sc.code, count(*)::int n
     FROM draws d JOIN sessions_config sc ON sc.id = d.session_id
     GROUP BY 1,2 ORDER BY 1,2`);
  console.log('POR_ANO_SESSAO:');
  porSessaoAno.rows.forEach(x => console.log(`   ${x.ano} ${x.code}: ${x.n}`));

  // Origem dos dados
  const porFonte = await p.query(
    `SELECT source, temporal_source, count(*)::int n FROM draws GROUP BY 1,2`);
  console.log('POR_FONTE:', JSON.stringify(porFonte.rows));

  // O draw estranho de 2020-07
  const estranho = await p.query(
    `SELECT d.id, d.draw_date::text dt, sc.code, d.source,
            (SELECT json_agg(number ORDER BY position) FROM draw_results WHERE draw_id = d.id) nums
     FROM draws d JOIN sessions_config sc ON sc.id = d.session_id
     WHERE d.draw_date BETWEEN '2020-01-01' AND '2021-07-14' ORDER BY d.draw_date`);
  console.log('DRAWS_2020_ATE_TRANSICAO:', JSON.stringify(estranho.rows, null, 1));

  await p.end();
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
