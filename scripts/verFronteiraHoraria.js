// Mostra a fronteira ORDINAL <-> HORÁRIO (pg 233) dia a dia.
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

function eraDe(r) {
  const n = (r || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().trim().replace(/^['"]+/, '').replace(/^E?X?TRACAO\s*/, '').trim();
  if (/^9:00|^4:00/.test(n)) return 'HORA';
  if (/^PRIMEIRA|^RIMEIRA/.test(n)) return 'ORD_P';
  if (/^SEGUNDA|^EGUNDA/.test(n)) return 'ORD_S';
  if (/^(DA\s+)?(MANHA|TARDE|NOITE)/.test(n)) return 'MOD';
  return 'OUTRO';
}

async function main() {
  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  for (let pg = 231; pg <= 235; pg++) {
    const html = await buscarPagina(pg);
    const blocos = extrairBlocos(html, { cheerio });
    const porData = new Map();
    blocos.forEach(b => {
      const d = b.dataISO || b.data || '?';
      if (!porData.has(d)) porData.set(d, []);
      porData.get(d).push(b);
    });

    console.log(`\n===== PG ${pg} — ${blocos.length} blocos, ${porData.size} dias =====`);
    for (const [d, itens] of porData) {
      const desc = itens.map(b => `${eraDe(b.extracao)}:"${b.extracao}"=${b.numeros[0]}`).join('  ');
      const eras = new Set(itens.map(b => eraDe(b.extracao)));
      const marca = eras.size > 1 ? '  <== ERAS MISTAS' : '';
      console.log(`  ${d} [${itens.length}]  ${desc}${marca}`);
    }
    await new Promise(r => setTimeout(r, 300));
  }
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
