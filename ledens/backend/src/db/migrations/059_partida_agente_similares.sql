-- «Crear con el agente»: antes de investigar, el agente comprueba si la base de partidas ya
-- tiene una igual o parecida (src/presupuestos/partidaAgente.js). Si la hay, el borrador espera
-- la decisión del administrador —usar una de ellas o crear una nueva igualmente— sin gastar la
-- investigación (búsqueda web incluida) hasta que decida.
--   similares     las partidas parecidas que encontró: [{ code, name, parecido, motivo, … }]
--   existing_code la que el administrador eligió usar (estado `existente`: no se crea nada)
ALTER TABLE partida_agente_borradores
  ADD COLUMN similares     jsonb CHECK (similares IS NULL OR jsonb_typeof(similares) = 'array'),
  ADD COLUMN existing_code text  CHECK (length(existing_code) <= 40);
ALTER TABLE partida_agente_borradores DROP CONSTRAINT IF EXISTS partida_agente_borradores_status_check;
ALTER TABLE partida_agente_borradores
  ADD CONSTRAINT partida_agente_borradores_status_check
  CHECK (status IN ('trabajando', 'similares', 'lista', 'error', 'creada', 'existente'));
