// =====================================================================
// LOTOCE QUANT INTELLIGENCE PLATFORM — SERVIDOR (FASES 1-3)
// Banco único PostgreSQL. Endpoints reais: nenhum botão decorativo.
// =====================================================================
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const { Pool } = require('pg');
const { gerarPrevisualizacao, validarMilhar, classificarSessao, SESSOES_OFICIAIS } = require('./parser/textParser.js');
const { carregarSerie } = require('./lib/serie.js');
const { resumoAnalise } = require('./lib/analise.js');
const { rodarBacktestComCache } = require('./lib/backtest.js');
const { montarResposta, avaliarPrevisoes, carregarPesosFinais } = require('./lib/previsoes.js');
const { MOTORES } = require('./lib/motores.js');
const { avaliarIA, treinarFinal, justificarTendencia, tendenciasDo1oPremio } = require('./lib/ia.js');
const { simularMonteCarlo } = require('./lib/montecarlo.js');

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static('public'));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false }
});

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
async function registrarAuditoria(eventType, payload) {
  await pool.query('INSERT INTO audit_events (event_type, payload_json) VALUES ($1, $2)', [eventType, payload]);
}

async function carregarAliasesConhecidos() {
  const { rows } = await pool.query(
    `SELECT sa.raw_value, sc.code FROM session_aliases sa
     JOIN sessions_config sc ON sc.id = sa.session_id
     WHERE sa.decision = 'MAPPED'`
  );
  const mapa = {};
  rows.forEach(r => { mapa[r.raw_value.toUpperCase()] = r.code; });
  return mapa;
}

// Normaliza datas vindas de planilhas (texto "DD/MM/AAAA", "AAAA-MM-DD" ou
// serial do Excel). Devolve "DD/MM/AAAA" ou null — nunca adivinha.
function normalizarData(valor) {
  if (valor == null || valor === '') return null;
  if (valor instanceof Date && !isNaN(valor)) {
    const p = n => String(n).padStart(2, '0');
    return `${p(valor.getDate())}/${p(valor.getMonth() + 1)}/${valor.getFullYear()}`;
  }
  const s = String(valor).trim();
  let m = /^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/.exec(s);
  if (m) return `${m[1]}/${m[2]}/${m[3]}`;
  m = /^(\d{4})[\/\-](\d{2})[\/\-](\d{2})$/.exec(s);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  // serial do Excel (dias desde 30/12/1899)
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const data = new Date(Date.UTC(1899, 11, 30) + Math.floor(parseFloat(s)) * 86400000);
    const p = n => String(n).padStart(2, '0');
    return `${p(data.getUTCDate())}/${p(data.getUTCMonth() + 1)}/${data.getUTCFullYear()}`;
  }
  return null;
}

function eventDatetimeLogico(dataStr, sessionCode) {  // dataStr no formato DD/MM/AAAA. Sem horário oficial disponível na colagem manual,
  // usa ordenação lógica conhecida do regulamento (registrando a origem, seção 19).
  const [d, m, a] = dataStr.split('/');
  const horaLogica = {
    MANHA: '11:00:00', TARDE: '14:00:00', TARDE_II: '15:45:00', NOITE: '19:00:00'
  }[sessionCode] || '12:00:00';
  return `${a}-${m}-${d}T${horaLogica}`;
}

