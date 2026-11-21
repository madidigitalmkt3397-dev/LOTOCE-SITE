// =====================================================================
// MOTORES DE PREVISÃO — estado incremental + 5 motores
// =====================================================================
// Regras do projeto valem aqui:
//  - Nenhum motor enxerga o futuro. O `Estado` só recebe sorteios até o
//    corte informado; o backtest avança o corte um sorteio por vez.
//  - Todo motor devolve topK milhares DISTINCTOS de 4 dígitos.
//  - O motor `aleatorio` é o BASELINE: sorteia do universo 0000-9999 com
//    semente fixa (reproduzível) — é contra ele que os outros são medidos.
//  - Nenhum destes métodos garante ganhos: sorteios são aleatórios. O
//    que se garante é a AUSÊNCIA de vazamento temporal e a medição.
//
// Implementação: os contadores usam arrays tipados indexados pelo valor
// numérico do milhar (0000-9999). Isso deixa o backtest walk-forward
// (~5.000 cortes) rápido o bastante para rodar na web sem perder
// nenhum corte — nada de "amostragem" para disfarçar lentidão.
// =====================================================================

const UNIVERSO = 10000;
const LARGURA_FEIXE = 32; // feixe do Markov: 32 caminhos por posição de prêmio

// ---------------------------------------------------------------------
// PRNG determinístico (mulberry32) — mesmo semente => mesma previsão
// ---------------------------------------------------------------------
function mulberry32(semente) {
  let a = semente >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// '8626' -> 8626 (dígitos validados pelo schema do banco)
function indiceDoMilhar(n) {
  if (n.length !== 4) return -1;
  let v = 0;
  for (let i = 0; i < 4; i++) {
    const d = n.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    v = v * 10 + d;
  }
  return v;
}

// ---------------------------------------------------------------------
// Estado: tudo o que os motores precisam saber, construído EM ORDEM.
// `adicionar(draw)` só pode ser chamado com o próximo sorteio da série;
// assim qualquer previsão feita a partir do estado enxerga apenas o passado.
// ---------------------------------------------------------------------
class Estado {
  constructor({ janela = 500 } = {}) {
    this.janela = Math.max(1, janela);
    this.tamanho = 0;                 // nº de sorteios conhecidos
    this.freqArr = new Int32Array(UNIVERSO);  // contagem na janela (multiconjunto)
    this.totalArr = new Int32Array(UNIVERSO); // contagem na história conhecida
    this.ultimoArr = new Int32Array(UNIVERSO).fill(-1); // último índice em que apareceu
    this.filaJanela = [];             // sorteios dentro da janela (para expulsar)
    this.ultimoDraw = null;           // último sorteio conhecido (transições)
    // markov[posicaoPrêmio 0..9][casaDecimal 0..3] => Int32Array(100) [prev*10+next]
    this.markov = Array.from({ length: 10 }, () =>
      Array.from({ length: 4 }, () => new Int32Array(100)));
  }

  adicionar(draw) {
    const idx = this.tamanho;
    const nums = draw.nums;

    // expulsa o sorteio que saiu da janela de frequência
    if (this.filaJanela.length >= this.janela) {
      const velho = this.filaJanela.shift();
      for (const n of velho.nums) {
        const v = indiceDoMilhar(n);
        if (v >= 0 && this.freqArr[v] > 0) this.freqArr[v]--;
      }
    }

    // frequência (janela) + total + última aparição
    for (const n of nums) {
      const v = indiceDoMilhar(n);
      if (v < 0) continue;
      this.freqArr[v]++;
      this.totalArr[v]++;
      this.ultimoArr[v] = idx;
    }

    // transições de Markov: do sorteio anterior para este (posição a posição)
    if (this.ultimoDraw) {
      const pos = Math.min(this.ultimoDraw.nums.length, nums.length, 10);
      for (let p = 0; p < pos; p++) {
        const ant = this.ultimoDraw.nums[p];
        const atual = nums[p];
        if (ant.length !== 4 || atual.length !== 4) continue;
        for (let s = 0; s < 4; s++) {
          const dAnt = ant.charCodeAt(s) - 48;
          const dAtual = atual.charCodeAt(s) - 48;
          if (dAnt >= 0 && dAnt <= 9 && dAtual >= 0 && dAtual <= 9) {
            this.markov[p][s][dAnt * 10 + dAtual]++;
          }
        }
      }
    }

    this.filaJanela.push(draw);
    this.ultimoDraw = draw;
    this.tamanho++;
  }

  // nº de sorteios desde a última aparição (0 = saiu no último sorteio)
  gap(v) {
    const idx = this.ultimoArr[v];
    if (idx < 0) return null; // nunca visto
    return this.tamanho - 1 - idx;
  }
}

function novoEstado(opts) { return new Estado(opts); }

// Comparadores de ordem total (determinísticos, sem ambiguidade):
//   frequência: contagem ↓, recência ↓, valor ↑
//   atraso:     gap ↓,      total ↓,   valor ↑
function melhorFrequencia(a, b) {
  if (a.s !== b.s) return a.s > b.s;
  if (a.u !== b.u) return a.u > b.u;
  return a.v < b.v;
}
function melhorAtraso(a, b) {
  if (a.g !== b.g) return a.g > b.g;
  if (a.t !== b.t) return a.t > b.t;
  return a.v < b.v;
}

// Seleção top-K por inserção (sem alocar objeto por candidato: são 10.000
// verificações baratas e no máximo K deslocamentos curtos).
function selecionarTopK(universo, k, melhorQue, montar) {
  const tam = Math.max(0, k);
  if (!tam) return [];
  const chaves = new Array(tam).fill(null); // objetos compactos {…}
  let n = 0;
  for (let i = 0; i < universo; i++) {
    const chave = montar.chave(i);
    if (chave === null) continue;
    if (n === tam && !melhorQue(chave, chaves[n - 1])) continue;
    let pos = n < tam ? n : n - 1;
    // desloca para a direita enquanto a chave for MELHOR que o vizinho
    // da esquerda (mantém a lista em ordem decrescente de qualidade)
    while (pos > 0 && melhorQue(chave, chaves[pos - 1])) {
      chaves[pos] = chaves[pos - 1];
      pos--;
    }
    chaves[pos] = chave;
    if (n < tam) n++;
  }
  return chaves.slice(0, n);
}

// ---------------------------------------------------------------------
// MOTOR 1 — FREQUÊNCIA
// Contagem na janela deslizante. Desempate: recência (última aparição
// mais recente) e depois o menor milhar (determinístico).
// ---------------------------------------------------------------------
function preverFrequencia(estado, { topK = 10 } = {}) {
  const lista = selecionarTopK(UNIVERSO, topK, melhorFrequencia, {
    chave(i) {
      const s = estado.freqArr[i];
      if (!s) return null;
      return { v: i, s, u: estado.ultimoArr[i] };
    }
  });
  return lista.map(c => ({
    numero: String(c.v).padStart(4, '0'),
    score: c.s,
    motivo: `${c.s}x na janela`
  }));
}

// ---------------------------------------------------------------------
// MOTOR 2 — ATRASO ("atrasados")
// Maior nº de sorteios desde a última aparição, entre milhares JÁ
// sorteados. Milhares nunca vistos ficam de fora: "nunca saiu" não é
// evidência de que vão sair (é justamente o vies que o backtest mede).
// ---------------------------------------------------------------------
function preverAtraso(estado, { topK = 10 } = {}) {
  const base = estado.tamanho - 1;
  const lista = selecionarTopK(UNIVERSO, topK, melhorAtraso, {
    chave(i) {
      const u = estado.ultimoArr[i];
      if (u < 0) return null; // nunca visto
      return { v: i, g: base - u, t: estado.totalArr[i] };
    }
  });
  return lista.map(c => ({
    numero: String(c.v).padStart(4, '0'),
    score: c.g,
    motivo: `${c.g} sorteios sem sair`
  }));
}

// ---------------------------------------------------------------------
// MOTOR 3 — MARKOV POSICIONAL
// Para cada posição de prêmio (1º..10º) e cada casa decimal, modela
// P(dígito seguinte | dígito anterior) a partir das transições entre
// sorteios consecutivos. Gera candidatos por feixe (beam search) partindo
// dos dígitos do último sorteio, pontuados pela probabilidade do caminho.
// ---------------------------------------------------------------------
function preverMarkov(estado, { topK = 10 } = {}) {
  if (!estado.ultimoDraw || !estado.ultimoDraw.nums.length) return [];
  // Largura do feixe é CONSTANTE (não depende de topK): assim o ranking
  // produzido é o mesmo para qualquer K — o backtest mede exatamente o
  // motor que a aba Previsões usa.
  const largura = LARGURA_FEIXE;
  const candidatos = new Map();       // numero => melhor pontuação

  const posicoes = Math.min(estado.ultimoDraw.nums.length, 10);
  for (let p = 0; p < posicoes; p++) {
    const base = estado.ultimoDraw.nums[p];
    if (base.length !== 4) continue;
    let feixe = [{ digitos: [], logProb: 0 }];
    for (let s = 0; s < 4; s++) {
      const dAnt = base.charCodeAt(s) - 48;
      if (dAnt < 0 || dAnt > 9) { feixe = []; break; }
      const contagens = estado.markov[p][s];
      let somaAnt = 0;
      for (let k = 0; k < 10; k++) somaAnt += contagens[dAnt * 10 + k];
      const suave = somaAnt + 10; // Laplace: tudo com probabilidade > 0

      // próximos dígitos possíveis, ordenados por contagem (desempate: dígito menor)
      const proximos = [];
      for (let k = 0; k < 10; k++) proximos.push({ digito: k, cont: contagens[dAnt * 10 + k] });
      proximos.sort((a, b) => b.cont - a.cont || a.digito - b.digito);

      const novoFeixe = [];
      for (const estadoFeixe of feixe) {
        for (const prox of proximos.slice(0, 2)) {
          const prob = (prox.cont + 1) / suave;
          novoFeixe.push({
            digitos: [...estadoFeixe.digitos, prox.digito],
            logProb: estadoFeixe.logProb + Math.log(prob)
          });
        }
      }
      novoFeixe.sort((a, b) => b.logProb - a.logProb);
      feixe = novoFeixe.slice(0, largura);
    }
    for (const f of feixe) {
      if (f.digitos.length !== 4) continue;
      const numero = f.digitos.join('');
      const anterior = candidatos.get(numero);
      if (anterior === undefined || f.logProb > anterior) candidatos.set(numero, f.logProb);
    }
  }

  return [...candidatos.entries()]
    .map(([numero, logProb]) => ({ numero, score: logProb, motivo: 'transição Markov' }))
    .sort((a, b) => b.score - a.score || a.numero.localeCompare(b.numero))
    .slice(0, topK);
}

// ---------------------------------------------------------------------
// MOTOR 4 — COMBINADO (soma de posições / Borda)
// Combina as listas dos 3 motores acima: quem aparece em mais listas e
// em posições mais altas pontua mais. Universo = união dos candidatos.
// `combinarListas` fica separada para o backtest reutilizar as listas
// já calculadas em vez de recomputar os motores.
// ---------------------------------------------------------------------
function combinarListas(listas, topK = 10) {
  const pontos = new Map();
  const detalhes = new Map();
  for (const lista of listas) {
    lista.forEach((item, pos) => {
      pontos.set(item.numero, (pontos.get(item.numero) || 0) + (lista.length - pos));
      if (!detalhes.has(item.numero)) detalhes.set(item.numero, []);
      detalhes.get(item.numero).push(pos + 1);
    });
  }
  return [...pontos.entries()]
    .map(([numero, score]) => ({ numero, score, motivo: `posições ${detalhes.get(numero).join('/')}` }))
    .sort((a, b) => b.score - a.score || a.numero.localeCompare(b.numero))
    .slice(0, topK);
}

// Tamanho da lista que cada motor alimenta no combinado (união farta o
// bastante para o topo-K final não depender do corte arbitrário).
function tamanhoListaCombinada(topK) { return Math.max(topK * 10, 100); }

function preverCombinado(estado, { topK = 10 } = {}) {
  const n = tamanhoListaCombinada(topK);
  return combinarListas([
    preverFrequencia(estado, { topK: n }),
    preverAtraso(estado, { topK: n }),
    preverMarkov(estado, { topK: n })
  ], topK);
}

// ---------------------------------------------------------------------
// MOTOR 5 — ALEATÓRIO (baseline)
// Sorteio uniforme do universo 0000-9999 com semente reproduzível.
// É o padrão de comparação: qualquer motor precisa bater ISTO.
// A ordem de inserção é estável: os K primeiros de uma lista maior são
// os mesmos da lista de K — o backtest pode reutilizar a lista cheia.
// ---------------------------------------------------------------------
function preverAleatorio(estado, { topK = 10, semente = 42 } = {}) {
  const rnd = mulberry32(semente);
  const escolhidos = new Set();
  let tentativas = 0;
  while (escolhidos.size < topK && tentativas < topK * 50 + 100) {
    tentativas++;
    escolhidos.add(String(Math.floor(rnd() * UNIVERSO)).padStart(4, '0'));
  }
  return [...escolhidos].map((numero, i) => ({
    numero, score: topK - i, motivo: 'sorteio uniforme'
  }));
}

// ---------------------------------------------------------------------
// Registro público
// ---------------------------------------------------------------------
const MOTORES = [
  { id: 'frequencia', nome: 'Frequência', prever: preverFrequencia,
    desc: 'Milhares mais sorteados na janela recente.' },
  { id: 'atraso', nome: 'Atraso', prever: preverAtraso,
    desc: 'Milhares que há mais tempo não saem (entre os já sorteados).' },
  { id: 'markov', nome: 'Markov posicional', prever: preverMarkov,
    desc: 'Transição de dígito a dígito entre sorteios consecutivos, por posição de prêmio.' },
  { id: 'combinado', nome: 'Combinado', prever: preverCombinado,
    desc: 'Soma de posições (Borda) dos três motores acima.' },
  { id: 'aleatorio', nome: 'Aleatório (baseline)', prever: preverAleatorio,
    desc: 'Sorteio uniforme reproduzível — o padrão que todos precisam superar.' }
];

function obterMotor(id) { return MOTORES.find(m => m.id === id) || null; }

// Conveniência: monta o estado de uma série inteira e prevê (usado em
// testes e em endpoints leves — o backtest constrói o estado incremental).
function preverDaSerie(serie, motorId, { topK = 10, janela = 500, semente = 42 } = {}) {
  const estado = novoEstado({ janela });
  for (const d of serie) estado.adicionar(d);
  const motor = obterMotor(motorId);
  if (!motor) throw new Error(`Motor desconhecido: ${motorId}`);
  return motor.prever(estado, { topK, semente });
}

module.exports = {
  Estado, novoEstado, mulberry32, indiceDoMilhar,
  preverFrequencia, preverAtraso, preverMarkov, preverCombinado, preverAleatorio,
  combinarListas, tamanhoListaCombinada,
  MOTORES, obterMotor, preverDaSerie
};
