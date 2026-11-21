// Resumo do banco: sorteios por sessão, período e total.
const { Pool } = require('pg');

async function main() {
  const p = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  const r = await p.query(`
    SELECT sc.code, COUNT(*) AS draws,
           MIN(d.draw_date)::text AS ini, MAX(d.draw_date)::text AS fim
    FROM draws d
    JOIN sessions_config sc ON sc.id = d.session_id
    GROUP BY sc.code, sc.sort_order
    ORDER BY sc.sort_order`);

  console.log('=== SORTEIOS POR SESSÃO ===');
  r.rows.forEach(x => console.log(`  ${x.code.padEnd(10)} ${String(x.draws).padStart(6)} sorteios | ${x.ini} -> ${x.fim}`));

  const t = await p.query(`SELECT COUNT(*) AS total FROM draws`);
  console.log(`  TOTAL: ${t.rows[0].total}`);

  // cobertura mensal
  const m = await p.query(`
    SELECT to_char(draw_date, 'YYYY-MM') AS mes, COUNT(*) AS n
    FROM draws GROUP BY 1 ORDER BY 1`);
  const meses = m.rows;
  console.log(`\n=== COBERTURA MENSAL: ${meses.length} meses ===`);
  const esperado = [];
  let d = new Date(Date.UTC(2018, 0, 1));
  const fim = new Date(Date.UTC(2026, 10, 1));
  while (d <= fim) {
    esperado.push(d.toISOString().slice(0, 7));
    d = new Date(d.getTime());
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  const tem = new Set(meses.map(x => x.mes));
  const faltando = esperado.filter(x => !tem.has(x));
  console.log(`  meses presentes: ${esperado.length - faltando.length}/${esperado.length}`);
  console.log(`  faltando: ${faltando.length ? faltando.join(', ') : 'nenhum'}`);

  const fracos = meses.filter(x => x.n < 30);
  console.log(`  meses com <30 sorteios: ${fracos.length ? fracos.map(x => `${x.mes}=${x.n}`).join(', ') : 'nenhum'}`);

  await p.end();
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
