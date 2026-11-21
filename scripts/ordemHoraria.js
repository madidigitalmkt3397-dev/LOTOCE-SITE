// Verifica a ORDEM dos blocos dentro de cada dia na era "Horária" (9:00 / 4:00).
//
// A fonte lista os blocos do mais recente para o mais antigo (verificado na
// era moderna: Noite -> Tarde -> Manha, ou seja 19h -> 14h -> 11h).
// Se em todos os dias "4:00" aparece ANTES de "9:00", entao 4:00 e o sorteio
// MAIS TARDE do dia -> 16h, nao 4h da madrugada.
//
// Uso: node --env-file=.env scripts/ordemHoraria.js 240 252
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

async function main() {
  const ini = parseInt(process.argv[2] || '240', 10);
  const fim = parseInt(process.argv[3] || '252', 10);
  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  const ordens = {};   // "4:00,9:00" -> contagem
  const exemplos = [];

  for (let pg = ini; pg <= fim; pg++) {
    let html;
    try { html = await buscarPagina(pg); } catch (e) { console.log(`pg ${pg}: FALHA`); continue; }
    const blocos = extrairBlocos(html, { cheerio });

    const porData = new Map();
    blocos.forEach(b => {
      const d = b.dataISO || '?';
      if (!porData.has(d)) porData.set(d, []);
      porData.get(d).push(b.extracao);
    });

    for (const [d, rotulos] of porData) {
      if (rotulos.length < 2) continue;
      const chave = rotulos.join(' , ');
      ordens[chave] = (ordens[chave] || 0) + 1;
      if (exemplos.length < 6) exemplos.push({ pg, d, rotulos });
    }
    await new Promise(r => setTimeout(r, 300));
  }

  console.log(`\n===== ORDEM DOS BLOCOS DENTRO DO DIA (pg ${ini}..${fim}) =====`);
  Object.entries(ordens).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => {
    console.log(`  ${String(v).padStart(4)}x  ${k}`);
  });

  console.log('\n===== EXEMPLOS (ordem do HTML) =====');
  exemplos.forEach(x => console.log(`  pg ${x.pg}  ${x.d}:  ${x.rotulos.join('  ->  ')}`));

  // quantos dias tem os dois rotulos?
  const total = Object.values(ordens).reduce((a, b) => a + b, 0);
  console.log(`\n  dias com 2+ rotulos: ${total}`);
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
