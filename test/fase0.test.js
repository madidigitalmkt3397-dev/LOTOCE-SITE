// =====================================================================
// TESTES — Fase 0 (parser de colagem + coletor da fonte oficial)
// Rodar: npm test
// =====================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validarMilhar, classificarSessao, parseTextoColado, gerarPrevisualizacao,
        SESSOES_OFICIAIS } = require('../parser/textParser');
const { extrairBlocos, codigoSessao } = require('../lib/fonteOficial');

// ---------------------------------------------------------------------
// Validação de milhar: zero à esquerda preservado
// ---------------------------------------------------------------------
test('validarMilhar preserva zero à esquerda', () => {
  assert.equal(validarMilhar('957').number, '0957');
  assert.equal(validarMilhar('957').corrigido, true);
  assert.equal(validarMilhar('1693').number, '1693');
  assert.equal(validarMilhar('1693').corrigido, false);
});

test('validarMilhar rejeita lixo e tamanhos errados', () => {
  assert.equal(validarMilhar('12a4').valid, false);
  assert.equal(validarMilhar('12345').valid, false);
  assert.equal(validarMilhar('').valid, false);
  assert.equal(validarMilhar('12.4').valid, false);
});

// ---------------------------------------------------------------------
// Sessões: as 4 extrações oficiais
// ---------------------------------------------------------------------
test('as 4 extrações oficiais estão declaradas', () => {
  assert.deepEqual(SESSOES_OFICIAIS, ['MANHA', 'TARDE', 'TARDE_II', 'NOITE']);
});

test('classificarSessao reconhece as 4 extrações com acento/variação', () => {
  assert.equal(classificarSessao('Manhã').code, 'MANHA');
  assert.equal(classificarSessao('TARDE').code, 'TARDE');
  assert.equal(classificarSessao('Tarde II').code, 'TARDE_II');
  assert.equal(classificarSessao('Extração Noite').status, 'UNMAPPED'); // não é papel dela adivinhar prefixo
  assert.equal(classificarSessao('').status, 'MISSING');
});

test('sessão desconhecida NÃO é convertida silenciosamente', () => {
  const r = classificarSessao('Tarde III');
  assert.equal(r.status, 'UNMAPPED');
  assert.equal(r.rawValue, 'Tarde III');
});

test('alias conhecido é aplicado', () => {
  const r = classificarSessao('Tarde III', SESSOES_OFICIAIS, { 'TARDE III': 'TARDE_II' });
  assert.equal(r.status, 'MAPPED');
  assert.equal(r.code, 'TARDE_II');
  assert.equal(r.viaAlias, true);
});

// ---------------------------------------------------------------------
// Parser de colagem — formato oficial (Extração X / Dia / 1° PRÊMIO / número)
// ---------------------------------------------------------------------
const AMOSTRA_OFICIAL = `
Extração Manhã
Dia 13/07/2026

1° PRÊMIO
8626

2° PRÊMIO
6871

Extração Tarde II
Dia 13/07/2026

1° PRÊMIO
0123
`.trim();

test('parser entende o formato oficial com Extração e Tarde II', () => {
  const p = gerarPrevisualizacao(AMOSTRA_OFICIAL, {});
  assert.equal(p.registrosValidos, 3);
  assert.equal(p.registrosInvalidos, 0);
  const manha = p.linhas.find(l => l.sessaoCode === 'MANHA');
  assert.equal(manha.numero, '8626');
  assert.equal(manha.data, '13/07/2026');
  const tardeII = p.linhas.find(l => l.sessaoCode === 'TARDE_II');
  assert.ok(tardeII, 'Tarde II deve ser reconhecida');
  assert.equal(tardeII.numero, '0123'); // zero à esquerda preservado
});

// ---------------------------------------------------------------------
// Parser de colagem — formato V6.3 (data antes da sessão, prêmio inline)
// ---------------------------------------------------------------------
const AMOSTRA_V63 = `
Dia 13/08/2026

MANHÃ
1° PRÊMIO: 1693
2° PRÊMIO: 3748

TARDE
1° PRÊMIO: 3455

TARDE II
1° PRÊMIO: 9428

NOITE
1° PRÊMIO: 2103

Dia 14/08/2026

MANHÃ
1° PRÊMIO: 2726
`.trim();

