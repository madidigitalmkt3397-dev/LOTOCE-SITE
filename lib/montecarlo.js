// =====================================================================
// MONTE CARLO DE BANCA — gerência de risco estilo "advantage player"
// =====================================================================
// O que este módulo NÃO faz: prever número. Nada aqui muda a probabilidade
// de acertar um sorteio — sorteio é independente.
//
// O que ele faz (e é o que separa profissional de apostador falido):
//   - calcula o Kelly: que fração da banca é matematicamente ótima apostar;
//   - simula milhares de carreiras de jogo com a MESMA probabilidade real,
//     para mostrar a distribuição de resultados possíveis: probabilidade
//     de lucro, de bater a meta, de estourar o stop-loss;
//   - mostra o valor esperado (EV) por sorteio — se a casa tem vantagem,
//     ele aparece aqui em reais, sem enrolação.
//
// Tudo semeado (mulberry32): a mesma entrada gera sempre a mesma simulação.
// =====================================================================

function mulberry32(semente) {
  let a = semente >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fraction Kelly ótima para uma aposta de paga `premio` (bruto) custando
 * `aposta` por jogo, com probabilidade `p` de acerto.
 *   b = lucro líquido por unidade stake = (premio - aposta) / aposta
 *   f* = (p·b - (1-p)) / b        (0 se a aposta é de EV não-positivo)
 */
function kelly({ p, premio, aposta }) {
  if (!(p > 0) || !(aposta > 0) || !(premio > 0)) return { fração: 0, ev: null, motivo: 'parâmetros inválidos' };
  const b = (premio - aposta) / aposta;
  if (b <= 0) return { fração: 0, ev: p * premio - aposta, motivo: 'prêmio não cobre a aposta (EV sempre negativo)' };
  const f = (p * b - (1 - p)) / b;
  const ev = p * premio - aposta;
  return {
    fração: Math.max(0, f),
    ev, // EV por sorteio (reais, para a aposta informada)
    b,
    motivo: f > 0 ? 'aposta de EV positivo: Kelly sugere fracionar a banca' : 'EV não-positivo: Kelly recomenda NÃO apostar'
  };
}

function mediana(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function percentil(xs, q) {
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))));
  return s[i];
}

/**
 * Simula N carreiras de jogo.
 * @param {object} p
 *   banca      - capital inicial (R$)
 *   aposta     - custo por sorteio (R$)
 *   premio     - valor recebido NUM acerto (bruto, R$) — modelo simplificado:
 *                1 pagamento por sorteio (o acerto múltiplo não é modelado)
 *   p          - probabilidade de acerto por sorteio (ex.: 0.00925 medido)
 *   sorteios   - nº de sorteios por carreira
 *   simulacoes - nº de carreiras simuladas
 *   meta       - opcional: encerra a carreira ao atingir este saldo
 *   stopLoss   - opcional: encerra ao cair até este saldo (absoluto)
 *   semente    - semente padrão 42 (reprodutível)
 */
function simularMonteCarlo({
  banca = 500, aposta = 10, premio = 2000, p = 0.00925,
  sorteios = 1000, simulacoes = 5000, meta = null, stopLoss = null, semente = 42
} = {}) {
  const erros = [];
  if (!(banca > 0)) erros.push('banca deve ser > 0');
  if (!(aposta > 0)) erros.push('aposta deve ser > 0');
  if (!(premio > 0)) erros.push('prêmio deve ser > 0');
  if (!(p >= 0 && p <= 1)) erros.push('p deve estar entre 0 e 1');
  if (!(sorteios > 0) || sorteios > 100000) erros.push('sorteios deve ser 1..100000');
  if (!(simulacoes > 0) || simulacoes > 100000) erros.push('simulações deve ser 1..100000');
  if (meta != null && !(meta > banca)) erros.push('meta deve ser maior que a banca inicial');
  if (stopLoss != null && !(stopLoss >= 0 && stopLoss < banca)) erros.push('stop-loss deve estar entre 0 e a banca');
  if (erros.length) return { erro: erros.join('; ') };

  const rng = mulberry32(semente);
  const finais = [];
  let lucros = 0, metas = 0, falencias = 0, totalAcertos = 0, completas = 0;

  for (let s = 0; s < simulacoes; s++) {
    let saldo = banca;
    let acertos = 0;
    let parou = false;
    for (let j = 0; j < sorteios; j++) {
      saldo -= aposta;
      if (rng() < p) { saldo += premio; acertos++; }
      if (stopLoss != null && saldo <= stopLoss) { falencias++; parou = true; break; }
      if (meta != null && saldo >= meta) { metas++; parou = true; break; }
    }
    if (!parou) completas++;
    if (saldo > banca) lucros++;
    totalAcertos += acertos;
    finais.push(saldo);
  }

  const ev = p * premio - aposta; // teórico por sorteio
  const k = kelly({ p, premio, aposta });

  return {
    entradas: { banca, aposta, premio, p, sorteios, simulacoes, meta, stopLoss, semente },
    evPorSorteio: ev,
    evTotalEsperado: ev * sorteios,
    payout: premio * p / aposta, // retorno esperado por real apostado
    kelly: k,
    resultados: {
      bancaFinalMedia: finais.reduce((a, b) => a + b, 0) / simulacoes,
      bancaFinalMediana: mediana(finais),
      p5: percentil(finais, 0.05),
      p95: percentil(finais, 0.95),
      min: Math.min(...finais),
      max: Math.max(...finais),
      probLucro: lucros / simulacoes,
      probMeta: meta != null ? metas / simulacoes : null,
      probFalir: stopLoss != null ? falencias / simulacoes : null,
      acertosMedios: totalAcertos / simulacoes,
      carreirasCompletas: completas
    },
    // histograma simples para o gráfico da UI (10 faixas entre min e max)
    histograma: histograma(finais, 12),
    executadoEm: new Date().toISOString()
  };
}

function histograma(valores, nFaixas) {
  const min = Math.min(...valores);
  const max = Math.max(...valores);
  const larg = (max - min) / nFaixas || 1;
  const faixas = Array.from({ length: nFaixas }, (_, i) => ({
    de: min + i * larg,
    ate: min + (i + 1) * larg,
    n: 0
  }));
  for (const v of valores) {
    const i = Math.min(nFaixas - 1, Math.floor((v - min) / larg));
    faixas[i].n++;
  }
  return faixas;
}

module.exports = { simularMonteCarlo, kelly, mulberry32 };
