// Coleta o histórico oficial de https://lotece.com.br/resultados
//
// Uso:
//   npm run sync -- --de 1 --ate 10     # páginas 1..10 (mais recentes)
//   npm run sync                        # página 1 (hoje)
//   npm run sync -- --tudo              # histórico completo (pg 1..252, ~2 min)
//
// A fonte é percorrida de forma sequencial e cortês (350 ms entre páginas).
// Cada execução fica registrada em sync_runs e gerar eventos CORRECTION na
// auditoria caso a fonte oficial tenha corrigido um número já gravado.
const { sincronizarOficial } = require('../lib/syncOficial');
const { PAGINA_MAXIMA_CONHECIDA } = require('../lib/fonteOficial');
const { Pool } = require('pg');

function lerArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tudo') out.tudo = true;
    if (args[i] === '--de') out.de = parseInt(args[++i], 10);
    if (args[i] === '--ate') out.ate = parseInt(args[++i], 10);
  }
  return out;
}

async function main() {
  const a = lerArgs();
  const paginaInicio = a.de || 1;
  const paginaFim = a.tudo ? PAGINA_MAXIMA_CONHECIDA : (a.ate || a.de || 1);

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL?.includes('localhost') ? false : { rejectUnauthorized: false }
  });

  console.log(`Sincronizando páginas ${paginaInicio}..${paginaFim} da fonte oficial...`);
  try {
    const stats = await sincronizarOficial(pool, { paginaInicio, paginaFim });
    console.log(JSON.stringify({
      runId: stats.runId,
      paginas: stats.paginas,
      blocos: stats.blocos,
      drawsInseridos: stats.drawsInseridos,
      drawsAtualizados: stats.drawsAtualizados,
      resultadosInseridos: stats.resultadosInseridos,
      resultadosCorrigidos: stats.resultadosCorrigidos,
      sessoesDesconhecidas: stats.sessoesDesconhecidas,
      erros: stats.erros
    }, null, 2));
    const { rows } = await pool.query(
      'SELECT count(*)::int AS total FROM draws'
    );
    console.log(`Total de sorteios no banco: ${rows[0].total}`);
  } finally {
    await pool.end();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
