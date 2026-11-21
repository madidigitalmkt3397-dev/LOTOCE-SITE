// =====================================================================
// FONTE OFICIAL — coleta de https://lotece.com.br/resultados
// =====================================================================
// A página é HTML estático (servidor já entrega o resultado pronto, não
// precisa de navegador). Cada página cobre ~7,5 dias e NÃO tem limite
// estável de páginas: o histórico vai de 14/11/2026 até 05/01/2018
// (página 252). A partir da 253 a página volta vazia.
//
// Estrutura por bloco (verificada em 15/11/2026):
//   <div class="dataResultado">            <- UM wrapper para a página inteira
//     <div class="data branco">
//       <div class="texto-extracao">Extração Tarde II</div>
//       <div class="texto-dia"> Dia 30/04/2024  </div>
//     </div><br />
//     <div class="descricao"></div>
//     <ul><li><div class="premio">1° PRÊMIO</div>
//             <div class="numeros">4548</div></li> ... </ul>
//     ... repete ...
// </div>
// =====================================================================

const URL_BASE = 'https://lotece.com.br/resultados';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LOTOCE-Quant/1.0 (coleta oficial de resultados)';

const PAGINA_MAXIMA_CONHECIDA = 252; // última página com dados (05/01/2018)

function normalizarTexto(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
}

// =====================================================================
// Variantes de rótulo CONFIRMADAS na fonte oficial (varredura das 252
// páginas em 15/11/2026). Este mapa é fechado de propósito: só o que
// está aqui é convertido. Qualquer outro rótulo vira "desconhecido" e
// é contado em `sessoesDesconhecidas` — nunca é convertido por chute.
//
// As eras antigas da fonte ("Primeira/Segunda Extração" 2019-2021 e
// "9:00"/"4:00" 2018-2019) NÃO estão aqui: são 2 sorteios/dia e não
// sabemos se correspondem a MANHA/TARDE/NOITE. Precisam de decisão
// explícita antes de virarem sessão oficial.
// =====================================================================
const VARIANTES_ROTULO = new Map([
  // grafia com artigo: "Extração da Manhã" (300 ocorrências)
  ['DA_MANHA', 'MANHA'],
  ['DA_TARDE', 'TARDE'],
  ['DA_TARDE_II', 'TARDE_II'],
  ['DA_TARDE_2', 'TARDE_II'],
  ['DA_NOITE', 'NOITE'],

  // rótulo com a primeira letra cortada: "xtração noite" (12 ocorrências)
  ['XTRACAO_NOITE', 'NOITE'],
  ['XTRACAO_TARDE', 'TARDE'],
  ['XTRACAO_MANHA', 'MANHA'],
  ['XTRACAO_DA_MANHA', 'MANHA'],
  ['XTRACAO_DA_TARDE', 'TARDE'],
  ['XTRACAO_DA_TARDE_II', 'TARDE_II'],
  ['XTRACAO_DA_NOITE', 'NOITE'],

  // aspas/crase solta antes do rótulo (1 ocorrência)
  ["'EXTRACAO_DA_TARDE_II", 'TARDE_II'],
  ['"EXTRACAO_DA_TARDE_II', 'TARDE_II'],

  // grafia da 4ª extração: "Tarde 2" e "Tarde ll" (digitado com L minúsculo)
  ['TARDE_2', 'TARDE_II'],
  ['TARDE_LL', 'TARDE_II']
]);

