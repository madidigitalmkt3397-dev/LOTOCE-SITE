// Remove draws com data fora do intervalo conhecido (typo da fonte oficial)
// e marca sync_runs órfãos como interrompidos. Uso local de manutenção.
const { Pool } = require('pg');

async function main() {
  const p = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  const ruins = await p.query(
    `DELETE FROM draws WHERE draw_date < '2018-01-01'::date OR draw_date > now()::date + 2
     RETURNING id, draw_date::text`
  );
  console.log('Removidos (typo da fonte):', JSON.stringify(ruins.rows));

  const runs = await p.query(
    `UPDATE sync_runs SET status = 'INTERRUPTED', finished_at = now(), erros_json = $1
     WHERE status = 'RUNNING' RETURNING id`,
    [JSON.stringify([{ erro: 'execução interrompida (timeout local)' }])]
  );
  console.log('Syncs marcados como interrompidos:', JSON.stringify(runs.rows));

  const total = await p.query('SELECT count(*)::int n FROM draws');
  console.log('Sorteios restantes:', total.rows[0].n);

  await p.end();
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
