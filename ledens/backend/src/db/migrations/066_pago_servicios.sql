-- Pago de servicios («Concepto de movimientos» → clase «Servicios»).
-- A movement classified as Pago de servicios is a cost whose records carry the
-- canonical category 'subcontract' (006 already allows it; nothing in the ledger
-- changes). A payment with nothing registered yet enters like a Pago de
-- materiales provisional (026): a ledens.material_expenses row tied to the
-- movement, registered by 006's trigger, that only stands in for the invoice.
-- When the Bridge reconciles that invoice and it has its records, 026/029 exclude
-- the provisional record and the invoice's records take its place — so the cost
-- is never counted twice. What changes here is only the class they inherit:
-- before, always 'materials'; now the class the provisional payment was given.
--   * provisional_material_payments.category: 'materials' (default, everything
--     026/029 registered so far) or 'subcontract' (a Pago de servicios).
--   * replace_provisional_materials(): same function as 029, except that the
--     unclassified records of the invoice become the provisional's category.
-- 029 itself is never edited.
ALTER TABLE ledens.provisional_material_payments
  ADD COLUMN category text NOT NULL DEFAULT 'materials' CHECK (category IN ('materials','subcontract'));

CREATE OR REPLACE FUNCTION ledens.replace_provisional_materials(movement uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE p record; r ledens.financial_records; d ledens.financial_records; doc uuid; proj uuid; proj_name text; label text;
BEGIN
 FOR p IN SELECT * FROM ledens.provisional_material_payments WHERE bank_movement_id=movement FOR UPDATE LOOP
  label:=CASE p.category WHEN 'subcontract' THEN 'pago de servicios provisional' ELSE 'pago de materiales provisional' END;
  IF p.replaced_at IS NULL THEN
   -- Only a reconciled document that already has its records replaces it.
   SELECT a.document_id INTO doc FROM ledens.bank_document_allocations a
    WHERE a.bank_movement_id=movement AND a.state='Confirmado'
      AND EXISTS(SELECT 1 FROM ledens.financial_records f WHERE f.document_id=a.document_id AND f.source_valid AND f.status<>'excluded')
    ORDER BY a.reconciled_on NULLS LAST,a.id LIMIT 1;
   -- 029: only once every reconciled document of the movement has its records,
   -- so a payment covering several invoices is never replaced by the first one.
   IF doc IS NOT NULL AND EXISTS(SELECT 1 FROM ledens.bank_document_allocations a2
     WHERE a2.bank_movement_id=movement AND a2.state='Confirmado'
       AND NOT EXISTS(SELECT 1 FROM ledens.financial_records f2 WHERE f2.document_id=a2.document_id AND f2.source_valid AND f2.status<>'excluded')) THEN
    doc:=NULL;
   END IF;
   IF doc IS NULL THEN CONTINUE; END IF;
   proj:=NULL;
   SELECT * INTO r FROM ledens.financial_records WHERE material_id=p.material_id FOR UPDATE;
   IF r.id IS NOT NULL AND r.status<>'excluded' THEN
    SELECT a.project_id INTO proj FROM ledens.project_financial_allocations a WHERE a.record_id=r.id AND a.allocated_amount=r.gross_amount;
    DELETE FROM ledens.project_financial_allocations WHERE record_id=r.id;
    UPDATE ledens.financial_records SET status='excluded',source_valid=false,version=version+1,updated_at=now() WHERE id=r.id;
    INSERT INTO ledens.finance_events(record_id,action,reason,before_value,after_value)
     VALUES(r.id,'provisional_replaced',initcap(label)||' sustituido por la factura conciliada en el Bridge',
      to_jsonb(r),jsonb_build_object('document_id',doc,'project_id',proj));
   END IF;
   UPDATE ledens.provisional_material_payments SET replaced_at=now(),replaced_by_document_id=doc,carried_project_id=proj WHERE material_id=p.material_id;
  ELSE
   proj:=p.carried_project_id;
  END IF;
  SELECT name INTO proj_name FROM ledens.projects WHERE id=proj;
  -- The invoice's records (also lines registered later) inherit the class and the obra.
  FOR d IN SELECT f.* FROM ledens.financial_records f JOIN ledens.bank_document_allocations a
    ON a.document_id=f.document_id AND a.bank_movement_id=movement AND a.state='Confirmado'
    WHERE f.source_valid AND f.status<>'excluded' ORDER BY f.id FOR UPDATE OF f LOOP
   IF d.category='unclassified' THEN
    UPDATE ledens.financial_records SET category=p.category,version=version+1,updated_at=now() WHERE id=d.id;
    INSERT INTO ledens.finance_events(record_id,action,reason,before_value,after_value)
     SELECT d.id,'reclassified','Clasificación heredada del '||label,to_jsonb(d),to_jsonb(x) FROM ledens.financial_records x WHERE x.id=d.id;
   END IF;
   IF proj IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ledens.project_financial_allocations x WHERE x.record_id=d.id) THEN
    INSERT INTO ledens.project_financial_allocations(record_id,project_id,allocated_amount) VALUES(d.id,proj,d.gross_amount);
    UPDATE ledens.financial_records SET version=version+1,updated_at=now() WHERE id=d.id;
    INSERT INTO ledens.finance_events(record_id,action,reason,before_value,after_value)
     VALUES(d.id,'replace_allocations','Obra heredada del '||label,jsonb_build_object('allocations','[]'::jsonb),
      jsonb_build_object('allocations',jsonb_build_array(jsonb_build_object('project_id',proj,'project_name',proj_name,'allocated_amount',d.gross_amount))));
   END IF;
  END LOOP;
 END LOOP;
END $$;