// ---------------------------------------------------------------------
// CONFIRMAÇÃO DE IMPORTAÇÃO (compartilhada entre colagem e Excel)
// Recebe as linhas já validadas na pré-visualização + decisões explícitas
// de sessão. Grava em transação e audita. Nada é gravado sem confirmação.
// ---------------------------------------------------------------------
async function confirmarImportacao(client, { importJobId, linhas, mapeamentosSessao = {}, sobrescreverDuplicados = false, kind }) {
  // Resolve sessões não mapeadas conforme decisão explícita do usuário
  const naoMapeadas = new Map();
  linhas.forEach(l => {
    if (l.sessaoStatus === 'UNMAPPED' && l.sessaoRaw && !naoMapeadas.has(l.sessaoRaw)) {
      naoMapeadas.set(l.sessaoRaw, l.sessaoRaw);
    }
  });

  for (const [rawValue] of naoMapeadas) {
    const decisao = mapeamentosSessao[rawValue]; // código oficial | 'NEW' | 'IGNORE'
    if (!decisao) continue; // segue não mapeada, linhas não gravadas

    let sessionId;
    let codeAplicado;
    if (decisao === 'NEW') {
      const codeNovo = rawValue.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim().replace(/\s+/g, '_');
      const r = await client.query(
        `INSERT INTO sessions_config (code, label, sort_order) VALUES ($1,$2, (SELECT COALESCE(MAX(sort_order),0)+1 FROM sessions_config))
         ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`,
        [codeNovo, rawValue]
      );
      sessionId = r.rows[0].id;
      codeAplicado = codeNovo;
    } else if (decisao === 'IGNORE') {
      await client.query(
        `INSERT INTO session_aliases (raw_value, session_id, decision) VALUES ($1, NULL, 'IGNORED') ON CONFLICT (raw_value) DO NOTHING`,
        [rawValue]
      );
      continue;
    } else {
      const r = await client.query('SELECT id FROM sessions_config WHERE code = $1', [decisao]);
      if (!r.rows.length) continue;
      sessionId = r.rows[0].id;
      codeAplicado = decisao;
      await client.query(
        `INSERT INTO session_aliases (raw_value, session_id, decision) VALUES ($1, $2, 'MAPPED') ON CONFLICT (raw_value) DO NOTHING`,
        [rawValue, sessionId]
      );
    }
    linhas.forEach(l => {
      if (l.sessaoRaw === rawValue) {
        l.sessaoStatus = 'MAPPED';
        l.sessaoCode = codeAplicado;
      }
    });
  }

  // Agrupa por (data, sessão) para criar um draw por grupo
  const grupos = new Map();
  linhas.forEach(l => {
    if (!l.valido || l.sessaoStatus !== 'MAPPED' || !l.data) return;
    const chave = `${l.data}|${l.sessaoCode}`;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(l);
  });

  let inseridos = 0, ignoradosPorDuplicidade = 0;

  for (const [chave, linhasGrupo] of grupos) {
    const [data, sessionCode] = chave.split('|');
    const sessaoRow = await client.query('SELECT id FROM sessions_config WHERE code = $1', [sessionCode]);
    if (!sessaoRow.rows.length) continue;
    const sessionId = sessaoRow.rows[0].id;

    const drawExistente = await client.query(
      `SELECT id FROM draws WHERE draw_date = to_date($1,'DD/MM/YYYY') AND session_id = $2`,
      [data, sessionId]
    );

    let drawId;
    if (drawExistente.rows.length) {
      drawId = drawExistente.rows[0].id;
    } else {
      const novoDraw = await client.query(
        `INSERT INTO draws (draw_date, session_id, event_datetime, temporal_source, source, import_job_id)
         VALUES (to_date($1,'DD/MM/YYYY'), $2, $3, 'LOGICAL_SESSION_ORDER', $4, $5) RETURNING id`,
        [data, sessionId, eventDatetimeLogico(data, sessionCode), kind, importJobId]
      );
      drawId = novoDraw.rows[0].id;
    }

    for (const l of linhasGrupo) {
      const existente = await client.query(
        'SELECT number FROM draw_results WHERE draw_id = $1 AND position = $2', [drawId, l.position]
      );
      if (existente.rows.length) {
        if (!sobrescreverDuplicados) { ignoradosPorDuplicidade++; continue; }
        await client.query('UPDATE draw_results SET number = $1 WHERE draw_id = $2 AND position = $3',
          [l.numero, drawId, l.position]);
      } else {
        await client.query('INSERT INTO draw_results (draw_id, position, number) VALUES ($1,$2,$3)',
          [drawId, l.position, l.numero]);
      }
      inseridos++;
    }
  }

  await client.query(`UPDATE import_jobs SET status='CONFIRMED', confirmed_at=now() WHERE id=$1`, [importJobId]);
  return { inseridos, ignoradosPorDuplicidade };
}