// "Extração Tarde II" -> "TARDE_II" ; "Extração Manhã" -> "MANHA"
// Converte apenas as variantes listadas acima. O resto é devolvido como
// está, para o chamador contar como desconhecido em vez de gravar errado.
function codigoSessao(textoExtracao) {
  const bruto = normalizarTexto(textoExtracao)
    .replace(/^['"]+/, '')            // aspas/crase na frente
    .trim();
  const semPrefixo = bruto.replace(/^E?X?TRACAO\s*/, '');
  const codigo = semPrefixo.replace(/\s+/g, '_');
  if (VARIANTES_ROTULO.has(codigo)) return VARIANTES_ROTULO.get(codigo);
  return codigo;
}

// =====================================================================
// INDEXAÇÃO DA PÁGINA (detectada, não adivinhada)
// =====================================================================
// A fonte já mudou o significado do parâmetro `pg`:
//   - até ~15/11/2026: "pg=1" era a página mais recente (1-indexada);
//   - em 21/11/2026: a página sem parâmetros == "pg=0" é a mais recente e
//     "pg=1" já é a segunda (0-indexada). Quem buscava pg=1..3 perdia os
//     30 blocos mais novos (~7,5 dias de defasagem permanente).
// Em vez de fixar um valor, comparamos a página SEM parâmetros (sempre a
// mais recente, em ambos os esquemas) com "pg=1":
//   - mesmo primeiro bloco -> esquema antigo: lógica 1 = pg 1  (offset 0);
//   - pg=1 já mais antiga   -> esquema novo:  lógica 1 = pg 0  (offset -1).
// Resolvido uma vez por processo e cacheado. Se a detecção falhar (rede),
// o erro NÃO é cacheado: a próxima chamada tenta de novo.
let offsetCache = null;
let offsetPromessa = null;

function assinaturaPrimeiroBloco(html) {
  const blocos = extrairBlocos(html); // parser de regex: não depende de cheerio
  if (!blocos.length) return null;
  const b = blocos[0];
  return `${b.data}|${b.sessao}|${b.numeros.join(',')}`;
}

async function resolverOffsetPagina(opts = {}) {
  if (offsetCache !== null) return offsetCache;
  if (!offsetPromessa) {
    offsetPromessa = (async () => {
      const [base, pg1] = await Promise.all([
        buscarBruto(`${URL_BASE}`, opts),
        buscarBruto(`${URL_BASE}?page_id=&pg=1&data=`, opts)
      ]);
      const a = assinaturaPrimeiroBloco(base);
      const b = assinaturaPrimeiroBloco(pg1);
      offsetCache = (a && b && a === b) ? 0 : (a && b) ? -1 : 0;
      return offsetCache;
    })().finally(() => { offsetPromessa = null; });
  }
  return offsetPromessa;
}

// Somente para testes: esquece a detecção feita.
function __resetarOffsetPagina() {
  offsetCache = null;
  offsetPromessa = null;
}

// Baixa uma página de resultados.
// `pg` é a página LÓGICA (1 = mais recente), independente de como a fonte
// estiver indexando o parâmetro `pg` hoje (ver resolverOffsetPagina).
async function buscarPagina(pg, opts = {}) {
  const offset = await resolverOffsetPagina(opts);
  const param = Math.max(0, pg + offset);
  return buscarBruto(`${URL_BASE}?page_id=&pg=${param}&data=`, opts);
}

async function buscarBruto(url, { fetchImpl = fetch, timeoutMs = 25000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'pt-BR,pt;q=0.9' },
      signal: ctrl.signal
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} ao buscar ${url}`);
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

// Extrai os blocos {data, sessao, numeros[10]} de um HTML de resultados.
// Usa Cheerio quando disponível; caso contrário, um parser de regex tolerante.
function extrairBlocos(html, { cheerio = null } = {}) {
  if (cheerio) return extrairComCheerio(html, cheerio);
  return extrairComRegex(html);
}

function extrairComCheerio(html, cheerio) {
  const $ = cheerio.load(html);
  const blocos = [];
  const wrapper = $('.dataResultado').first();
  if (!wrapper.length) return blocos;

  let atual = null;
  wrapper.children().each((_, el) => {
    const no = $(el);
    if (no.is('ul')) {
      if (!atual) return;
      const numeros = [];
      no.find('li').each((__, li) => {
        const txt = $(li).find('.numeros').text().trim();
        if (/^\d{1,4}$/.test(txt)) numeros.push(txt.padStart(4, '0'));
      });
      if (numeros.length) {
        atual.numeros = numeros;
        blocos.push(atual);
      }
      atual = null;
      return;
    }
    const extracao = no.find('.texto-extracao').first().text().trim();
    if (!extracao) return;
    const diaTxt = no.find('.texto-dia').first().text().trim();
    const m = diaTxt.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    atual = {
      extracao,
      sessao: codigoSessao(extracao),
      data: m ? `${m[1]}/${m[2]}/${m[3]}` : null,
      dataISO: m ? `${m[3]}-${m[2]}-${m[1]}` : null,
      numeros: []
    };
  });
  return blocos;
}

// Fallback sem dependências: varre os cabeçalhos e associa a lista seguinte.
function extrairComRegex(html) {
  const blocos = [];
  const cabecalhoRe = /texto-extracao">\s*([^<]*?)\s*<\/div>[\s\S]{0,400}?texto-dia">\s*Dia\s*(\d{2}\/\d{2}\/\d{4})/gi;
  const cabecas = [];
  let m;
  while ((m = cabecalhoRe.exec(html)) !== null) {
    cabecas.push({ extracao: m[1], data: m[2], fim: cabecalhoRe.lastIndex });
  }
  cabecas.forEach((c, i) => {
    const fim = i + 1 < cabecas.length ? cabecas[i + 1].fim : html.length;
    const trecho = html.slice(c.fim, fim);
    const nums = [];
    const numRe = /class="numeros">\s*(\d{1,4})\s*<\/div>/g;
    let n;
    while ((n = numRe.exec(trecho)) !== null) nums.push(n[1].padStart(4, '0'));
    if (!nums.length) return;
    const [dd, mm, aaaa] = c.data.split('/');
    blocos.push({
      extracao: c.extracao,
      sessao: codigoSessao(c.extracao),
      data: c.data,
      dataISO: `${aaaa}-${mm}-${dd}`,
      numeros: nums
    });
  });
  return blocos;
}

module.exports = {
  URL_BASE,
  PAGINA_MAXIMA_CONHECIDA,
  normalizarTexto,
  codigoSessao,
  buscarPagina,
  extrairBlocos,
  resolverOffsetPagina,
  __resetarOffsetPagina
};
