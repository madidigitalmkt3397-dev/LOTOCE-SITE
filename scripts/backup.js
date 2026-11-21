// Exporta a base completa para JSON (backup) em backups/<timestamp>.json
//
// Uso: npm run backup
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false }
  });

  try {
    const sessoes = await pool.query('SELECT * FROM sessions_config ORDER BY sort_order');
    const draws = await pool.query(
      `SELECT d.id, d.draw_date, sc.code AS sessao, d.source, d.temporal_source,
              d.is_time_official, d.event_datetime, d.imported_at,
              json_agg(json_build_object('position', dr.position, 'number', dr.number)
                       ORDER BY dr.position) AS resultados
       FROM draws d
       JOIN sessions_config sc ON sc.id = d.session_id
       JOIN draw_results dr ON dr.draw_id = d.id
       GROUP BY d.id, sc.code
       ORDER BY d.event_datetime`
    );
    const jobs = await pool.query(
      `SELECT id, kind, status, records_found, records_valid, records_invalid,
              duplicates_found, created_at, confirmed_at FROM import_jobs ORDER BY id`
    );
    const syncs = await pool.query('SELECT * FROM sync_runs ORDER BY id');

    const dump = {
      formato: 'LOTOCE-BACKUP-1',
      geradoEm: new Date().toISOString(),
      totalSorteios: draws.rows.length,
      sessoes: sessoes.rows,
      sorteios: draws.rows,
      importacoes: jobs.rows,
      sincronizacoes: syncs.rows
    };

    const dir = path.join(__dirname, '..', 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const arquivo = path.join(dir, `lotoce-backup-${Date.now()}.json`);
    fs.writeFileSync(arquivo, JSON.stringify(dump, null, 2), 'utf8');
    console.log(`Backup gravado: ${arquivo}`);
    console.log(`Sorteios exportados: ${draws.rows.length}`);
  } finally {
    await pool.end();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
