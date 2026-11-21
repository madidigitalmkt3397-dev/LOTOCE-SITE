// Mostra o HTML CRUDO de um bloco de resultado, para descobrir se existe
// horário (ou qualquer campo) alem do rotulo "9:00" / "4:00" / "Extracao Tarde".
//
// Uso: node scripts/verHtmlBruto.js 245 "9:00"
//      node scripts/verHtmlBruto.js 104 "Extra"
const { buscarPagina } = require('../lib/fonteOficial');

async function main() {
  const pg = parseInt(process.argv[2] || '245', 10);
  const alvo = process.argv[3] || '9:00';

  const html = await buscarPagina(pg);

  // acha a ocorrencia e devolve uma volta de ~600 chars ao redor
  const idx = html.indexOf(alvo);
  if (idx < 0) {
    console.log(`rotulo "${alvo}" nao encontrado na pg ${pg}`);
    // mostra um trecho qualquer para ver a estrutura
    const i2 = html.indexOf('texto-extracao');
    console.log('\n--- trecho com texto-extracao ---');
    console.log(html.slice(Math.max(0, i2 - 500), i2 + 700));
    return;
  }

  console.log(`===== PG ${pg} — ocorrencia de "${alvo}" em offset ${idx} =====\n`);
  console.log(html.slice(Math.max(0, idx - 700), idx + 700));
}

main().catch(e => { console.error('ERRO:', e.message); process.exit(1); });
