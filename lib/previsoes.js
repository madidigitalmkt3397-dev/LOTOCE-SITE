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
// Gera (ou recupera) a previsão congelada para o PRÓXIMO sorteio.
// Idempotente: se já existem runs para o alvo, devolve-os.
// ---------------------------------------------------------------------
async function gerarPrevisoes(pool, { topK = 10, janela = 500 } = {}) {
  const agora = new Date();
  const alvo = proximoSorteio(agora);
  if (!alvo) throw new Error('Não foi possível calcular o próximo sorteio oficial.');

  const existentes = await pool.query(
    `SELECT * FROM prediction_runs WHERE target_event_datetime = $1 ORDER BY id`,
    [alvo.dt]
  );

  const serie = await carregarSerie(pool);
  if (!serie.length) return { alvo, runs: [], criado: 0, erro: 'Nenhum sorteio gravado ainda.' };

  const estado = novoEstado({ janela });
  for (const d of serie) estado.adicionar(d);

  const ultima = serie[serie.length - 1];
  const datasetHash = md5(`serie:${serie.length}:${ultima.id}:${ultima.dt}`);
  const paramsComuns = {
    topK, janela, sessaoAlvo: alvo.sessao, dataAlvo: alvo.dataISO,
    motor: null, geradoEm: agora.toISOString()
  };

  let criado = 0;
  const runs = [];
  for (const motor of MOTORES) {
    const modelId = await obterModelId(pool, motor);
    let run = existentes.rows.find(r => r.model_id === modelId) || null;

    if (!run) {
      const itens = motor.prever(estado, { topK, semente: 20261120 });
      const modelHash = md5(`${motor.id}:v1:${topK}:${janela}`);
      const { rows } = await pool.query(
        `INSERT INTO prediction_runs
           (model_id, target_event_datetime, cutoff_datetime, last_data_datetime,
            dataset_hash, model_hash, parameters_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [modelId, alvo.dt, agora, ultima.dt, datasetHash, modelHash,
         JSON.stringify({ ...paramsComuns, motor: motor.id })]
      );
      const runId = rows[0].id;
      if (itens.length) {
        await pool.query(
          `INSERT INTO frozen_prediction_items (prediction_run_id, number, score, rank)
           SELECT $1, u.numero, u.score, u.rank
           FROM unnest($2::text[], $3::numeric[], $4::int[]) AS u(numero, score, rank)`,
          [runId,
           itens.map(i => i.numero),
           itens.map(i => i.score),
           itens.map((_, i) => i + 1)]
        );
      }
      criado++;
      run = { id: runId, model_id: modelId, target_event_datetime: alvo.dt,
              cutoff_datetime: agora, last_data_datetime: ultima.dt,
              dataset_hash: datasetHash, model_hash: modelHash,
              parameters_json: { ...paramsComuns, motor: motor.id } };
    }
    runs.push({ motor, run });
  }

  if (criado) {
    await pool.query(
      `INSERT INTO audit_events (event_type, payload_json) VALUES ('PREDICTION', $1)`,
      [JSON.stringify({
        acao: 'FROZEN', alvo: { dt: alvo.dt.toISOString(), sessao: alvo.sessao, data: alvo.dataISO },
        topK, janela, criado, datasetHash, cutoff: agora.toISOString()
      })]
    );
  }

  return { alvo, runs, criado, datasetHash };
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
async function montarResposta(pool, { topK = 10, janela = 500 } = {}) {
  await avaliarPrevisoes(pool);
  const gerada = await gerarPrevisoes(pool, { topK, janela });

  // taxa backtestada de cada motor (cacheada; parâmetros = da previsão)
  let backtest = null;
  let dadosAte = null;
  try {
    const serie = await carregarSerie(pool);
    if (serie.length) dadosAte = serie[serie.length - 1].data;
    if (serie.length > janela + 10) backtest = rodarBacktestComCache(serie, { topK, janela });
  } catch (e) { backtest = null; }

  const taxasPorMotor = new Map((backtest?.motores || []).map(m => [m.id, m]));
  const taxaAleatorio = taxasPorMotor.get('aleatorio')?.taxaAlgum ?? null;

  const modelos = gerada.runs.map(({ motor, run }) => {
    const bt = taxasPorMotor.get(motor.id);
    return {
      id: motor.id,
      nome: motor.nome,
      desc: motor.desc,
      runId: run.id,
      geradoEm: run.cutoff_datetime,
      itens: null, // preenchido abaixo
      backtest: bt ? {
        n: bt.n, taxa1o: bt.taxa1o, taxaAlgum: bt.taxaAlgum,
        icAlgum: bt.icAlgum, taxaAleatorio,
        lift: bt.comparacaoAoAleatorio.lift,
        pValor: bt.comparacaoAoAleatorio.pValor,
        veredito: bt.comparacaoAoAleatorio.veredito
      } : null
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
     LIMIT 60`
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

  const avaliadas = historico.length;
  const comAcerto = historico.filter(h => h.metricas && h.metricas.hitAlgum).length;
  const comAcerto1o = historico.filter(h => h.metricas && h.metricas.hit1o).length;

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
  SESSOES_AGENDA, proximoSorteio, gerarPrevisoes, avaliarPrevisoes, montarResposta, md5
};
