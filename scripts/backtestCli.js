// Backtest via CLI — mostra o relatório no terminal.
// Uso: node --env-file=.env scripts/backtestCli.js [topK] [janela] [passo] [ultimos]
const { Pool } = require('pg');
const { carregarSerie } = require('../lib/serie');
const { rodarBacktest } = require('../lib/backtest');

const topK = parseInt(process.argv[2], 10) || 10;
const janela = parseInt(process.argv[3], 10) || 500;
const passo = parseInt(process.argv[4], 10) || 1;
const ultimos = process.argv[5] ? parseInt(process.argv[5], 10) : null;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

(async () => {
  const serie = await carregarSerie(pool);
  console.log(`Série: ${serie.length} sorteios (${serie[0].data} → ${serie[serie.length - 1].data})`);
  const t0 = Date.now();
  const r = rodarBacktest(serie, { topK, janela, passo, ultimos });
  const ms = Date.now() - t0;
  if (r.erro) { console.log('ERRO:', r.erro); return; }

  console.log(`\nBacktest: ${r.nAvaliacoes} avaliações (${r.periodo.de} → ${r.periodo.ate}) em ${ms} ms`);
  console.log(`Aquecimento: ${r.config.aquecimento} sorteios | topK=${topK} janela=${janela} passo=${passo}`);
  console.log(`Esperado teórico (aleatório puro): ≥1 prêmio = ${(r.esperadoTeorico.algumPremio * 100).toFixed(3)}% | 1º prêmio = ${(r.esperadoTeorico.primeiroPremio * 100).toFixed(3)}%`);

  console.log('\nMotor                 | acertos≥1  taxa     IC95%            lift    p-valor  veredito');
  for (const m of r.motores) {
    const ic = `${(m.icAlgum[0] * 100).toFixed(2)}-${(m.icAlgum[1] * 100).toFixed(2)}%`;
    const c = m.comparacaoAoAleatorio;
    console.log(
      `${m.nome.padEnd(21)} | ${String(m.acertosAlgum).padStart(4)}/${m.n}  ` +
      `${(m.taxaAlgum * 100).toFixed(3).padStart(6)}%  ${ic.padEnd(15)} ` +
      `${(c.lift != null ? c.lift.toFixed(2) : '  -').padStart(5)}   ` +
      `${(c.pValor != null ? c.pValor.toFixed(3) : '  -').padStart(6)}   ${c.veredito}`
    );
  }
  await pool.end();
})().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
