// =====================================================================
// PREVISÕES CONGELADAS — gerar antes do sorteio, avaliar depois
// =====================================================================
// Regras (Fase 4+):
//  - A previsão é GRAVADA (prediction_runs + frozen_prediction_items)
//    ANTES do sorteio-alvo, com cutoff < target (constraint do schema).
//     - dataset_hash e model_hash tornam cada previsão auditável:
//       qualquer pessoa consegue reconstruir o que foi previsto e com
//       quais dados.
//  - A avaliação só acontece quando o resultado oficial chega; as
//    métricas ficam em prediction_results (hit do 1º prêmio, acertos).
//  - Agenda oficial: Manhã 11h · Tarde 14h · Tarde II 15h45 · Noite 19h
//    (fuso de Brasília, UTC-3, sem horário de verão desde 2019) e SEM
//    sorteios aos domingos (regra da própria fonte).
// =====================================================================

const crypto = require('crypto');
const { novoEstado, MOTORES } = require('./motores');
const { carregarSerie } = require('./serie');
const { rodarBacktestComCache } = require('./backtest');
const { preverIA, preverTendencia, tendenciasDo1oPremio } = require('./ia');

const SESSOES_AGENDA = [
  { code: 'MANHA', label: 'Manhã', hora: 11, min: 0 },
  { code: 'TARDE', label: 'Tarde', hora: 14, min: 0 },
  { code: 'TARDE_II', label: 'Tarde II', hora: 15, min: 45 },
  { code: 'NOITE', label: 'Noite', hora: 19, min: 0 }
];

function md5(s) { return crypto.createHash('md5').update(s).digest('hex'); }

