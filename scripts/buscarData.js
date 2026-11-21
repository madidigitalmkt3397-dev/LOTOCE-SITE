// Busca uma data especifica na fonte oficial e mostra todos os blocos,
// na ordem do HTML. Serve para conferir contra um resultado publicado
// por terceiros (ex.: Portal Canaã).
//
// Uso: node --env-file=.env scripts/buscarData.js 2018-12-24
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

async function main() {
  const alvo = process.argv[2];
  if (!alvo) { console.error('Uso: buscarData.js AAAA-MM-DD'); process.exit(1); }

  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  const achados = [];
  const ini = parseInt(process.argv[3] || '230', 10);
  const fim = parseInt(process.argv[4] || '246', 10);

  for (let pg = ini; pg <= fim; pg++) {
    let html;
    try { html = await buscarPagina(pg); } catch (e) { continue; }
    const blocos = extrairBlocos(html, { cheerio });
    const tem = blocos.filter(b => b.dataISO === alvo);
    if (tem.length) achados.push({ pg, tem });
    await new Promise(r => setTimeout(r, 300));
  }

  if (!achados.length) {
    console.log(`Nenhum bloco de ${alvo} nas paginas 225..252`);
    return;
  }

  achados.forEach(({ pg, tem }) => {
    console.log(`\n===== ${alvo} — pg ${pg} — ${tem.length} blocos (ordem do HTML) =====`);
    tem.forEach(b => {
      console.log(`  rotulo="${b.extracao}"`);
      console.log(`    numeros=[${b.numeros.join(',')}]`);
    });
  });
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
