// Localiza a origem do draw fantasma de 2020-07-15 (o único de 2020 no banco).
// Varre a fonte procurando os números dele e mostra o bloco de origem.
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');
const { Pool } = require('pg');

async function main() {
  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  const p = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  const g = await p.query(
    `SELECT d.id, d.draw_date::text dt, sc.code, d.event_datetime::text ev, d.source,
            (SELECT json_agg(number ORDER BY position) FROM draw_results WHERE draw_id = d.id) nums
     FROM draws d JOIN sessions_config sc ON sc.id = d.session_id
     WHERE d.draw_date < '2021-07-01'`
  );
  console.log('=== DRAWS ANTES DE JUL/2021 ===');
  console.log(JSON.stringify(g.rows, null, 1));

  if (!g.rows.length) { await p.end(); return; }

  const alvos = g.rows[0].nums;
  const primeiro = alvos[0];

  // Procura na fonte: primeiro o 1º prêmio em qualquer página, depois refina.
  console.log(`\nProcurando "1º prêmio ${primeiro}" na fonte...`);
  for (let pg = 1; pg <= 252; pg++) {
    const html = await buscarPagina(pg);
    const blocos = extrairBlocos(html, { cheerio });
    const achou = blocos.filter(b => b.numeros.includes(primeiro));
    for (const b of achou) {
      const mesmo = JSON.stringify(b.numeros) === JSON.stringify(alvos);
      console.log(`  pg ${pg}: ${b.data} "${b.extracao}" nums=${b.numeros.join(',')}` +
        (mesmo ? '  <== MATCH EXATO' : ''));
    }
    if (pg % 40 === 0) console.log(`  ... pg ${pg}`);
    await new Promise(r => setTimeout(r, 250));
  }

  await p.end();
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
