// Aplica schema.sql no banco configurado em DATABASE_URL (idempotente).
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

async function main() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false }
  });
  try {
    await pool.query(sql);
    const { rows } = await pool.query('SELECT code, label, sort_order FROM sessions_config ORDER BY sort_order');
    console.log('Schema aplicado com sucesso.');
    console.log('Sessões oficiais:', rows.map(r => `${r.sort_order}. ${r.code} (${r.label})`).join(' | '));
  } finally {
    await pool.end();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
