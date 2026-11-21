// =====================================================================
// ANÁLISE — funções puras sobre a série (nenhum número inventado)
// =====================================================================
// Todas as funções aqui são determinísticas e só recebem o que já foi
// sorteado. O que elas descrevem é o PASSADO: nada aqui afirma que um
// número vai sair. Testes de aleatoriedade (χ²) e taxas de repetição
// são reportados justamente para mostrar o que os dados suportam — e o
// que eles NÃO suportam.
// =====================================================================

// ---------------------------------------------------------------------
// Frequência: contagem por milhar na janela (janela = 0 => série inteira)
// ---------------------------------------------------------------------
function frequencia(serie, { janela = 0 } = {}) {
  const inicio = janela > 0 && serie.length > janela ? serie.length - janela : 0;
  const contagens = new Map();
  for (let i = inicio; i < serie.length; i++) {
    for (const n of serie[i].nums) contagens.set(n, (contagens.get(n) || 0) + 1);
  }
  return contagens;
}

// Última aparição de cada milhar (índice na série) e nº de sorteios desde.
// Milhar nunca visto recebe gap = serie.length + 1 (maior possível).
function atrasos(serie) {
  const ultimo = new Map();
  serie.forEach((d, i) => d.nums.forEach(n => ultimo.set(n, i)));
  const gaps = new Map();
  ultimo.forEach((idx, n) => gaps.set(n, serie.length - 1 - idx));
  return { ultimo, gaps, nuncaVistos: serie.length + 1 };
}

// ---------------------------------------------------------------------
// Distribuição de dígitos (0-9) por casa decimal (milhar '1234')
// ---------------------------------------------------------------------
function distribuicaoDigitos(serie) {
  const porPosicao = Array.from({ length: 4 }, () => Array(10).fill(0));
  const geral = Array(10).fill(0);
  let total = 0; // nº de MILHARES analisados (soma dos dígitos = 4 x total)
  for (const d of serie) {
    for (const n of d.nums) {
      let valido = true;
      for (let i = 0; i < 4; i++) {
        const dig = n.charCodeAt(i) - 48; // '0'..'9'
        if (dig < 0 || dig > 9) { valido = false; break; }
        porPosicao[i][dig]++;
        geral[dig]++;
      }
      if (valido) total++;
    }
  }
  return { porPosicao, geral, total };
}

// ---------------------------------------------------------------------
// Top centenas (3 últimos dígitos) — DERIVADO dos milhares gravados.
// A fonte publica o milhar; a centena é o mesmo número lido de trás.
// ---------------------------------------------------------------------
function topCentenas(serie, { janela = 0, limite = 10 } = {}) {
  const inicio = janela > 0 && serie.length > janela ? serie.length - janela : 0;
  const contagens = new Map();
  for (let i = inicio; i < serie.length; i++) {
    for (const n of serie[i].nums) {
      const c = n.slice(1);
      contagens.set(c, (contagens.get(c) || 0) + 1);
    }
  }
  return [...contagens.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limite)
    .map(([centena, freq]) => ({ centena, freq }));
}

// ---------------------------------------------------------------------
// Teste de aderência à uniformidade (χ²) sobre as contagens por milhar.
// Universo de 10.000 milhares; gl = 9999. Aproximação de p-valor pela
// transformada de Wilson–Hilferty (precisa o bastante para df alto).
// ---------------------------------------------------------------------
function testeChi2(contagens, esperadoPorMilhar, totalCategorias = 10000) {
  const esperado = esperadoPorMilhar;
  let chi2 = 0;
  for (const c of contagens) chi2 += (c - esperado) ** 2 / esperado;
  // categorias nunca vistas entram com contagem 0 (fazem parte do universo)
  const naoVistas = totalCategorias - contagens.length;
  if (naoVistas > 0) chi2 += naoVistas * ((0 - esperado) ** 2) / esperado;
  const gl = totalCategorias - 1; // 10.000 categorias - 1
  const media = chi2 / gl;
  const p = pValorChi2(chi2, gl);
  let veredito;
  if (p >= 0.05) veredito = 'CONSISTENTE_COM_ALEATORIO';
  else if (media > 1) veredito = 'DISTRIBUICAO_NAO_UNIFORME_MAIS_CONCENTRADA';
  else veredito = 'DISTRIBUICAO_NAO_UNIFORME_MENOS_CONCENTRADA';
  return { chi2, gl, media, pValor: p, veredito, esperadoPorMilhar: esperado, totalCategorias };
}

