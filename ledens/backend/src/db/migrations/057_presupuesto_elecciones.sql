-- Elección del material genérico en una línea de presupuesto (src/presupuestos/recetas.js,
-- elegirMaterial; ver 058_material_generico.sql). Lo que el equipo ha elegido para una línea:
-- { <partida_materiales.id>: <materiales.id> }. No cambia el precio de la línea ni lo que ve
-- el cliente; solo qué material se compra (necesidades, coste real). Se copia a la versión
-- siguiente con la línea. Sin claves foráneas (los ids se validan al usarlos).
ALTER TABLE presupuesto_partidas ADD COLUMN material_choices jsonb NOT NULL DEFAULT '{}'::jsonb;
