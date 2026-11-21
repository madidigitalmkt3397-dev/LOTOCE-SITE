// Busca DIAS DE FRONTEIRA onde dois esquemas de rótulo convivem na mesma
// data. Se a mesma data aparece como "Primeira Extração" E "Extração Manhã"
// com os mesmos números, o mapeamento deixa de ser suposição e vira prova.
//
// Fronteiras conhecidas (varredura das 252 páginas):
//   pg 187  -> moderno  <-> ordinal   (15/07/2021 .. 31/07/2021)
//   pg 233  -> ordinal  <-> horário   (17/01/2019 .. 14/02/2019)
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

function eraDe(r) {
  const n = (r || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().trim().replace(/^['"]+/, '').replace(/^E?X?TRACAO\s*/, '').trim();
  if (/^9:00|^4:00/.test(n)) return 'HORA';
  if (/^PRIMEIRA|^RIMEIRA/.test(n)) return 'ORDINAL_P';
  if (/^SEGUNDA|^EGUNDA/.test(n)) return 'ORDINAL_S';
  if (/^(DA )?(MANHA|TARDE|NOITE|TARDE)/.test(n)) return 'MODERNA';
  return 'OUTRO:' + r;
}

async function varrerFaixa(pgIni, pgFim, etiqueta) {
  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  console.log(`\n========== ${etiqueta} (pg ${pgIni}..${pgFim}) ==========`);
  const diasMistos = [];

  for (let pg = pgIni; pg <= pgFim; pg++) {
    let html;
    try { html = await buscarPagina(pg); } catch (e) { console.log(`pg ${pg}: FALHA ${e.message}`); continue; }
    const blocos = extrairBlocos(html, { cheerio });

    const porData = new Map();
    blocos.forEach(b => {
      if (!b.dataISO) return;
      if (!porData.has(b.dataISO)) porData.set(b.dataISO, []);
      porData.get(b.dataISO).push({ era: eraDe(b.extracao), rotulo: b.extracao, nums: b.numeros });
    });

    for (const [d, itens] of porData) {
      const eras = [...new Set(itens.map(x => x.era))];
      if (eras.length > 1) diasMistos.push({ pg, d, itens });
    }
    await new Promise(r => setTimeout(r, 300));
  }

  console.log(`dias com ERA MISTA: ${diasMistos.length}`);
  diasMistos.forEach(({ pg, d, itens }) => {
    console.log(`\n  >>> pg ${pg}  ${d}`);
    itens.forEach(x => console.log(`      ${x.era.padEnd(12)} "${x.rotulo}"  1º=${x.nums[0]}  [${x.nums.slice(0, 4).join(',')}]`));
    const porEra = {};
    itens.forEach(x => { (porEra[x.era] = porEra[x.era] || []).push(x); });
    const chaves = Object.keys(porEra);
    for (let i = 0; i < chaves.length; i++) {
      for (let j = i + 1; j < chaves.length; j++) {
        const a = porEra[chaves[i]][0], b = porEra[chaves[j]][0];
        const igual1o = a.nums[0] === b.nums[0];
        const iguais = JSON.stringify(a.nums) === JSON.stringify(b.nums);
        console.log(`      => ${chaves[i]} vs ${chaves[j]}: mesmo 1º prêmio=${igual1o} | mesmos 10=${iguais}`);
      }
    }
  });

  return diasMistos.length;
}

async function main() {
  const total = await varrerFaixa(183, 192, 'FRONTEIRA MODERNO <-> ORDINAL');
  await varrerFaixa(229, 237, 'FRONTEIRA ORDINAL <-> HORÁRIO');
  console.log(`\nTOTAL de dias mistos: ${total}`);
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
