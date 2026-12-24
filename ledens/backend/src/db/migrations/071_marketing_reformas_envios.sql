-- Idempotencia de POST /api/contact por identificador de envío (ledens/backend/REFORMAS.md). Un mismo
-- submission_id nunca crea dos solicitudes, aunque cambie el contenido. Va en tabla aparte, y no como índice
-- único sobre reform_leads, porque: también recuerda el envío que se descartó por repetir contenido;
-- sobrevive al borrado del lead (derecho de supresión: no se vuelve a crear); y no obliga a tocar filas que
-- ya compartan identificador.
CREATE TABLE marketing.reform_lead_submissions (
  submission_id  uuid PRIMARY KEY,
  lead_id        uuid REFERENCES marketing.reform_leads (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

INSERT INTO marketing.reform_lead_submissions (submission_id, lead_id, created_at)
SELECT DISTINCT ON (submission_id) submission_id, id, created_at
  FROM marketing.reform_leads
 WHERE submission_id IS NOT NULL
 ORDER BY submission_id, created_at, id;

CREATE INDEX reform_leads_submission_idx ON marketing.reform_leads (submission_id) WHERE submission_id IS NOT NULL;