// ---------------------------------------------------------------------
// Próximo sorteio oficial DEPOIS de `apos` (regra: seg–sáb, 4 horários)
// ---------------------------------------------------------------------
function proximoSorteio(apos = new Date()) {
  const alvoMs = apos.getTime();
  const wall = new Date(alvoMs - 3 * 3600 * 1000); // horário de Brasília em campos UTC
  for (let avanco = 0; avanco < 90; avanco++) {
    const dia = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + avanco));
    if (dia.getUTCDay() === 0) continue; // domingo: sem sorteio
    for (const s of SESSOES_AGENDA) {
      const ts = Date.UTC(dia.getUTCFullYear(), dia.getUTCMonth(), dia.getUTCDate(), s.hora + 3, s.min);
      if (ts > alvoMs) {
        const p = n => String(n).padStart(2, '0');
        const dataISO = `${dia.getUTCFullYear()}-${p(dia.getUTCMonth() + 1)}-${p(dia.getUTCDate())}`;
        return { dt: new Date(ts), sessao: s.code, label: s.label, dataISO };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// Modelo (linha em models) por motor — idempotente
// ---------------------------------------------------------------------
async function obterModelId(pool, motor) {
  const { rows } = await pool.query(
    `INSERT INTO models (name, version, parameters_json)
     VALUES ($1, 'v1', $2)
     ON CONFLICT (name, version) DO UPDATE SET parameters_json = EXCLUDED.parameters_json
     RETURNING id`,
    [motor.id, JSON.stringify({ nome: motor.nome, desc: motor.desc })]
  );
  return rows[0].id;
}

// ---------------------------------------------------------------------
// Pesos do Laboratório (models 'ia_final'). Sem pesos válidos → os
// motores de IA não existem (as previsões seguem com os 5 clássicos,
// sem inventar número).
// ---------------------------------------------------------------------
async function carregarPesosFinais(pool) {
  const { rows } = await pool.query(
    `SELECT parameters_json FROM models
     WHERE name = 'ia_final' AND version = 'v1' LIMIT 1`
  );
  if (!rows.length) return null;
  const pesos = typeof rows[0].parameters_json === 'string'
    ? JSON.parse(rows[0].parameters_json) : rows[0].parameters_json;
  // forma mínima utilizável: 4 posições em cada rede + metadado de treino.
  // Um run sem itens viraria cartão vazio na UI (previsão "fantasma").
  if (!pesos || !pesos.treinadoEm ||
      !Array.isArray(pesos.logistica) || pesos.logistica.length < 4 ||
      !Array.isArray(pesos.mlp) || pesos.mlp.length < 4) return null;
  return pesos;
}

// ---------------------------------------------------------------------
// 6º motor: IA experimental (ensemble das duas redes).
// 7º motor: Tendência do 1º Prêmio (mesmo ensemble + camada de tendência
//           do 1º prêmio — momentum curto vs. longo e atraso).
// Ambos congelam com o mesmo protocolo de hash/cutoff dos clássicos e o
// `versao` (treinadoEm) entra no model_hash: retreinar gera hash novo.
// ---------------------------------------------------------------------
async function carregarMotoresIA(pool, serie, alvo) {
  const pesos = await carregarPesosFinais(pool);
  if (!pesos) return [];
  const versao = pesos.treinadoEm;
  return [
    {
      id: 'ia',
      nome: 'IA · Experimental (rede + logística)',
      desc: 'Ensaio das duas redes treinadas no Laboratório (janela recente de todos os dados) — o selo mostra o backtest walk-forward real.',
      versao,
      prever: (_estado, { topK }) => preverIA(pesos, serie, { topK, alvo })
    },
    {
      id: 'tendencia',
      nome: 'IA · Tendência do 1º Prêmio',
      desc: '7º motor, 100% focado no 1º prêmio: as redes decidem e a camada de tendência lê o movimento (momentum e atraso) do 1º prêmio. Não é markov, não é monte carlo — é leitura de tendência.',
      versao,
      prever: (_estado, { topK }) => preverTendencia(pesos, serie, { topK, alvo })
    }
  ];
}

// ---------------------------------------------------------------------
// Selo honesto por linha do relatório do Laboratório. É a MESMA medição
// walk-forward que o laboratório publicou — diferente dos motores
// clássicos, que usam rodarBacktestComCache.
// ---------------------------------------------------------------------
function seloDaLinha(rep, idLinha) {
  const linha = (rep.modelos || []).find(x => x.id === idLinha);
  const ale = (rep.modelos || []).find(x => x.id === 'aleatorio');
  if (!linha || !linha.n) return null;
  return {
    n: linha.n, taxa1o: linha.taxa1o, ic1o: linha.ic1o,
    taxaAlgum: linha.taxaAlgum, icAlgum: linha.icAlgum,
    taxaAleatorio: ale ? ale.taxaAlgum : null,
    taxa1oAleatorio: ale ? ale.taxa1o : null,
    ic1oAleatorio: ale ? ale.ic1o : null,
    lift: linha.comparacaoAoAleatorio.lift,
    pValor: linha.comparacaoAoAleatorio.pValor,
    veredito: linha.comparacaoAoAleatorio.veredito,
    laboratorio: rep.periodo || null
  };
}

async function carregarBadgesIA(pool) {
  const vazio = { ia: null, tendencia: null };
  try {
    const { rows } = await pool.query(
      `SELECT br.results_json FROM backtest_runs br
       JOIN models m ON m.id = br.model_id
       WHERE m.name = 'ia_lab' ORDER BY br.id DESC LIMIT 1`
    );
    if (!rows.length) return vazio;
    const rep = typeof rows[0].results_json === 'string'
      ? JSON.parse(rows[0].results_json) : rows[0].results_json;
    return {
      ia: seloDaLinha(rep, 'ia_ensemble'),
      tendencia: seloDaLinha(rep, 'ia_tendencia')
    };
  } catch (e) { return vazio; }
}

// ---------------------------------------------------------------------
// Forma ÚNICA do "backtest" que a UI consume. Existem duas origens:
//  · motores clássicos → rodarBacktestComCache (métricas dentro de
//    `comparacaoAoAleatorio`);
//  · selo da IA → linha do ensaio no relatório do Laboratório (campos
//    planos: lift, pValor, veredito direto no objeto).
// Sem esta ponte, o selo da IA derrubava /api/predictions com
// "Cannot read properties of undefined (reading 'lift')".
// ---------------------------------------------------------------------
function normalizarBacktest(bt, taxaAleatorio = null, taxa1oAleatorio = null) {
  if (!bt) return null;
  const c = bt.comparacaoAoAleatorio || bt; // IA: campos planos
  return {
    n: bt.n ?? null,
    taxa1o: bt.taxa1o ?? null,
    ic1o: bt.ic1o ?? null,
    taxaAlgum: bt.taxaAlgum ?? null,
    icAlgum: bt.icAlgum ?? null,
    taxaAleatorio: c.taxaAleatorio ?? taxaAleatorio,
    taxa1oAleatorio: bt.taxa1oAleatorio ?? taxa1oAleatorio,
    ic1oAleatorio: bt.ic1oAleatorio ?? null,
    laboratorio: bt.laboratorio ?? null,
    lift: c.lift ?? null,
    pValor: c.pValor ?? null,
    veredito: c.veredito ?? null
  };
}

// ---------------------------------------------------------------------
// Gera (ou recupera) a previsão congelada para o PRÓXIMO sorteio.
// Idempotente: se já existem runs para o alvo, devolve-os.
// ---------------------------------------------------------------------
async function gerarPrevisoes(pool, { topK = 10, janela = 500, serie: serieEntrada = null } = {}) {
  const agora = new Date();
  const alvo = proximoSorteio(agora);
  if (!alvo) throw new Error('Não foi possível calcular o próximo sorteio oficial.');

  const existentes = await pool.query(
    `SELECT * FROM prediction_runs WHERE target_event_datetime = $1 ORDER BY id`,
    [alvo.dt]
  );

  // quem já tem a série em mãos pode passá-la: cada leitura inteira custa
  // ~2,7 s no Neon e montarResposta + /api/premio1 precisam da mesma.
  const serie = serieEntrada || await carregarSerie(pool);
  if (!serie.length) {
    return { alvo, runs: [], criado: 0, reatualizados: 0, serie,
             erro: 'Nenhum sorteio gravado ainda.' };
  }

  const estado = novoEstado({ janela });
  for (const d of serie) estado.adicionar(d);

  const ultima = serie[serie.length - 1];
  const datasetHash = md5(`serie:${serie.length}:${ultima.id}:${ultima.dt}`);
  const paramsComuns = {
    topK, janela, sessaoAlvo: alvo.sessao, dataAlvo: alvo.dataISO,
    motor: null, geradoEm: agora.toISOString()
  };

  let criado = 0;
  let reatualizados = 0;
  const runs = [];
  const hashDoMotor = (motor) =>
    md5(`${motor.id}:v1:${topK}:${janela}:${motor.versao || ''}`);

  const gravarItens = async (runId, itens) => pool.query(
    `INSERT INTO frozen_prediction_items (prediction_run_id, number, score, rank)
     SELECT $1, u.numero, u.score, u.rank
     FROM unnest($2::text[], $3::numeric[], $4::int[]) AS u(numero, score, rank)`,
    [runId,
     itens.map(i => i.numero),
     itens.map(i => i.score),
     itens.map((_, i) => i + 1)]
  );

  const garantirRun = async (motor) => {
    const modelId = await obterModelId(pool, motor);
    const modelHash = hashDoMotor(motor);
    let run = existentes.rows.find(r => r.model_id === modelId) || null;

    // O modelo mudou desde o congelamento (o caso real é o retreino da
    // IA) e o sorteio-alvo ainda não tem resultado → re-congela com o
    // modelo vigente, para que o número exibido seja sempre reproduzível
    // a partir dos pesos atuais: é o que o model_hash promete. Depois do
    // sorteio isso nunca acontece — a avaliação já gravou o resultado e o
    // run é intocável.
    if (run && run.model_hash !== modelHash) {
      const { rows: aval } = await pool.query(
        'SELECT 1 FROM prediction_results WHERE prediction_run_id = $1 LIMIT 1',
        [run.id]);
      if (aval.length) { runs.push({ motor, run }); return; } // já avaliado
      const itens = motor.prever(estado, { topK, semente: 20261120 });
      if (!itens.length) { runs.push({ motor, run }); return; } // sem número
      await pool.query(
        'DELETE FROM frozen_prediction_items WHERE prediction_run_id = $1', [run.id]);
      await pool.query(
        `UPDATE prediction_runs
            SET model_hash = $2, cutoff_datetime = $3, last_data_datetime = $4,
                dataset_hash = $5, parameters_json = $6
          WHERE id = $1`,
        [run.id, modelHash, agora, ultima.dt, datasetHash,
         JSON.stringify({ ...paramsComuns, motor: motor.id })]);
      await gravarItens(run.id, itens);
      run = { ...run, model_hash: modelHash, cutoff_datetime: agora,
              last_data_datetime: ultima.dt, dataset_hash: datasetHash,
              parameters_json: { ...paramsComuns, motor: motor.id } };
      reatualizados++;
      runs.push({ motor, run });
      return;
    }

    if (!run) {
      const itens = motor.prever(estado, { topK, semente: 20261120 });
      // um motor que não devolve número algum não congela previsão nenhuma:
      // um run sem itens viraria cartão vazio na UI (previsão "fantasma").
      if (!itens.length) return;
      const { rows } = await pool.query(
        `INSERT INTO prediction_runs
           (model_id, target_event_datetime, cutoff_datetime, last_data_datetime,
            dataset_hash, model_hash, parameters_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [modelId, alvo.dt, agora, ultima.dt, datasetHash, modelHash,
         JSON.stringify({ ...paramsComuns, motor: motor.id })]
      );
      const runId = rows[0].id;
      await gravarItens(runId, itens);
      criado++;
      run = { id: runId, model_id: modelId, target_event_datetime: alvo.dt,
              cutoff_datetime: agora, last_data_datetime: ultima.dt,
              dataset_hash: datasetHash, model_hash: modelHash,
              parameters_json: { ...paramsComuns, motor: motor.id } };
    }
    runs.push({ motor, run });
  };

  for (const motor of MOTORES) await garantirRun(motor);

  // --- 6º e 7º motores: IA experimental e Tendência do 1º Prêmio (pesos
  // do Laboratório em models 'ia_final'). Sem pesos válidos → previsões
  // seguem apenas com os 5 clássicos.
  try {
    for (const motor of await carregarMotoresIA(pool, serie, alvo)) await garantirRun(motor);
  } catch (e) { /* IA indisponível não derruba as previsões clássicas */ }

  if (criado || reatualizados) {
    await pool.query(
      `INSERT INTO audit_events (event_type, payload_json) VALUES ('PREDICTION', $1)`,
      [JSON.stringify({
        acao: reatualizados && !criado ? 'REFROZEN' : 'FROZEN',
        alvo: { dt: alvo.dt.toISOString(), sessao: alvo.sessao, data: alvo.dataISO },
        topK, janela, criado, reatualizados, datasetHash, cutoff: agora.toISOString()
      })]
    );
  }

  // `serie` volta junto: montarResposta reutiliza em vez de carregar de
  // novo do banco (uma leitura da série inteira custa ~2,7 s no Neon).
  return { alvo, runs, criado, reatualizados, datasetHash, serie,
           dadosAte: serie[serie.length - 1].data };
}

// ---------------------------------------------------------------------
// Avalia previsões cujo sorteio-alvo já tem resultado oficial.
// Correspondência por (data do sorteio, sessão) — robusta a qualquer
// forma de gravar o horário (oficial ou importação manual).
// ---------------------------------------------------------------------
async function avaliarPrevisoes(pool) {
  const { rows: pendentes } = await pool.query(
    `SELECT pr.* FROM prediction_runs pr
     LEFT JOIN prediction_results res ON res.prediction_run_id = pr.id
     WHERE res.id IS NULL AND pr.target_event_datetime <= now()`
  );

  let avaliadas = 0;
  for (const run of pendentes) {
    const p = run.parameters_json || {};
    if (!p.dataAlvo || !p.sessaoAlvo) continue;

    const { rows: sorteios } = await pool.query(
      `SELECT d.id, json_agg(dr.number ORDER BY dr.position) AS nums
       FROM draws d
       JOIN draw_results dr ON dr.draw_id = d.id
       WHERE d.draw_date = $1::date
         AND d.session_id = (SELECT id FROM sessions_config WHERE code = $2)
       GROUP BY d.id`,
      [p.dataAlvo, p.sessaoAlvo]
    );
    if (!sorteios.length) continue; // resultado ainda não coletado

    const nums = sorteios[0].nums;
    const alvoSet = new Set(nums);
    const { rows: itens } = await pool.query(
      `SELECT number FROM frozen_prediction_items WHERE prediction_run_id = $1`, [run.id]
    );
    const set = new Set(itens.map(i => i.number));
    const acertos = [...set].filter(x => alvoSet.has(x));

    const metricas = {
      alvo: nums,
      previstos: set.size,
      acertos,
      hit1o: set.has(nums[0]),
      hitAlgum: acertos.length > 0
    };

    await pool.query(
      `INSERT INTO prediction_results (prediction_run_id, draw_id, metrics_json)
       VALUES ($1, $2, $3)`,
      [run.id, sorteios[0].id, JSON.stringify(metricas)]
    );
    avaliadas++;
  }

  if (avaliadas) {
    await pool.query(
      `INSERT INTO audit_events (event_type, payload_json) VALUES ('PREDICTION', $1)`,
      [JSON.stringify({ acao: 'AVALIACAO', avaliadas })]
    );
  }
  return avaliadas;
}

// ---------------------------------------------------------------------
// Resposta para a UI: previsão atual + histórico avaliado + estatísticas
// ---------------------------------------------------------------------
async function montarResposta(pool, { topK = 10, janela = 500, serie: serieEntrada = null } = {}) {
  await avaliarPrevisoes(pool);
  const gerada = await gerarPrevisoes(pool, { topK, janela, serie: serieEntrada });

  // taxa backtestada de cada motor (cacheada; parâmetros = da previsão)
  let backtest = null;
  let dadosAte = gerada.dadosAte ?? null;
  try {
    const serie = gerada.serie || [];
    if (serie.length > janela + 10) backtest = rodarBacktestComCache(serie, { topK, janela });
  } catch (e) { backtest = null; }

  const taxasPorMotor = new Map((backtest?.motores || []).map(m => [m.id, m]));
  const taxaAleatorio = taxasPorMotor.get('aleatorio')?.taxaAlgum ?? null;
  const taxa1oAleatorio = taxasPorMotor.get('aleatorio')?.taxa1o ?? null;
  const badges = await carregarBadgesIA(pool); // { ia, tendencia } — vazio em erro

  const modelos = gerada.runs.map(({ motor, run }) => {
    const bt = motor.id === 'ia' ? badges.ia
      : motor.id === 'tendencia' ? badges.tendencia
      : taxasPorMotor.get(motor.id);
    return {
      id: motor.id,
      nome: motor.nome,
      desc: motor.desc,
      runId: run.id,
      geradoEm: run.cutoff_datetime,
      itens: null, // preenchido abaixo
      backtest: normalizarBacktest(bt, taxaAleatorio, taxa1oAleatorio)
    };
  });

  // itens de cada run atual
  if (modelos.length) {
    const ids = modelos.map(m => m.runId);
    const { rows: itens } = await pool.query(
      `SELECT prediction_run_id, number, rank FROM frozen_prediction_items
       WHERE prediction_run_id = ANY($1::bigint[]) ORDER BY prediction_run_id, rank`,
      [ids]
    );
    const porRun = new Map();
    itens.forEach(i => {
      if (!porRun.has(i.prediction_run_id)) porRun.set(i.prediction_run_id, []);
      porRun.get(i.prediction_run_id).push({ numero: i.number, rank: i.rank, centena: i.number.slice(1) });
    });
    modelos.forEach(m => { m.itens = porRun.get(m.runId) || []; });
  }

  // histórico: runs já avaliados
  const { rows: historicoBruto } = await pool.query(
    `SELECT pr.id, pr.model_id, pr.target_event_datetime, pr.parameters_json,
            pr.dataset_hash, pr.model_hash,
            mo.name AS motor, res.metrics_json,
            json_agg(json_build_object('number', fpi.number, 'rank', fpi.rank) ORDER BY fpi.rank) AS itens
     FROM prediction_runs pr
     JOIN models mo ON mo.id = pr.model_id
     JOIN prediction_results res ON res.prediction_run_id = pr.id
     LEFT JOIN frozen_prediction_items fpi ON fpi.prediction_run_id = pr.id
     GROUP BY pr.id, mo.name, res.metrics_json
     ORDER BY pr.target_event_datetime DESC, mo.name
     LIMIT 210`
  );

  const historico = historicoBruto.map(h => ({
    runId: h.id,
    motor: h.motor,
    alvo: { dt: h.target_event_datetime, ...(h.parameters_json || {}) },
    datasetHash: h.dataset_hash,
    modelHash: h.model_hash,
    itens: (h.itens || []).map(i => i.number),
    metricas: h.metrics_json
  }));

  // Estatísticas em consulta própria de contagem, INDEPENDENTE do LIMIT da
  // tabela. Com 7 motores, 60 linhas valiam ~8 sorteios e a taxa exibida
  // ficaria enviesada para os mais recentes — aqui é sobre todas as
  // avaliações já gravadas em prediction_results.
  const { rows: contRows } = await pool.query(
    `SELECT COUNT(DISTINCT res.prediction_run_id)::int AS avaliadas,
            COUNT(DISTINCT res.prediction_run_id)
              FILTER (WHERE (res.metrics_json ->> 'hitAlgum')::boolean)::int AS acertos_algum,
            COUNT(DISTINCT res.prediction_run_id)
              FILTER (WHERE (res.metrics_json ->> 'hit1o')::boolean)::int AS acertos_1o
     FROM prediction_results res
     JOIN prediction_runs pr ON pr.id = res.prediction_run_id`
  );
  const cont = contRows[0] || { avaliadas: 0, acertos_algum: 0, acertos_1o: 0 };
  const avaliadas = cont.avaliadas;
  const comAcerto = cont.acertos_algum;
  const comAcerto1o = cont.acertos_1o;

  return {
    dadosAte,
    proxima: {
      alvo: gerada.alvo,
      datasetHash: gerada.datasetHash || null,
      criado: gerada.criado,
      erro: gerada.erro || null,
      modelos
    },
    historico,
    estatisticas: {
      avaliadas,
      acertosAlgum: comAcerto,
      acertos1o: comAcerto1o,
      taxaAlgum: avaliadas ? comAcerto / avaliadas : null
    },
    backtest: backtest ? {
      nAvaliacoes: backtest.nAvaliacoes,
      periodo: backtest.periodo,
      esperadoTeorico: backtest.esperadoTeorico,
      motores: backtest.motores.map(m => ({
        id: m.id, nome: m.nome, taxa1o: m.taxa1o, taxaAlgum: m.taxaAlgum,
        icAlgum: m.icAlgum, lift: m.comparacaoAoAleatorio.lift,
        veredito: m.comparacaoAoAleatorio.veredito
      }))
    } : null
  };
}

module.exports = {
  SESSOES_AGENDA, proximoSorteio, gerarPrevisoes, avaliarPrevisoes,
  montarResposta, normalizarBacktest, md5,
  carregarMotoresIA, carregarBadgesIA, carregarPesosFinais
};
