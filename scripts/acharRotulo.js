// Procura um rotulo especifico na fonte oficial e mostra o bloco inteiro
// (data + 10 numeros), para decidir se o rotulo deve ser mapeado ou rejeitado.
//
// Uso: node --env-file=.env scripts/acharRotulo.js "Bilhete" 230 252
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

async function main() {
  const alvo = (process.argv[2] || '').toLowerCase();
  const ini = parseInt(process.argv[3] || '230', 10);
  const fim = parseInt(process.argv[4] || '252', 10);
  if (!alvo) { console.error('Uso: acharRotulo.js <trecho> [pgIni] [pgFim]'); process.exit(1); }

  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  let achados = 0;
  for (let pg = ini; pg <= fim; pg++) {
    let html;
    try { html = await buscarPagina(pg); } catch (e) { continue; }
    const blocos = extrairBlocos(html, { cheerio });
    for (const b of blocos) {
      if ((b.extracao || '').toLowerCase().includes(alvo)) {
        achados++;
        console.log(`\n===== pg ${pg} =====`);
        console.log(`  rotulo raw : "${b.extracao}"`);
        console.log(`  sessao     : ${b.sessao}`);
        console.log(`  data       : ${b.data}  (${b.dataISO})`);
        console.log(`  numeros    : [${b.numeros.join(',')}]`);
      }
    }
    await new Promise(r => setTimeout(r, 300));
  }
  console.log(achados ? `\nTotal: ${achados}` : `\nNenhum rotulo com "${alvo}" nas paginas ${ini}..${fim}`);
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