// p-valor do χ² via Wilson–Hilferty + normal padrão (A&S 26.2.23 c/ erf)
function pValorChi2(chi2, gl) {
  if (!(chi2 > 0)) return 1;
  const z = (Math.pow(chi2 / gl, 1 / 3) - (1 - 2 / (9 * gl))) / Math.sqrt(2 / (9 * gl));
  return 1 - normalCdf(z);
}

// CDF da normal padrão — aproximação de Abramowitz & Stegun 7.1.26
function normalCdf(z) {
  const s = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + s * y);
}

// ---------------------------------------------------------------------
// Repetição entre sorteios consecutivos: quantos milhares do sorteio t
// reaparecem no sorteio t+1. Sob aleatoriedade pura o esperado é
// 10*10/10000 = 0.01 números por par de sorteios.
// ---------------------------------------------------------------------
function repeticaoEntreConsecutivos(serie) {
  let pares = 0, repeticoes = 0;
  for (let i = 1; i < serie.length; i++) {
    pares++;
    const anteriores = new Set(serie[i - 1].nums);
    for (const n of serie[i].nums) if (anteriores.has(n)) repeticoes++;
  }
  const esperadoTeorico = 0.01; // 10x10/10000
  return {
    pares,
    repeticoes,
    mediaPorPar: pares ? repeticoes / pares : 0,
    esperadoTeorico,
    razaoVsEsperado: pares ? (repeticoes / pares) / esperadoTeorico : null
  };
}

// ---------------------------------------------------------------------
// Paridade e soma dos algarismos do 1º prêmio (distribuição observada)
// ---------------------------------------------------------------------
function distribuicaoSoma1oPremio(serie) {
  const porSoma = Array(37).fill(0); // 0+0+0+0=0 .. 9+9+9+9=36
  let pares = 0, impares = 0, n = 0;
  for (const d of serie) {
    const premio = d.nums[0];
    if (!premio) continue;
    n++;
    let soma = 0;
    for (const ch of premio) soma += ch.charCodeAt(0) - 48;
    porSoma[soma]++;
    (soma % 2 === 0 ? pares++ : impares++);
  }
  return { porSoma, pares, impares, total: n };
}

// ---------------------------------------------------------------------
// Resumo completo para o dashboard (uma chamada só)
// ---------------------------------------------------------------------
function resumoAnalise(serie, { janelaFrequencia = 500, limiteTop = 10 } = {}) {
  const contagensGlobal = frequencia(serie, { janela: 0 });
  const contagensJanela = frequencia(serie, { janela: janelaFrequencia });
  const { gaps, nuncaVistos } = atrasos(serie);

  const topGlobal = [...contagensGlobal.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limiteTop)
    .map(([numero, freq]) => ({ numero, freq }));

  const maisAtrasados = [...gaps.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limiteTop)
    .map(([numero, desde]) => ({ numero, desde }));

  const totalResultados = [...contagensGlobal.values()].reduce((a, b) => a + b, 0);
  const esperado = totalResultados / 10000;

  return {
    totalSorteios: serie.length,
    totalResultados,
    dataMaisAntiga: serie.length ? serie[0].data : null,
    dataMaisRecente: serie.length ? serie[serie.length - 1].data : null,
    topMaisFrequentes: topGlobal,
    topAtrasados: maisAtrasados,
    milharesDistintos: contagensGlobal.size,
    nuncaVistos: 10000 - contagensGlobal.size,
    testeUniformidade: testeChi2([...contagensGlobal.values()], esperado),
    repeticao: repeticaoEntreConsecutivos(serie),
    digitos: distribuicaoDigitos(serie),
    centenas: topCentenas(serie, { janela: janelaFrequencia, limite: limiteTop }),
    soma1oPremio: distribuicaoSoma1oPremio(serie),
    janelaFrequencia
  };
}

module.exports = {
  frequencia,
  atrasos,
  distribuicaoDigitos,
  topCentenas,
  testeChi2,
  pValorChi2,
  normalCdf,
  repeticaoEntreConsecutivos,
  distribuicaoSoma1oPremio,
  resumoAnalise
};