// ---------------------------------------------------------------------
// FASE 3/4 — COLAGEM MANUAL: pré-visualização (não grava nada ainda)
// ---------------------------------------------------------------------
app.post('/api/import/paste/preview', async (req, res) => {
  try {
    const { texto } = req.body;
    if (!texto || !texto.trim()) return res.status(400).json({ erro: 'Nenhum texto informado.' });

    const aliasesConhecidos = await carregarAliasesConhecidos();
    const preview = gerarPrevisualizacao(texto, aliasesConhecidos);

    // checa duplicidade contra o banco para as linhas válidas e com sessão já mapeada
    for (const linha of preview.linhas) {
      if (!linha.valido || linha.sessaoStatus !== 'MAPPED' || !linha.data) continue;
      const { rows } = await pool.query(
        `SELECT dr.number FROM draws d
         JOIN draw_results dr ON dr.draw_id = d.id
         JOIN sessions_config sc ON sc.id = d.session_id
         WHERE d.draw_date = to_date($1,'DD/MM/YYYY') AND sc.code = $2 AND dr.position = $3`,
        [linha.data, linha.sessaoCode, linha.position]
      );
      linha.duplicado = rows.length > 0;
      linha.valorExistente = rows.length > 0 ? rows[0].number : null;
    }

    const job = await pool.query(
      `INSERT INTO import_jobs (kind, raw_payload, records_found, records_valid, records_invalid, duplicates_found, errors_json)
       VALUES ('MANUAL_PASTE', $1, $2, $3, $4, $5, $6) RETURNING id`,
      [texto, preview.registrosEncontrados, preview.registrosValidos, preview.registrosInvalidos,
       preview.linhas.filter(l => l.duplicado).length,
       JSON.stringify(preview.linhas.filter(l => !l.valido))]
    );

    res.json({ importJobId: job.rows[0].id, ...preview });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao processar pré-visualização.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// FASE 3 — COLAGEM MANUAL: confirmação (grava de fato no banco)
// ---------------------------------------------------------------------
app.post('/api/import/paste/confirm', async (req, res) => {
  const client = await pool.connect();
  try {
    const { importJobId, texto, mapeamentosSessao = {}, sobrescreverDuplicados = false } = req.body;
    const aliasesConhecidos = await carregarAliasesConhecidos();
    const preview = gerarPrevisualizacao(texto, aliasesConhecidos);

    await client.query('BEGIN');
    const r = await confirmarImportacao(client, {
      importJobId, linhas: preview.linhas, mapeamentosSessao, sobrescreverDuplicados, kind: 'MANUAL_PASTE'
    });
    await client.query('COMMIT');

    await registrarAuditoria('IMPORT', { importJobId, ...r, kind: 'MANUAL_PASTE' });
    res.json({ ok: true, ...r });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ erro: 'Falha ao confirmar importação.', detalhe: e.message });
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------
// FASE 2 — IMPORTAÇÃO EXCEL: pré-visualização
// Espera colunas reconhecíveis (data, sessão, posição/prêmio, milhar).
// Aceita tanto uma aba única com as três sessões quanto arquivos separados.
// ---------------------------------------------------------------------
app.post('/api/import/excel/preview', upload.single('arquivo'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ erro: 'Nenhum arquivo enviado.' });
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const aliasesConhecidos = await carregarAliasesConhecidos();

    const linhasTotais = [];
    wb.SheetNames.forEach(nomeAba => {
      const planilha = XLSX.utils.sheet_to_json(wb.Sheets[nomeAba], { header: 1, defval: '' });
      // detecta cabeçalho pela primeira linha não vazia com termos conhecidos
      const header = planilha[0].map(h => String(h).trim().toUpperCase());
      const idxData = header.findIndex(h => h.includes('DATA') || h.includes('DIA'));
      const idxSessao = header.findIndex(h => h.includes('SESS') || h.includes('EXTRA'));
      const idxPosicao = header.findIndex(h => h.includes('POSI') || h.includes('PR')); // "PRÊMIO"
      const idxMilhar = header.findIndex(h => h.includes('MILHAR') || h.includes('N') || h.includes('NUM'));

      if (idxData === -1 || idxSessao === -1 || idxMilhar === -1) {
        linhasTotais.push({ erroEstrutura: `Aba "${nomeAba}": não consegui identificar as colunas de data/sessão/milhar automaticamente.` });
        return;
      }

      for (let i = 1; i < planilha.length; i++) {
        const linha = planilha[i];
        if (!linha || linha.every(c => c === '')) continue;
        const dataRaw = String(linha[idxData] || '').trim();
        const sessaoRaw = String(linha[idxSessao] || '').trim();
        const posicaoRaw = idxPosicao !== -1 ? String(linha[idxPosicao] || '').trim() : '';
        const milharRaw = String(linha[idxMilhar] || '').trim();

        const sessaoInfo = classificarSessao(sessaoRaw, SESSOES_OFICIAIS, aliasesConhecidos);
        const validacao = validarMilhar(milharRaw);
        const dataNormalizada = normalizarData(linha[idxData]);
        const posicao = parseInt(posicaoRaw, 10);
        const posicaoValida = Number.isInteger(posicao) && posicao >= 1 && posicao <= 10;

        linhasTotais.push({
          aba: nomeAba, data: dataNormalizada, dataOriginal: dataRaw,
          sessaoRaw, sessaoStatus: sessaoInfo.status, sessaoCode: sessaoInfo.code || null,
          position: posicaoValida ? posicao : null, numero: validacao.number, valorOriginal: milharRaw,
          corrigidoComZero: !!validacao.corrigido,
          valido: validacao.valid && !!dataNormalizada,
          erro: !dataNormalizada ? 'data inválida (esperado DD/MM/AAAA)' : validacao.error
        });
      }
    });

    const validos = linhasTotais.filter(l => l.valido).length;
    const invalidos = linhasTotais.filter(l => l.valido === false).length;
    const sessoesNaoMapeadas = [...new Set(linhasTotais.filter(l => l.sessaoStatus === 'UNMAPPED').map(l => l.sessaoRaw))]
      .map(rawValue => ({ rawValue }));

    const job = await pool.query(
      `INSERT INTO import_jobs (kind, original_filename, records_found, records_valid, records_invalid, errors_json)
       VALUES ('EXCEL', $1, $2, $3, $4, $5) RETURNING id`,
      [req.file.originalname, linhasTotais.length, validos, invalidos, JSON.stringify(linhasTotais.filter(l => l.valido === false))]
    );

    res.json({ importJobId: job.rows[0].id, registrosEncontrados: linhasTotais.length, registrosValidos: validos,
      registrosInvalidos: invalidos, sessoesNaoMapeadas, linhas: linhasTotais });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao processar o Excel.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// FASE 2 — IMPORTAÇÃO EXCEL: confirmação (grava no banco)
// Usa as mesmas regras da colagem: nada é gravado sem confirmação explícita.
// ---------------------------------------------------------------------
app.post('/api/import/excel/confirm', async (req, res) => {
  const client = await pool.connect();
  try {
    const { importJobId, linhas, mapeamentosSessao = {}, sobrescreverDuplicados = false } = req.body || {};
    if (!importJobId || !Array.isArray(linhas) || !linhas.length) {
      return res.status(400).json({ erro: 'Envie importJobId e as linhas da pré-visualização.' });
    }

    // Revalida no servidor (a pré-visualização é sugestão, não verdade):
    // cada linha precisa de data válida, sessão mapeável e milhar de 4 dígitos.
    const linhasValidas = [];
    for (const l of linhas) {
      const validacao = validarMilhar(String(l.numero ?? ''));
      const data = normalizarData(l.data);
      if (!validacao.valid || !data) continue;
      linhasValidas.push({
        ...l,
        data,
        numero: validacao.number,
        position: Number.isInteger(l.position) && l.position >= 1 && l.position <= 10 ? l.position : null,
        valido: true,
        sessaoStatus: l.sessaoStatus || 'UNMAPPED'
      });
    }

    // Sem posição explícita (planilha sem coluna de prêmio): numera pela ordem
    // de aparição dentro de cada (data, sessão), uma vez.
    const contador = new Map();
    linhasValidas.forEach(l => {
      if (l.position != null) return;
      const chave = `${l.data}|${l.sessaoCode || l.sessaoRaw}`;
      const prox = (contador.get(chave) || 0) + 1;
      contador.set(chave, prox);
      l.position = prox <= 10 ? prox : null;
    });

    const utilizaveis = linhasValidas.filter(l => l.position != null);
    if (!utilizaveis.length) {
      return res.status(400).json({ erro: 'Nenhuma linha válida para gravar (data, sessão ou milhar inválidos).' });
    }

    await client.query('BEGIN');
    const r = await confirmarImportacao(client, {
      importJobId, linhas: utilizaveis, mapeamentosSessao, sobrescreverDuplicados, kind: 'EXCEL_IMPORT'
    });
    await client.query('COMMIT');

    await registrarAuditoria('IMPORT', { importJobId, ...r, kind: 'EXCEL_IMPORT' });
    res.json({ ok: true, ...r, ignoradasPorValidacao: linhas.length - utilizaveis.length });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ erro: 'Falha ao confirmar importação do Excel.', detalhe: e.message });
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------
// HISTÓRICO
// ---------------------------------------------------------------------
app.get('/api/draws', async (req, res) => {
  const { dataInicio, dataFim, sessao, limit = 100 } = req.query;
  const condicoes = [];
  const params = [];
  if (dataInicio) { params.push(dataInicio); condicoes.push(`d.draw_date >= $${params.length}`); }
  if (dataFim) { params.push(dataFim); condicoes.push(`d.draw_date <= $${params.length}`); }
  if (sessao) { params.push(sessao); condicoes.push(`sc.code = $${params.length}`); }
  const where = condicoes.length ? 'WHERE ' + condicoes.join(' AND ') : '';
  params.push(parseInt(limit, 10) || 100);

  const { rows } = await pool.query(
    `SELECT d.id, d.draw_date, sc.code AS sessao, d.event_datetime, d.temporal_source,
            json_agg(json_build_object('position', dr.position, 'number', dr.number) ORDER BY dr.position) AS resultados
     FROM draws d
     JOIN sessions_config sc ON sc.id = d.session_id
     JOIN draw_results dr ON dr.draw_id = d.id
     ${where}
     GROUP BY d.id, sc.code
     ORDER BY d.event_datetime DESC
     LIMIT $${params.length}`,
    params
  );
  res.json(rows);
});

// ---------------------------------------------------------------------
// ANÁLISE — resumo real (sem dados inventados; se não houver dados
// suficientes, o próprio endpoint informa isso, conforme regra 68/38 do prompt)
// ---------------------------------------------------------------------
app.get('/api/analysis/summary', async (req, res) => {
  try {
    const totais = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM draws) AS total_sorteios,
        (SELECT COUNT(*) FROM draw_results) AS total_resultados,
        (SELECT MIN(draw_date) FROM draws) AS data_mais_antiga,
        (SELECT MAX(draw_date) FROM draws) AS data_mais_recente
    `);

    const porSessao = await pool.query(`
      SELECT sc.code, COUNT(*) AS total
      FROM draws d JOIN sessions_config sc ON sc.id = d.session_id
      GROUP BY sc.code ORDER BY sc.code
    `);

    const totalResultados = parseInt(totais.rows[0].total_resultados, 10);
    const MINIMO_PARA_ANALISE = 50; // limiar simples e conservador — nada de fingir robustez estatística com poucos dados

    // Análise completa (frequência, atrasos, dígitos, χ², centenas, repetição)
    let analise = null;
    if (totalResultados >= MINIMO_PARA_ANALISE) {
      const serie = await carregarSerie(pool);
      analise = resumoAnalise(serie, { janelaFrequencia: 500, limiteTop: 10 });
    }

    res.json({
      totalSorteios: parseInt(totais.rows[0].total_sorteios, 10),
      totalResultados,
      dataMaisAntiga: totais.rows[0].data_mais_antiga,
      dataMaisRecente: totais.rows[0].data_mais_recente,
      porSessao: porSessao.rows,
      dadosSuficientesParaAnalise: totalResultados >= MINIMO_PARA_ANALISE,
      minimoRecomendado: MINIMO_PARA_ANALISE,
      top10MaisFrequentes: analise ? analise.topMaisFrequentes.map(f => ({ number: f.numero, freq: f.freq })) : [],
      analise,
      aviso: totalResultados < MINIMO_PARA_ANALISE
        ? `Dados insuficientes para análise de frequência confiável (há ${totalResultados} resultado(s) gravado(s); recomendo pelo menos ${MINIMO_PARA_ANALISE}).`
        : null
    });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao calcular o resumo.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// BACKTEST WALK-FORWARD (Fase 4) — mede cada motor contra o baseline
// aleatório, sem vazamento de futuro. Parâmetros explícitos; o relatório
// é o mesmo que a aba Laboratório mostra.
// ---------------------------------------------------------------------
app.post('/api/analysis/backtest', async (req, res) => {
  try {
    const {
      topK = 10, janela = 500, passo = 1, ultimos = null,
      sessao = null, persistir = false
    } = req.body || {};

    const serie = await carregarSerie(pool, { sessao });
    const relatorio = rodarBacktestComCache(serie, { topK, janela, passo, ultimos });
    if (relatorio.erro) return res.status(400).json(relatorio);

    // Registro do experimento (auditoria): uma linha por motor, como o
    // schema prevê (backtest_runs.model_id). Só quando pedido.
    if (persistir) {
      for (const m of relatorio.motores) {
        const modelo = await pool.query(
          `INSERT INTO models (name, version, parameters_json)
           VALUES ($1, 'v1', $2)
           ON CONFLICT (name, version) DO UPDATE SET parameters_json = EXCLUDED.parameters_json
           RETURNING id`,
          [m.id, JSON.stringify({ nome: m.nome, desc: m.desc })]
        );
        await pool.query(
          `INSERT INTO backtest_runs (model_id, started_at, finished_at, params_json, results_json)
           VALUES ($1, now(), now(), $2, $3)`,
          [modelo.rows[0].id,
           JSON.stringify({ ...relatorio.config, sessao: sessao || 'TODAS', periodo: relatorio.periodo }),
           JSON.stringify({
             nAvaliacoes: relatorio.nAvaliacoes,
             acertos1o: m.acertos1o, taxa1o: m.taxa1o,
             acertosAlgum: m.acertosAlgum, taxaAlgum: m.taxaAlgum,
             icAlgum: m.icAlgum, lift: m.comparacaoAoAleatorio.lift,
             pValor: m.comparacaoAoAleatorio.pValor,
             veredito: m.comparacaoAoAleatorio.veredito,
             esperadoTeorico: relatorio.esperadoTeorico
           })]
        );
      }
      await registrarAuditoria('BACKTEST', {
        topK, janela, passo, ultimos, sessao: sessao || 'TODAS',
        nAvaliacoes: relatorio.nAvaliacoes, periodo: relatorio.periodo
      });
    }

    res.json(relatorio);
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao executar o backtest.', detalhe: e.message });
  }
});

// Lista oficial de motores (fonte única para a UI)
app.get('/api/analysis/motores', (req, res) => {
  res.json(MOTORES.map(m => ({ id: m.id, nome: m.nome, desc: m.desc })));
});

// ---------------------------------------------------------------------
// LABORATÓRIO DE IA (experimental) — treino walk-forward em background.
// O POST dispara; o GET /api/ia/status acompanha progresso e devolve o
// último relatório (cache em memória; persistido em backtest_runs para
// sobreviver a cold start do Render).
// ---------------------------------------------------------------------
let iaEmAndamento = false;
let iaProgresso = { fase: 'idle', pct: 0 };
let ultimoIARelatorio = null;

app.post('/api/ia/treinar', async (req, res) => {
  if (iaEmAndamento) return res.json({ iniciado: false, motivo: 'ja_em_andamento' });
  const { minTreino = 1500, blocos = 3 } = req.body || {};
  iaEmAndamento = true;
  iaProgresso = { fase: 'iniciando', pct: 0, iniciadoEm: new Date().toISOString() };
  res.json({ iniciado: true });

  (async () => {
    try {
      const serie = await carregarSerie(pool, {});
      const relatorio = await avaliarIA(serie, {
        minTreino, blocos, semente: 42,
        aoProgresso: (fase, pct) => {
          iaProgresso = { fase, pct: Math.round(pct * 100) / 100, iniciadoEm: iaProgresso.iniciadoEm };
        }
      });
      if (relatorio.erro) {
        iaProgresso = { fase: 'erro', pct: 0, erro: relatorio.erro };
        return;
      }

      // --- modelo final para as previsões (6º motor): janela recente de
      // todos os dados, mesmo protocolo do walk-forward. Falha aqui não
      // derruba o relatório do laboratório.
      try {
        iaProgresso = { fase: 'modelo_final', pct: 0, iniciadoEm: iaProgresso.iniciadoEm };
        const fin = await treinarFinal(serie, {
          maxTreino: 3000, semente: 42,
          aoProgresso: (fase, pct) => {
            iaProgresso = { fase, pct: Math.round(pct * 100) / 100, iniciadoEm: iaProgresso.iniciadoEm };
          }
        });
        if (fin.erro) {
          relatorio.modeloFinal = { erro: fin.erro };
        } else {
          await pool.query(
            `INSERT INTO models (name, version, parameters_json)
             VALUES ('ia_final', 'v1', $1)
             ON CONFLICT (name, version) DO UPDATE SET parameters_json = EXCLUDED.parameters_json`,
            [JSON.stringify(fin.pesos)]
          );
          relatorio.modeloFinal = {
            treinadoEm: fin.pesos.treinadoEm, periodo: fin.pesos.periodo,
            nSorteios: fin.pesos.nSorteios, maxTreino: fin.pesos.maxTreino,
            tempoMs: fin.tempoMs
          };
        }
      } catch (eFinal) {
        relatorio.modeloFinal = { erro: eFinal.message };
      }

      // persiste (mesmo padrão do backtest): uma linha por execução do lab
      const modelo = await pool.query(
        `INSERT INTO models (name, version, parameters_json)
         VALUES ('ia_lab', 'v1', $1)
         ON CONFLICT (name, version) DO UPDATE SET parameters_json = EXCLUDED.parameters_json
         RETURNING id`,
        [JSON.stringify(relatorio.config)]
      );
      await pool.query(
        `INSERT INTO backtest_runs (model_id, started_at, finished_at, params_json, results_json)
         VALUES ($1, now(), now(), $2, $3)`,
        [modelo.rows[0].id, JSON.stringify(relatorio.config), JSON.stringify(relatorio)]
      );
      await registrarAuditoria('IA_TREINO', {
        veredito: relatorio.vereditoGeral,
        nAvaliacoes: relatorio.nAvaliacoes,
        periodo: relatorio.periodo,
        tempoMs: relatorio.tempoMs
      });
      ultimoIARelatorio = relatorio;
      iaProgresso = { fase: 'pronto', pct: 1, terminadoEm: new Date().toISOString() };
    } catch (e) {
      await registrarAuditoria('IA_TREINO', { erro: e.message }).catch(() => {});
      iaProgresso = { fase: 'erro', pct: 0, erro: e.message };
    } finally {
      iaEmAndamento = false;
    }
  })();
});

app.get('/api/ia/status', async (req, res) => {
  try {
    let relatorio = ultimoIARelatorio;
    if (!relatorio) {
      const { rows } = await pool.query(
        `SELECT br.results_json FROM backtest_runs br
         JOIN models m ON m.id = br.model_id
         WHERE m.name = 'ia_lab' ORDER BY br.id DESC LIMIT 1`
      );
      if (rows[0] && rows[0].results_json) {
        relatorio = typeof rows[0].results_json === 'string'
          ? JSON.parse(rows[0].results_json)
          : rows[0].results_json;
      }
    }
    res.json({ emAndamento: iaEmAndamento, progresso: iaProgresso, relatorio: relatorio || null });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao ler o status do laboratório.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// MONTE CARLO DE BANCA — simulação síncrona (rápida, ≤1s)
// ---------------------------------------------------------------------
app.post('/api/montecarlo', (req, res) => {
  try {
    const r = simularMonteCarlo(req.body || {});
    if (r.erro) return res.status(400).json(r);
    res.json(r);
  } catch (e) {
    res.status(500).json({ erro: 'Falha na simulação de Monte Carlo.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// PREVISÕES CONGELADAS (Fase 4) — gera para o próximo sorteio oficial,
// avalia as anteriores contra os resultados que já chegaram.
// ---------------------------------------------------------------------
app.get('/api/predictions', async (req, res) => {
  try {
    const resposta = await montarResposta(pool, { topK: 10, janela: 500 });
    res.json(resposta);
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao montar as previsões.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// MODO 1º PRÊMIO (botão da UI) — 10 oportunidades para o 1º prêmio.
// O mesmo motor `tendencia` das Previsões, congelado antes do sorteio
// (hash + corte, auditável em prediction_runs). A resposta traz o "porquê"
// de cada milhar — momentum e atraso do 1º prêmio — e as tendências
// detectadas, em vez de um padrão formal pronto. O selo é a linha
// `ia_tendencia` do walk-forward: veredito real, mesmo que seja empate.
// ---------------------------------------------------------------------
app.get('/api/premio1', async (req, res) => {
  try {
    // a série é lida UMA vez e reaproveitada na congelamento e na
    // justificativa (cada leitura inteira custa ~2,7 s no Neon)
    const serie = await carregarSerie(pool);
    const resposta = await montarResposta(pool, { topK: 10, janela: 500, serie });
    if (resposta.proxima.erro) {
      return res.status(400).json({ erro: resposta.proxima.erro });
    }

    const run = resposta.proxima.modelos.find(m => m.id === 'tendencia');
    if (!run) {
      return res.json({
        disponivel: false,
        alvo: resposta.proxima.alvo,
        motivo: 'O modelo final da IA ainda não foi treinado — abra a aba "IA & Monte Carlo" e clique em "Treinar modelos agora". Sem pesos não há 7º motor, e nada é inventado.'
      });
    }

    const pesos = await carregarPesosFinais(pool);
    const alvo = resposta.proxima.alvo;
    const numeros = (run.itens || []).map(i => i.numero);

    const justificativa = (pesos && numeros.length)
      ? justificarTendencia(pesos, serie, numeros, { alvo }) : [];
    const tendencias = (pesos && serie.length) ? tendenciasDo1oPremio(serie) : [];

    res.json({
      disponivel: true,
      alvo,
      dadosAte: resposta.dadosAte,
      congelado: { runId: run.runId, geradoEm: run.geradoEm },
      backtest: run.backtest,
      itens: justificativa.length
        ? justificativa
        : numeros.map(numero => ({ numero, digitos: [] })),
      tendencias
    });
  } catch (e) {
    res.status(500).json({
      erro: 'Falha ao montar as oportunidades do 1º prêmio.',
      detalhe: e.message
    });
  }
});

// ---------------------------------------------------------------------
// ATUALIZAÇÃO AUTOMÁTICA — coleta as páginas mais recentes da fonte
// oficial em segundo plano (com throttle) e reavalia as previsões.
// Responde na hora; o trabalho acontece depois.
// ---------------------------------------------------------------------
let autoSyncEmAndamento = false;
let ultimaAutoSyncMs = 0;
const AUTO_SYNC_INTERVALO_MS = 30 * 60 * 1000; // no máximo 1x por 30 min

app.post('/api/sync/auto', async (req, res) => {
  const agora = Date.now();
  if (autoSyncEmAndamento) return res.json({ iniciado: false, motivo: 'já_em_andamento' });
  if (agora - ultimaAutoSyncMs < AUTO_SYNC_INTERVALO_MS) {
    return res.json({ iniciado: false, motivo: 'throttle', proximaEmMs: AUTO_SYNC_INTERVALO_MS - (agora - ultimaAutoSyncMs) });
  }
  autoSyncEmAndamento = true;
  ultimaAutoSyncMs = agora;
  res.json({ iniciado: true });

  (async () => {
    try {
      const { sincronizarOficial } = require('./lib/syncOficial');
      // 3 páginas cobrem ~22 dias — o suficiente para recuperar atrasos
      // comuns sem transformar cada visita num backfill completo.
      const stats = await sincronizarOficial(pool, { paginaInicio: 1, paginaFim: 3 });
      const avaliadas = await avaliarPrevisoes(pool);
      await registrarAuditoria('SYNC_AUTO', {
        runId: stats.runId, paginas: stats.paginas,
        drawsInseridos: stats.drawsInseridos,
        resultadosInseridos: stats.resultadosInseridos,
        previsoesAvaliadas: avaliadas
      });
    } catch (e) {
      await registrarAuditoria('SYNC_AUTO', { erro: e.message }).catch(() => {});
    } finally {
      autoSyncEmAndamento = false;
    }
  })();
});

// ---------------------------------------------------------------------
// FONTE OFICIAL — sincronização (Fase 0)
// ---------------------------------------------------------------------
app.post('/api/sync/official', async (req, res) => {
  try {
    const { paginaInicio = 1, paginaFim = 1 } = req.body || {};
    const { sincronizarOficial } = require('./lib/syncOficial');
    const stats = await sincronizarOficial(pool, { paginaInicio, paginaFim });
    res.json({ ok: true, ...stats });
  } catch (e) {
    res.status(500).json({ erro: 'Falha na sincronização com a fonte oficial.', detalhe: e.message });
  }
});

// Últimos sorteios da fonte oficial (atalho para o dashboard)
app.get('/api/sync/last', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, pagina_inicio, pagina_fim, pages_fetched, draws_inseridos,
              resultados_inseridos, resultados_corrigidos, status, started_at, finished_at
       FROM sync_runs ORDER BY id DESC LIMIT 1`
    );
    res.json(rows[0] || null);
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao ler o último sync.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// AUDITORIA — eventos (imports, correções da fonte, decisões de sessão)
// ---------------------------------------------------------------------
app.get('/api/audit', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  try {
    const { rows } = await pool.query(
      `SELECT id, event_type, payload_json, created_at
       FROM audit_events ORDER BY id DESC LIMIT $1`, [limit]
    );
    res.json(rows);
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao ler a auditoria.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
// BACKUP — exportação completa da base (JSON)
// ---------------------------------------------------------------------
app.get('/api/backup', async (req, res) => {
  try {
    const sessoes = await pool.query('SELECT * FROM sessions_config ORDER BY sort_order');
    const draws = await pool.query(
      `SELECT d.id, d.draw_date, sc.code AS sessao, d.source, d.temporal_source,
              d.is_time_official, d.event_datetime, d.imported_at,
              json_agg(json_build_object('position', dr.position, 'number', dr.number)
                       ORDER BY dr.position) AS resultados
       FROM draws d
       JOIN sessions_config sc ON sc.id = d.session_id
       JOIN draw_results dr ON dr.draw_id = d.id
       GROUP BY d.id, sc.code
       ORDER BY d.event_datetime`
    );
    const jobs = await pool.query(
      `SELECT id, kind, status, records_found, records_valid, records_invalid,
              duplicates_found, created_at, confirmed_at FROM import_jobs ORDER BY id`
    );
    res.json({
      formato: 'LOTOCE-BACKUP-1',
      geradoEm: new Date().toISOString(),
      totalSorteios: draws.rows.length,
      sessoes: sessoes.rows,
      sorteios: draws.rows,
      importacoes: jobs.rows
    });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao gerar o backup.', detalhe: e.message });
  }
});

// ---------------------------------------------------------------------
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch (e) {
    res.status(500).json({ status: 'ok', database: 'disconnected', detalhe: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`LotoCE backend rodando na porta ${PORT}`));
