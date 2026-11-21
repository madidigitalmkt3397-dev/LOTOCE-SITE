// Mostra TODOS os blocos de uma página, na ordem em que aparecem no HTML,
// com o esquema de cada rótulo. Sem filtro — para entender transições.
//
// Uso: node --env-file=.env scripts/verPagina.js 187
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

function esquemaDe(r) {
  const n = (r || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().trim().replace(/^['"]+/, '').replace(/^E?X?TRACAO\s*/, '').trim();
  if (/^9:00|^4:00/.test(n)) return 'HOR';
  if (/^PRIMEIRA|^RIMEIRA|^SEGUNDA|^EGUNDA/.test(n)) return 'ORD';
  if (/^(DA\s+)?(MANHA|TARDE|NOITE)/.test(n)) return 'MOD';
  return '???';
}

async function main() {
  const pg = parseInt(process.argv[2] || '187', 10);
  const html = await buscarPagina(pg);
  const blocos = extrairBlocos(html, { cheerio: require('cheerio') });

  console.log(`===== PG ${pg} — ${blocos.length} blocos (ordem do HTML) =====`);
  let anterior = null;
  blocos.forEach((b, i) => {
    const e = esquemaDe(b.extracao);
    const novaData = b.dataISO !== anterior;
    if (novaData) {
      const n = blocos.filter(x => x.dataISO === b.dataISO).length;
      console.log(`  --- ${b.dataISO} (${n} blocos) ---`);
      anterior = b.dataISO;
    }
    console.log(`    [${String(i).padStart(2)}] ${e}  "${b.extracao}"  1º=${b.numeros[0]}`);
  });

  // resumo por data
  console.log('\n===== RESUMO POR DATA =====');
  const porData = new Map();
  blocos.forEach(b => {
    const d = b.dataISO || '?';
    if (!porData.has(d)) porData.set(d, []);
    porData.get(d).push(b);
  });
  for (const [d, itens] of porData) {
    const esquemas = [...new Set(itens.map(x => esquemaDe(x.extracao)))];
    const marca = esquemas.length > 1 ? '  <== MISTO' : '';
    console.log(`  ${d} [${itens.length}] ${esquemas.join('+')}  ${itens.map(x => esquemaDe(x.extracao) + ':' + x.numeros[0]).join(' ')}${marca}`);
  }
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
