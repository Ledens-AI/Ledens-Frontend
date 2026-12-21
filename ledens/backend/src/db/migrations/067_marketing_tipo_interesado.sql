-- Tipo de interesado: particular o inmobiliaria.
-- Una inmobiliaria no «compra» con hipoteca ni ahorros: en vez de la precualificación económica
-- declara su nombre comercial y, opcionalmente, lo que quiere contarnos. Pide cita igual que
-- cualquier interesado (misma reserva de Cal.com), para que esa conversación quede agendada.
-- Vive en la precualificación (una fila por envío, vale la última), como el resto de lo declarado.
-- Las filas anteriores son todas de particulares (DEFAULT) y siguen cumpliendo las reglas.
ALTER TABLE marketing.buyer_qualifications
  ADD COLUMN buyer_type     text NOT NULL DEFAULT 'particular' CHECK (buyer_type IN ('particular', 'inmobiliaria')),
  ADD COLUMN agency_name    text CHECK (agency_name IS NULL OR length(btrim(agency_name)) BETWEEN 2 AND 120),
  ADD COLUMN agency_message text CHECK (agency_message IS NULL OR length(agency_message) <= 1000);

ALTER TABLE marketing.buyer_qualifications
  ALTER COLUMN purchase_mode DROP NOT NULL,
  ALTER COLUMN purchase_timeframe DROP NOT NULL;

-- Un particular responde la precualificación entera; una inmobiliaria, solo lo suyo (nunca datos económicos).
ALTER TABLE marketing.buyer_qualifications
  ADD CONSTRAINT buyer_qualifications_type_ck CHECK (
    (buyer_type = 'particular'
       AND purchase_mode IS NOT NULL AND purchase_timeframe IS NOT NULL
       AND agency_name IS NULL AND agency_message IS NULL)
    OR
    (buyer_type = 'inmobiliaria'
       AND agency_name IS NOT NULL
       AND purchase_mode IS NULL AND savings_range IS NULL AND mortgage_status IS NULL AND purchase_timeframe IS NULL));
