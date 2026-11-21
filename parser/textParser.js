// =====================================================================
// PARSER — COLAGEM MANUAL (Fase 3/4)
// Interpreta blocos no formato:
//   Extração Manhã
//   Dia 13/07/2026
//
//   1° PRÊMIO
//   8626
//   ...
// Nenhum dado é descartado silenciosamente: milhares inválidos e
// sessões não mapeadas são sinalizados, nunca convertidos por conta própria.
// =====================================================================

// Quatro extrações oficiais da LOTECE (fonte: https://lotece.com.br/resultados)
// Manhã 11h | Tarde 14h | Tarde II 15h45 | Noite 19h
const SESSOES_OFICIAIS = ['MANHA', 'TARDE', 'TARDE_II', 'NOITE'];

function normalizarTexto(s) {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

// Valida e normaliza um milhar, preservando zero à esquerda (regra da seção 8/12)
function validarMilhar(valorBruto) {
  const limpo = (valorBruto || '').trim();
  if (!/^\d+$/.test(limpo)) {
    return { valid: false, number: null, error: `Milhar contém caracteres inválidos: "${valorBruto}"` };
  }
  if (limpo.length > 4) {
    return { valid: false, number: null, error: `Milhar com mais de 4 dígitos: "${valorBruto}"` };
  }
  const padded = limpo.padStart(4, '0');
  return { valid: true, number: padded, error: null, corrigido: padded !== limpo };
}

// Classifica a sessão contra a lista oficial (não converte silenciosamente — seção 7)
function classificarSessao(sessaoRaw, sessoesOficiais = SESSOES_OFICIAIS, aliasesConhecidos = {}) {
  if (!sessaoRaw) return { status: 'MISSING' };
  const norm = normalizarTexto(sessaoRaw);          // ex: 'TARDE II'
  const normCode = norm.replace(/\s+/g, '_');       // ex: 'TARDE_II' (código oficial)
  if (sessoesOficiais.includes(normCode)) return { status: 'MAPPED', code: normCode };
  if (aliasesConhecidos[norm]) return { status: 'MAPPED', code: aliasesConhecidos[norm], viaAlias: true };
  return { status: 'UNMAPPED', rawValue: sessaoRaw, normalized: norm };
}

function parseTextoColado(texto) {
  const linhas = (texto || '').split(/\r?\n/).map(l => l.trim());
  const regexPremio = /^(\d{1,2})[°º]?\s*PR[EÊ]MIO$/i;
  const regexPremioInline = /^(\d{1,2})[°º]?\s*PR[EÊ]MIO\s*[:\-]?\s*(\d{1,4})$/i;
  const regexDia = /^(?:Dia\s+)?(\d{2}\/\d{2}\/\d{4})$/i;
  const regexExtracao = /^(?:Extra[cç][aã]o\s+)?(.+)$/i;
  // Cabeçalho de sessão solto (formato da V6.3: linha "MANHÃ" / "TARDE II" sozinha)
  const regexSessaoSolta = /^(MANH[ÃA]|TARDE\s*II|TARDE|NOITE)$/i;

  const blocos = [];
  let atual = null;
  let posicaoPendente = null;
  let ultimaDataVista = null;

  const novoBloco = (sessaoRaw) => {
    // No formato da V6.3 a data vem ANTES do cabeçalho de sessão; herda a data
    // do bloco anterior para não perder a associação data -> extração.
    const dataHereda = (atual && !atual.itens.length && atual.data) ? atual.data
      : (ultimaDataVista || null);
    if (atual) blocos.push(atual);
    atual = { sessaoRaw: sessaoRaw || null, data: dataHereda, itens: [] };
    posicaoPendente = null;
  };

  for (const raw of linhas) {
    if (!raw) continue;
    let m;

    if ((m = regexSessaoSolta.exec(raw))) {
      novoBloco(m[0]);
      continue;
    }
    if ((m = regexExtracao.exec(raw)) && /^extra[cç][aã]o/i.test(raw)) {
      novoBloco(m[1].trim());
      continue;
    }
    if ((m = regexDia.exec(raw))) {
      // Data nova só pode ir para um bloco ainda sem itens; se o bloco atual já
      // tem resultados (fim de um dia), fecha ele e abre outro.
      if (atual && atual.itens.length > 0) {
        blocos.push(atual);
        atual = null;
      }
      if (!atual) atual = { sessaoRaw: null, data: null, itens: [] };
      atual.data = m[1];
      ultimaDataVista = m[1];
      posicaoPendente = null;
      continue;
    }
    if ((m = regexPremioInline.exec(raw))) {
      const pos = parseInt(m[1], 10);
      const validacao = validarMilhar(m[2]);
      if (!atual) atual = { sessaoRaw: null, data: null, itens: [] };
      atual.itens.push({ position: pos, rawValue: m[2], ...validacao });
      posicaoPendente = null;
      continue;
    }
    if ((m = regexPremio.exec(raw))) {
      posicaoPendente = parseInt(m[1], 10);
      continue;
    }
    if (posicaoPendente != null && atual) {
      const validacao = validarMilhar(raw);
      atual.itens.push({ position: posicaoPendente, rawValue: raw, ...validacao });
      posicaoPendente = null;
    }
  }
  if (atual) blocos.push(atual);
  // Só blocos com itens importam: um bloco só com data/sessão não gera resultado.
  return blocos.filter(b => b.itens.length > 0);
}

// Monta a pré-visualização completa a partir dos blocos interpretados,
// aplicando a classificação de sessão a cada bloco.
function gerarPrevisualizacao(texto, aliasesConhecidos = {}) {
  const blocos = parseTextoColado(texto);
  const linhas = [];
  const sessoesNaoMapeadas = new Map();
  let validos = 0, invalidos = 0;

  blocos.forEach(bloco => {
    const sessaoInfo = classificarSessao(bloco.sessaoRaw, SESSOES_OFICIAIS, aliasesConhecidos);
    if (sessaoInfo.status === 'UNMAPPED' && !sessoesNaoMapeadas.has(sessaoInfo.normalized)) {
      sessoesNaoMapeadas.set(sessaoInfo.normalized, bloco.sessaoRaw);
    }
    bloco.itens.forEach(item => {
      if (item.valid) validos++; else invalidos++;
      linhas.push({
        data: bloco.data,
        sessaoRaw: bloco.sessaoRaw,
        sessaoStatus: sessaoInfo.status,
        sessaoCode: sessaoInfo.code || null,
        position: item.position,
        numero: item.number,
        valorOriginal: item.rawValue,
        corrigidoComZero: !!item.corrigido,
        valido: item.valid,
        erro: item.error
      });
    });
  });

  return {
    registrosEncontrados: linhas.length,
    registrosValidos: validos,
    registrosInvalidos: invalidos,
    sessoesNaoMapeadas: [...sessoesNaoMapeadas.entries()].map(([normalized, rawValue]) => ({ normalized, rawValue })),
    linhas
  };
}

module.exports = { normalizarTexto, validarMilhar, classificarSessao, parseTextoColado, gerarPrevisualizacao, SESSOES_OFICIAIS };
