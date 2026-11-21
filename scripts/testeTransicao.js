// TESTE DECISIVO sobre a transição MOD <-> ORD (24/07/2021 .. 28/07/2021).
//
// As páginas 186 e 187 se sobrepõem em ~5 dias. Se o MESMO sorteio aparece
// nas duas páginas com rótulos de esquemas diferentes e os MESMOS números,
// então os esquemas são intercambiáveis e o mapeamento é evidência, não chute.
// Se os números DIFEREM, são sorteios distintos e NÃO se deve mapear.
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

function esquemaDe(r) {
  const n = (r || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().trim().replace(/^['"]+/, '').replace(/^E?X?TRACAO\s*/, '').trim();
  if (/^9:00|^4:00/.test(n)) return 'HOR';
  if (/^PRIMEIRA|^RIMEIRA|^SEGUNDA|^EGUNDA/.test(n)) return 'ORD';
  if (/^(DA\s+)?(MANHA|TARDE|NOITE)/.test(n)) return 'MOD';
  return '???';
}

async function carregar(pg) {
  const html = await buscarPagina(pg);
  return extrairBlocos(html, { cheerio: require('cheerio') });
}

async function main() {
  const datas = ['2021-07-24', '2021-07-25', '2021-07-26', '2021-07-27', '2021-07-28'];

  for (const pg of [186, 187]) {
    const blocos = await carregar(pg);
    const datasPg = [...new Set(blocos.map(b => b.dataISO))].sort();
    console.log(`\n===== PG ${pg}: ${blocos.length} blocos | ${datasPg[0]} .. ${datasPg[datasPg.length - 1]} =====`);
    blocos
      .filter(b => datas.includes(b.dataISO))
      .sort((a, b) => a.dataISO.localeCompare(b.dataISO))
      .forEach(b => console.log(`  ${b.dataISO}  ${esquemaDe(b.extracao).padEnd(4)} "${b.extracao}"  1º=${b.numeros[0]}  [${b.numeros.join(',')}]`));
    await new Promise(r => setTimeout(r, 300));
  }

  // Comparação par a par por (data)
  console.log('\n===== COMPARAÇÃO POR DATA =====');
  const [a, b] = [await carregar(186), await carregar(187)];
  for (const d of datas) {
    const em186 = a.filter(x => x.dataISO === d);
    const em187 = b.filter(x => x.dataISO === d);
    if (!em186.length && !em187.length) continue;
    console.log(`\n  ${d}`);
    em186.forEach(x => console.log(`    pg186 ${esquemaDe(x.extracao).padEnd(4)} "${x.extracao}"  [${x.numeros.join(',')}]`));
    em187.forEach(x => console.log(`    pg187 ${esquemaDe(x.extracao).padEnd(4)} "${x.extracao}"  [${x.numeros.join(',')}]`));

    // há números idênticos entre as páginas nesta data?
    const nums186 = new Set(em186.flatMap(x => x.numeros));
    const comuns = em187.flatMap(x => x.numeros).filter(n => nums186.has(n));
    const igual1o = em186.some(x => em187.some(y => x.numeros[0] === y.numeros[0]));
    console.log(`    -> 1º prêmio igual entre páginas? ${igual1o} | números em comum: ${comuns.length}`);
  }
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
