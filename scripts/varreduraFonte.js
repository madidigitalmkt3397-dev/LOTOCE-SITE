// Varre TODAS as páginas da fonte oficial e só classifica (não grava nada).
// Responde: total de blocos, pares (data,sessão) únicos, duplicidade entre
// páginas, e em quais páginas aparecem os rótulos desconhecidos.
const { buscarPagina, extrairBlocos } = require('../lib/fonteOficial');

const DELAY = 300;
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  let cheerio = null;
  try { cheerio = require('cheerio'); } catch (e) {}

  const totalPorRotulo = {};
  const paginasPorRotulo = {};
  const pares = new Map();          // data|sessao -> paginas que o trouxeram
  const blocosPorPagina = [];
  const datasInvalidas = [];

  for (let pg = 1; pg <= 252; pg++) {
    let html;
    try {
      html = await buscarPagina(pg);
    } catch (e) {
      console.log(`FALHA pg ${pg}: ${e.message}`);
      break;
    }
    const blocos = extrairBlocos(html, { cheerio });
    blocosPorPagina.push(blocos.length);

    for (const b of blocos) {
      totalPorRotulo[b.extracao] = (totalPorRotulo[b.extracao] || 0) + 1;
      (paginasPorRotulo[b.extracao] = paginasPorRotulo[b.extracao] || new Set()).add(pg);

      if (b.dataISO < '2018-01-01' || b.dataISO > '2027-01-01') {
        datasInvalidas.push({ pg, extracao: b.extracao, data: b.data });
        continue;
      }
      const chave = `${b.dataISO}|${b.sessao}`;
      if (!pares.has(chave)) pares.set(chave, []);
      pares.get(chave).push(pg);
    }
    if (pg % 25 === 0) console.log(`... pg ${pg}`);
    if (pg < 252) await dormir(DELAY);
  }

  const duplicados = [...pares.entries()].filter(([, pgs]) => pgs.length > 1);
  const somaBlocos = blocosPorPagina.reduce((a, b) => a + b, 0);

  console.log('\n=== RESUMO ===');
  console.log('blocosTotais:', somaBlocos);
  console.log('paresUnicosDataSessao:', pares.size);
  console.log('paresRepetidosEntrePaginas:', duplicados.length);
  if (duplicados.length) console.log('  exemplo:', JSON.stringify(duplicados.slice(0, 5)));
  console.log('blocosPorPagina min/max:', Math.min(...blocosPorPagina), Math.max(...blocosPorPagina));
  console.log('datasInvalidas:', JSON.stringify(datasInvalidas));

  console.log('\n=== RÓTULOS DA FONTE ===');
  Object.keys(totalPorRotulo).sort().forEach(r => {
    const pgs = [...paginasPorRotulo[r]].sort((a, b) => a - b);
    console.log(`"${r}": ${totalPorRotulo[r]} blocos | páginas ${pgs[0]}..${pgs[pgs.length - 1]} (${pgs.length} páginas)`);
  });

  // Cobertura por mês (para achar lacunas)
  const porMes = new Map();
  for (const chave of pares.keys()) {
    const mes = chave.slice(0, 7);
    porMes.set(mes, (porMes.get(mes) || 0) + 1);
  }
  const meses = [...porMes.keys()].sort();
  console.log('\n=== COBERTURA POR MÊS (primeiros/últimos e lacunas) ===');
  console.log('meses presentes:', meses.length, 'de', meses.length, '|', meses[0], '->', meses[meses.length - 1]);
  let anterior = null;
  const lacunas = [];
  meses.forEach(m => {
    if (anterior) {
      const [aa, mm] = anterior.split('-').map(Number);
      const [ab, mb] = m.split('-').map(Number);
      const diff = (ab - aa) * 12 + (mb - mm);
      if (diff > 1) lacunas.push(`${anterior} -> ${m} (faltam ${diff - 1} meses)`);
    }
    anterior = m;
  });
  console.log('lacunas de mês:', lacunas.length ? lacunas.join(' | ') : 'nenhuma');
  const baixos = meses.filter(m => porMes.get(m) < 60);
  console.log('meses com <60 sorteios:', baixos.length ? baixos.map(m => `${m}=${porMes.get(m)}`).join(', ') : 'nenhum');
  console.log('\nporMes (todos):', JSON.stringify(Object.fromEntries([...porMes].sort())));
}

main().catch(e => { console.error('ERRO:', e); process.exit(1); });
