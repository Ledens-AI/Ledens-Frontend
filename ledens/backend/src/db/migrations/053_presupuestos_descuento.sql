-- Descuento sobre el total de un presupuesto (una versión, como el tipo de
-- IVA): un porcentaje de la base o un importe fijo sin IVA. The lines keep
-- their prices; the discount is taken from the sum of the lines that count
-- (confirmadas, condicionadas and the options the client chose) and VAT is
-- charged on what is left. An obra adds up the discounted base of its
-- presupuesto and of each approved ampliación (PresupuestosService.totals /
-- obraFigures). A fixed amount larger than the base leaves it at zero.
ALTER TABLE presupuesto_versiones
  ADD COLUMN discount_type    text CHECK (discount_type IN ('porcentaje', 'importe')),
  ADD COLUMN discount_value   numeric(14,2),
  ADD COLUMN discount_concept text CHECK (discount_concept IS NULL OR length(discount_concept) <= 200),
  ADD CONSTRAINT presupuesto_versiones_descuento CHECK (
    (discount_type IS NULL AND discount_value IS NULL AND discount_concept IS NULL)
    OR (discount_type = 'porcentaje' AND discount_value > 0 AND discount_value < 100)
    OR (discount_type = 'importe' AND discount_value > 0)
  );