test('parser entende o formato V6.3 (data antes, sessão solta, prêmio inline)', () => {
  const p = gerarPrevisualizacao(AMOSTRA_V63, {});
  assert.equal(p.registrosValidos, 6);

  const porSessao = {};
  p.linhas.forEach(l => { porSessao[`${l.data}|${l.sessaoCode}|${l.position}`] = l.numero; });

  assert.equal(porSessao['13/08/2026|MANHA|1'], '1693');
  assert.equal(porSessao['13/08/2026|MANHA|2'], '3748');
  assert.equal(porSessao['13/08/2026|TARDE|1'], '3455');
  assert.equal(porSessao['13/08/2026|TARDE_II|1'], '9428');
  assert.equal(porSessao['13/08/2026|NOITE|1'], '2103');
  // a data do 2º dia NÃO pode vazar para o bloco anterior
  assert.equal(porSessao['14/08/2026|MANHA|1'], '2726');
  assert.equal(porSessao['13/08/2026|MANHA|1'], '1693');
});

test('V6.3: nenhuma linha fica associada à data errada', () => {
  const p = gerarPrevisualizacao(AMOSTRA_V63, {});
  p.linhas.forEach(l => {
    assert.ok(l.data, 'linha sem data: ' + JSON.stringify(l));
    assert.ok(['MANHA', 'TARDE', 'TARDE_II', 'NOITE'].includes(l.sessaoCode));
  });
});

test('linhas inválidas são sinalizadas, não descartadas', () => {
  const p = gerarPrevisualizacao('Extração Manh\nDia 01/01/2026\n1° PRÊMIO\n12a4', {});
  assert.equal(p.registrosInvalidos, 1);
  assert.equal(p.registrosValidos, 0);
});

// ---------------------------------------------------------------------
// Coletor da fonte oficial — fixture real (página 104, baixada em 15/11/2026)
// ---------------------------------------------------------------------
const FIXTURE = path.join(__dirname, 'fixtures', 'pagina_104.html');

test('fixture da fonte oficial existe', () => {
  assert.ok(fs.existsSync(FIXTURE), 'baixe a página 104 de lotece.com.br/resultados');
});

test('extrai os 30 blocos da página 104 (formato oficial real)', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const blocos = extrairBlocos(html);
  assert.equal(blocos.length, 30, 'a página 104 deve ter 30 blocos');
});

test('blocos têm data, sessão válida e 10 milhares de 4 dígitos', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const blocos = extrairBlocos(html);
  const sessoesValidas = ['MANHA', 'TARDE', 'TARDE_II', 'NOITE'];

  blocos.forEach(b => {
    assert.ok(/^\d{2}\/\d{2}\/\d{4}$/.test(b.data), 'data inválida: ' + b.data);
    assert.ok(sessoesValidas.includes(b.sessao), 'sessão inválida: ' + b.sessao);
    assert.equal(b.numeros.length, 10, `bloco ${b.data} ${b.sessao} tem ${b.numeros.length} números`);
    b.numeros.forEach(n => assert.match(n, /^\d{4}$/));
  });
});

test('a página 104 contém as extrações de 30/04/2024 com valores conhecidos', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const blocos = extrairBlocos(html);
  const tarde = blocos.find(b => b.data === '30/04/2024' && b.sessao === 'TARDE');
  assert.ok(tarde, 'bloco 30/04/2024 TARDE deve existir');
  assert.equal(tarde.numeros[0], '4548'); // 1º prêmio real da fonte
});

test('a página 104 (abr/2024) tem Tarde II — fronteira conhecida', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const blocos = extrairBlocos(html);
  assert.ok(blocos.some(b => b.sessao === 'TARDE_II'),
    'Tarde II existia em 30/04/2024 (a fonte mostra a partir de 22/04/2024)');
});

test('as duas grafias oficiais da Tarde II ("Tarde II" e "Tarde 2") viram a mesma sessão', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const blocos = extrairBlocos(html);
  const rotulos = new Set(
    html.match(/texto-extracao">\s*Extra[cç][aã]o\s+Tarde\s+(?:II|2)/g) || []
  );
  assert.equal(rotulos.size, 2, 'a página deve conter as duas grafias');
  const tardeII = blocos.filter(b => b.sessao === 'TARDE_II');
  assert.ok(tardeII.length >= 4, `esperava >= 4 blocos de Tarde II, veio ${tardeII.length}`);
});

