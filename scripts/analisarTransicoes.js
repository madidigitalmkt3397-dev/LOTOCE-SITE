// Analisa as transições entre os três esquemas de rótulo da fonte.
//
// Classifica por ESQUEMA (não por rótulo individual):
//   MOD  = "Extração Manhã/Tarde/Noite/..."     (moderno)
//   ORD  = "Primeira/Segunda Extração"          (ordinal)
//   HOR  = "9:00" / "4:00"                      (horário)
//
// Reporta:
//   1. dias em que DOIS ESQUEMAS DIFERENTES convivem  <- evidência real
//   2. distribuição de sorteios/dia por esquema
//   3. primeira/última data de cada esquema na faixa
//
// Uso: node --env-file=.env scripts/analisarTransicoes.js 175 195
//      node --env-file=.env scripts/analisarTransicoes.js 228 240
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
  const ini = parseInt(process.argv[2], 10);
  const fim = parseInt(process.argv[3], 10);
  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  const mistos = [];
  const porEsquema = { MOD: [], ORD: [], HOR: [], '???': [] };
  const sorteiosPorDia = { MOD: new Map(), ORD: new Map(), HOR: new Map(), '???': new Map() };

  for (let pg = ini; pg <= fim; pg++) {
    let html;
    try { html = await buscarPagina(pg); } catch (e) { console.log(`pg ${pg}: FALHA ${e.message}`); continue; }
    const blocos = extrairBlocos(html, { cheerio });

    const porData = new Map();
    blocos.forEach(b => {
      const d = b.dataISO || b.data || '?';
      const e = esquemaDe(b.extracao);
      if (!porData.has(d)) porData.set(d, []);
      porData.get(d).push({ e, rot: b.extracao, nums: b.numeros });
      porEsquema[e].push({ pg, d, rot: b.extracao });
      if (!sorteiosPorDia[e].has(d)) sorteiosPorDia[e].set(d, 0);
      sorteiosPorDia[e].set(d, sorteiosPorDia[e].get(d) + 1);
    });

    for (const [d, itens] of porData) {
      const esquemas = [...new Set(itens.map(x => x.e))];
      if (esquemas.length > 1) mistos.push({ pg, d, itens, esquemas });
    }
    await new Promise(r => setTimeout(r, 300));
  }

  console.log(`\n########## FAIXA pg ${ini}..${fim} ##########`);

  console.log('\n--- 1. DIAS COM DOIS ESQUEMAS DIFERENTES (evidência real) ---');
  if (!mistos.length) console.log('  nenhum');
  mistos.forEach(({ pg, d, itens, esquemas }) => {
    console.log(`\n  pg ${pg}  ${d}  [esquemas: ${esquemas.join(' + ')}]`);
    itens.forEach(x => console.log(`      ${x.e}  "${x.rot}"  1º=${x.nums[0]}  [${x.nums.slice(0, 5).join(',')}]`));
  });

  console.log('\n--- 2. SORTEIOS/DIA POR ESQUEMA ---');
  for (const e of ['MOD', 'ORD', 'HOR', '???']) {
    const m = sorteiosPorDia[e];
    if (!m.size) continue;
    const contagem = {};
    m.forEach(v => { contagem[v] = (contagem[v] || 0) + 1; });
    const dist = Object.entries(contagem).sort((a, b) => a[0] - b[0])
      .map(([k, v]) => `${k} sorteios/dia em ${v} dias`).join(' | ');
    console.log(`  ${e}: ${m.size} dias — ${dist}`);
  }

  console.log('\n--- 3. PERÍODO DE CADA ESQUEMA NA FAIXA ---');
  for (const e of ['MOD', 'ORD', 'HOR', '???']) {
    const arr = porEsquema[e];
    if (!arr.length) continue;
    const datas = arr.map(x => x.d).sort();
    console.log(`  ${e}: ${arr.length} blocos | ${datas[0]} -> ${datas[datas.length - 1]}`);
  }

  console.log('\n--- 4. RÓTULOS DO ESQUEMA ??? (se houver) ---');
  const desconhecidos = {};
  porEsquema['???'].forEach(x => { desconhecidos[x.rot] = (desconhecidos[x.rot] || 0) + 1; });
  if (!Object.keys(desconhecidos).length) console.log('  nenhum');
  Object.entries(desconhecidos).forEach(([k, v]) => console.log(`  "${k}": ${v}`));
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
