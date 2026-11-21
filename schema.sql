-- =====================================================================
-- LOTOCE QUANT INTELLIGENCE PLATFORM — SCHEMA (FASE 0/1)
-- =====================================================================
-- Banco único. As sessões são uma dimensão do sorteio, não tabelas
-- separadas. A fonte oficial (https://lotece.com.br/resultados) muda de
-- formato ao longo do histórico, então existem TRÊS eras de rótulo:
--
--   ERA MODERNA  15/07/2021 -> hoje   3-4 sorteios/dia
--     'Extração Manhã/Tarde/Tarde II/Noite'  -> MANHA, TARDE, TARDE_II, NOITE
--
--   ERA ORDINAL  06/02/2019 -> 14/07/2021   2 sorteios/dia
--     'Primeira Extração' / 'Segunda Extração' -> EXTRACAO_1, EXTRACAO_2
--
--   ERA HORÁRIA  05/01/2018 -> 05/02/2019   2 sorteios/dia
--     '4:00' / '9:00'                        -> HORA_0400, HORA_0900
--
-- As duas eras antigas são sessões PRÓPRIAS, nunca fundidas com as
-- modernas: não existe evidência de que "Primeira Extração" = Manhã (as
-- transições são limpas e o único dia misto tem números distintos).
-- Fundir contaminaria a série temporal das sessões modernas.
-- =====================================================================

CREATE TABLE IF NOT EXISTS sessions_config (
  id              SERIAL PRIMARY KEY,
  code            TEXT UNIQUE NOT NULL,        -- ver cabeçalho: 8 códigos possíveis
  label           TEXT NOT NULL,               -- rótulo exibido (o da fonte, nas eras antigas)
  sort_order      SMALLINT NOT NULL,           -- ordem lógica das extrações no dia
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Aliases para variações encontradas nos arquivos (ex: "Tarde II" -> mapeado
-- manualmente pelo usuário para uma sessão oficial, ou registrado como nova).
-- Nenhum valor não mapeado é convertido silenciosamente.
CREATE TABLE IF NOT EXISTS session_aliases (
  id              SERIAL PRIMARY KEY,
  raw_value       TEXT NOT NULL,                -- valor exato encontrado no arquivo
  session_id      INTEGER REFERENCES sessions_config(id),
  decision        TEXT NOT NULL,                -- 'MAPPED' | 'NEW_SESSION' | 'IGNORED'
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(raw_value)
);

CREATE TABLE IF NOT EXISTS draws (
  id                  BIGSERIAL PRIMARY KEY,
  draw_date           DATE NOT NULL,
  session_id          INTEGER NOT NULL REFERENCES sessions_config(id),
  contest_number      TEXT,
  draw_time           TIME,                      -- horário oficial da extração, se conhecido
  is_time_official    BOOLEAN NOT NULL DEFAULT false,
  event_datetime      TIMESTAMPTZ NOT NULL,      -- usado para ordenação/cutoff
  temporal_source     TEXT NOT NULL,             -- 'OFFICIAL_SCHEDULE' | 'LOGICAL_SESSION_ORDER'
  source              TEXT NOT NULL,             -- 'FONTE_OFICIAL' | 'EXCEL_IMPORT' | 'MANUAL_PASTE'
  import_job_id       BIGINT,
  imported_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(draw_date, session_id, contest_number)
);

CREATE TABLE IF NOT EXISTS draw_results (
  id          BIGSERIAL PRIMARY KEY,
  draw_id     BIGINT NOT NULL REFERENCES draws(id) ON DELETE CASCADE,
  position    SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 10),
  number      CHAR(4) NOT NULL CHECK (number ~ '^[0-9]{4}$'),  -- sempre com zero à esquerda
  UNIQUE(draw_id, position)
);

CREATE TABLE IF NOT EXISTS import_jobs (
  id                BIGSERIAL PRIMARY KEY,
  kind              TEXT NOT NULL,                -- 'EXCEL' | 'MANUAL_PASTE' | 'FONTE_OFICIAL'
  original_filename TEXT,
  status            TEXT NOT NULL DEFAULT 'PENDING_CONFIRMATION',
  raw_payload       TEXT,
  records_found     INTEGER DEFAULT 0,
  records_valid     INTEGER DEFAULT 0,
  records_invalid   INTEGER DEFAULT 0,
  duplicates_found  INTEGER DEFAULT 0,
  errors_json       JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at      TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS audit_events (
  id            BIGSERIAL PRIMARY KEY,
  event_type    TEXT NOT NULL,     -- IMPORT | CORRECTION | SYNC | SESSION_ALIAS_DECISION | ...
  payload_json  JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cada execução de coleta da fonte oficial fica registrada (auditoria/versionamento)
CREATE TABLE IF NOT EXISTS sync_runs (
  id                    BIGSERIAL PRIMARY KEY,
  pagina_inicio         INTEGER NOT NULL,
  pagina_fim            INTEGER NOT NULL,
  pages_fetched         INTEGER NOT NULL DEFAULT 0,
  draws_inseridos       INTEGER NOT NULL DEFAULT 0,
  draws_atualizados     INTEGER NOT NULL DEFAULT 0,
  resultados_inseridos  INTEGER NOT NULL DEFAULT 0,
  resultados_corrigidos INTEGER NOT NULL DEFAULT 0,
  erros_json            JSONB,
  status                TEXT NOT NULL DEFAULT 'RUNNING',  -- RUNNING | DONE | FAILED
  started_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at           TIMESTAMPTZ
);

-- Tabelas das fases futuras (schema reservado)
CREATE TABLE IF NOT EXISTS models (
  id SERIAL PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL,
  parameters_json JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(name, version)
);
CREATE TABLE IF NOT EXISTS backtest_runs (
  id BIGSERIAL PRIMARY KEY, model_id INTEGER REFERENCES models(id),
  started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, params_json JSONB, results_json JSONB
);
CREATE TABLE IF NOT EXISTS prediction_runs (
  id BIGSERIAL PRIMARY KEY, model_id INTEGER REFERENCES models(id),
  target_event_datetime TIMESTAMPTZ NOT NULL, cutoff_datetime TIMESTAMPTZ NOT NULL,
  last_data_datetime TIMESTAMPTZ, dataset_hash TEXT, model_hash TEXT,
  parameters_json JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (cutoff_datetime < target_event_datetime)
);
CREATE TABLE IF NOT EXISTS frozen_prediction_items (
  id BIGSERIAL PRIMARY KEY, prediction_run_id BIGINT REFERENCES prediction_runs(id),
  number CHAR(4) NOT NULL, score NUMERIC, rank INTEGER
);
CREATE TABLE IF NOT EXISTS prediction_results (
  id BIGSERIAL PRIMARY KEY, prediction_run_id BIGINT REFERENCES prediction_runs(id),
  draw_id BIGINT REFERENCES draws(id), evaluated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metrics_json JSONB
);

-- Índices para as consultas de frequência/sequência que virão nas próximas fases
CREATE INDEX IF NOT EXISTS idx_draws_date       ON draws(draw_date);
CREATE INDEX IF NOT EXISTS idx_draws_event_dt   ON draws(event_datetime);
CREATE INDEX IF NOT EXISTS idx_results_number   ON draw_results(number);
CREATE INDEX IF NOT EXISTS idx_results_draw     ON draw_results(draw_id);

-- Sessões oficiais (4 extrações). Idempotente: não mexe em código já existente
-- e corrige apenas a ordem lógica conhecida.
INSERT INTO sessions_config (code, label, sort_order) VALUES
  ('MANHA', 'Manhã', 1), ('TARDE', 'Tarde', 2),
  ('TARDE_II', 'Tarde II', 3), ('NOITE', 'Noite', 4)
ON CONFLICT (code) DO NOTHING;

UPDATE sessions_config SET sort_order = CASE code
  WHEN 'MANHA' THEN 1 WHEN 'TARDE' THEN 2
  WHEN 'TARDE_II' THEN 3 WHEN 'NOITE' THEN 4
  ELSE sort_order END
WHERE code IN ('MANHA','TARDE','TARDE_II','NOITE');
