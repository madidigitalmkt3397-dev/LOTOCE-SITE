// Lê o evento SYNC do backfill completo e mostra as sessões desconhecidas.
const { Pool } = require('pg');

async function main() {
  const p = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  const r = await p.query(
    `SELECT id, created_at::text ts, payload_json FROM audit_events
     WHERE event_type = 'SYNC' ORDER BY id DESC LIMIT 1`
  );

  if (!r.rows.length) { console.log('Nenhum evento SYNC.'); return; }

  const ev = r.rows[0];
  const pl = ev.payload_json;
  console.log('EVENTO', ev.id, ev.ts);
  console.log('runId:', pl.runId, '| paginas:', pl.paginas, '| blocos:', pl.blocos);
  console.log('drawsInseridos:', pl.drawsInseridos, '| drawsAtualizados:', pl.drawsAtualizados);
  console.log('resultadosInseridos:', pl.resultadosInseridos, '| resultadosCorrigidos:', pl.resultadosCorrigidos);

  console.log('\n=== SESSÕES DESCONHECIDAS (completas) ===');
  const desconhecidas = pl.sessoesDesconhecidas || {};
  const chaves = Object.keys(desconhecidas).sort((a, b) => desconhecidas[b] - desconhecidas[a]);
  let soma = 0;
  chaves.forEach(k => { console.log(`  ${k}: ${desconhecidas[k]}`); soma += desconhecidas[k]; });
  console.log(`  TOTAL desconhecidas: ${soma}`);

  console.log('\n=== DATAS INVÁLIDAS ===');
  (pl.datasInvalidas || []).forEach(d => console.log(`  pg ${d.pagina}: ${d.extracao} "${d.data}"`));

  await p.end();
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