test('zeros à esquerda preservados vindo da fonte oficial', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const blocos = extrairBlocos(html);
  const temZero = blocos.some(b => b.numeros.some(n => n.startsWith('0')));
  assert.ok(temZero, 'a fonte tem números com zero à esquerda (ex: 0928)');
});

// ---------------------------------------------------------------------
// Mapeamento de sessão a partir do texto oficial
// ---------------------------------------------------------------------
test('codigoSessao converte os rótulos oficiais (inclusive as 2 grafias da Tarde II)', () => {
  assert.equal(codigoSessao('Extração Manhã'), 'MANHA');
  assert.equal(codigoSessao('Extração Tarde'), 'TARDE');
  assert.equal(codigoSessao('Extração Tarde II'), 'TARDE_II');
  assert.equal(codigoSessao('Extração Tarde 2'), 'TARDE_II'); // grafia alternativa real do site
  assert.equal(codigoSessao('Extração Noite'), 'NOITE');
  assert.equal(codigoSessao('Extração Tarde III'), 'TARDE_III'); // desconhecida -> não converte
});

test('codigoSessao converte as variantes REAIS da fonte (varredura das 252 páginas)', () => {
  // artigo "da" — 988 ocorrências
  assert.equal(codigoSessao('Extração da Manhã'), 'MANHA');
  assert.equal(codigoSessao('Extração da Tarde'), 'TARDE');
  assert.equal(codigoSessao('Extração da Tarde II'), 'TARDE_II');
  assert.equal(codigoSessao('Extração da Tarde 2'), 'TARDE_II');
  assert.equal(codigoSessao('Extração da Noite'), 'NOITE');
  // primeira letra cortada — 12 ocorrências
  assert.equal(codigoSessao('xtração noite'), 'NOITE');
  assert.equal(codigoSessao('xtração tarde'), 'TARDE');
  assert.equal(codigoSessao('xtração da Manhã'), 'MANHA');
  assert.equal(codigoSessao('xtração da Tarde II'), 'TARDE_II');
  // aspas/crase na frente — 1 ocorrência
  assert.equal(codigoSessao("'Extração da Tarde II"), 'TARDE_II');
  // "Tarde ll" (digitado com L minúsculo) — 1 ocorrência
  assert.equal(codigoSessao('Extração Tarde ll'), 'TARDE_II');
  // caixa alta
  assert.equal(codigoSessao('EXTRAÇÃO MANHÃ'), 'MANHA');
  assert.equal(codigoSessao('Extração tarde'), 'TARDE');
  assert.equal(codigoSessao('Extração noite'), 'NOITE');
});

test('codigoSessao NÃO converte as eras antigas nem lixo (precisam de decisão)', () => {
  // era "Ordinal" (2019-2021, 2 sorteios/dia) — mapeamento é decisão humana
  assert.equal(codigoSessao('Primeira Extração'), 'PRIMEIRA_EXTRACAO');
  assert.equal(codigoSessao('Segunda Extração'), 'SEGUNDA_EXTRACAO');
  assert.equal(codigoSessao('egunda Extração'), 'EGUNDA_EXTRACAO');
  assert.equal(codigoSessao('rimeira Extração'), 'RIMEIRA_EXTRACAO');
  // era "Horária" (2018-2019, 2 sorteios/dia)
  assert.equal(codigoSessao('9:00'), '9:00');
  assert.equal(codigoSessao('4:00'), '4:00');
  assert.equal(codigoSessao('9:00 Bilhete Único Série 7'), '9:00_BILHETE_UNICO_SERIE_7');
  // lixo: data no lugar do rótulo
  assert.equal(codigoSessao('5/08/2021'), '5/08/2021');
});

test('parser de regex (fallback sem cheerio) bate com o cheerio', () => {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const comCheerio = extrairBlocos(html, { cheerio: require('cheerio') });
  const comRegex = extrairBlocos(html); // sem cheerio injetado
  assert.equal(comRegex.length, comCheerio.length);
  assert.deepEqual(comRegex[0], comCheerio[0]);
  assert.deepEqual(comRegex[29], comCheerio[29]);
});
