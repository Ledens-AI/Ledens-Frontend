import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {FinanzasService} from '../src/finanzas/service.js';
// «Pago de servicios» in Concepto de movimientos (migration 066): a payment classified
// as services is a cost whose records carry the category 'subcontract'. It has its own
// tab (Servicios), leaves Materiales, is assignable to an obra at once (a service has no
// products to segregate) and, like a provisional Pago de materiales, never counts twice
// once its invoice is reconciled. Synthetic rows only.
let db,pool,admin,jefe,obra;
const asAdmin=()=>new FinanzasService(pool,admin);
before(async()=>{
 const {PGlite}=await import('@electric-sql/pglite');db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),release(){}})};
 await db.exec(await fs.readFile(new URL('./finance-fixture.sql',import.meta.url),'utf8'));
 await db.exec('ALTER TABLE users ADD COLUMN name text');
 for(const name of ['004_invoice_ingestion.sql','005_bank_bridge.sql','006_project_finance.sql','010_finanzas_imputacion.sql','013_pago_trabajadores.sql','016_cash_movements.sql','026_materiales_provisionales.sql','029_provisional_todas_las_facturas.sql','066_pago_servicios.sql','027_transferencias_internas.sql','028_treasury_movements.sql','030_efectivo_importado.sql'])
  await db.exec(await fs.readFile(new URL('../src/db/migrations/'+name,import.meta.url),'utf8'));
 [admin,jefe]=(await db.query("INSERT INTO users(email,role,name) VALUES('admin@ps.test','admin','Admin'),('jefe@ps.test','jefe','Jefe') RETURNING id,role")).rows;
 obra=(await db.query("INSERT INTO ledens.projects(name,project_id) VALUES('Obra Servicios','P-SRV') RETURNING id")).rows[0].id;
});
after(()=>db?.close());
const q=(sql,p)=>db.query(sql,p);
const bankRow=async(amount,description)=>(await q(`INSERT INTO ledens.bank_movements(source_id,amount,total_amount,completed_on,description,currency,state)
 VALUES($1,$2,$2,'2026-12-10',$3,'EUR','COMPLETED') RETURNING id`,['MOV-'+description,amount,description])).rows[0].id;
const mov=async(id)=>(await asAdmin().movements({pageSize:100})).rows.find(x=>x.id===id);
const classify=async(id,clase,reason)=>asAdmin().classifyMovement({id,clase,version:(await mov(id)).version,reason});
const tab=async(type,extra={})=>(await asAdmin().listRecords({type,pageSize:100,...extra})).rows;
const invoice=async(numero,lines,tercero='Grúas Málaga')=>{
 const d=(await q("INSERT INTO ledens.documents(total,tipo,document_on,numerodocumento,tercero) VALUES($1,'Pagar','2026-12-09',$2,$3) RETURNING id",[-lines.reduce((a,b)=>a+b,0),numero,tercero])).rows[0].id;
 for(const [i,g] of lines.entries()){const l=(await q('INSERT INTO ledens.invoice_lines(document_id,line_number,description) VALUES($1,$2,$3) RETURNING id',[d,i+1,numero+' línea '+(i+1)])).rows[0].id;
  await q("INSERT INTO ledens.financial_records(invoice_line_id,document_id,occurred_on,description,gross_amount,currency) VALUES($1,$2,'2026-12-09',$3,$4,'EUR')",[l,d,numero+' línea '+(i+1),g]);}
 return d;
};
const reconcile=(b,d,amount)=>q("INSERT INTO ledens.bank_document_allocations(bank_movement_id,document_id,allocated_amount,state,reconciled_on) VALUES($1,$2,$3,'Confirmado','2026-12-10')",[b,d,amount]);
// A cost record carries a positive gross amount (006: materials and invoice lines of a Pagar document).
const active=(where,p=[])=>q(`SELECT category,gross_amount::float8 gross,status FROM ledens.financial_records WHERE source_valid AND status<>'excluded' AND ${where} ORDER BY gross_amount`,p).then(r=>r.rows);

test('a payment with nothing registered becomes a provisional Pago de servicios: its own tab, not Materiales, assignable at once',async()=>{
 const b=await bankRow(-250,'Alquiler de contenedor');
 const res=await classify(b,'servicios');
 assert.deepEqual([res.via,res.provisional],['material',true]);
 const row=await mov(b);
 assert.deepEqual([row.clase,row.origen,row.registros],['servicios','provisional',1]);
 // The record is a cost of category 'subcontract' and its provisional hands that class on.
 assert.deepEqual(await active('bank_movement_id=$1',[b]),[{category:'subcontract',gross:250,status:'pending'}]);
 assert.equal((await q('SELECT category FROM ledens.provisional_material_payments WHERE material_id=$1',[res.materialId])).rows[0].category,'subcontract');
 // Servicios lists it; Materiales and the materials inbox do not; it never waits to be segregated.
 const s=await tab('servicio');
 assert.deepEqual(s.map(r=>r.id),[res.materialId]);
 assert.equal(s[0].pendiente_segregar,false);
 assert.ok(!s[0].segregable&&!s[0].provisional,'a service has nothing to segregate');
 assert.equal(s[0].devolver_movimiento,b,'it can go back to Concepto de movimientos from its tab');
 assert.ok(!(await tab('material')).some(r=>r.id===res.materialId));
 assert.ok(!(await tab('material',{pending:true})).some(r=>r.id===res.materialId));
 assert.ok(!(await tab('trabajador')).some(r=>r.id===res.materialId));
 assert.equal((await asAdmin().pendingSummary()).servicios.pendientes,1);
 // Assignable to an obra right away (a provisional Pago de materiales is not).
 await asAdmin().assign({type:s[0].type,id:s[0].id,projectId:obra,version:s[0].version,requestId:crypto.randomUUID()});
 assert.equal((await tab('servicio',{project:obra})).length,1);
 assert.equal((await asAdmin().pendingSummary()).servicios.pendientes,0);
 // Already classified so.
 await assert.rejects(classify(b,'servicios'),{status:409});
});

test('a provisional service goes whole to one obra, never split: the invoice that replaces it could not carry a split',async()=>{
 const b=await bankRow(-300,'Subcontrata de pintura');
 const res=await classify(b,'servicios');
 const row=(await tab('servicio')).find(r=>r.id===res.materialId);
 const otra=(await q("INSERT INTO ledens.projects(name,project_id) VALUES('Otra obra','P-SRV2') RETURNING id")).rows[0].id;
 const parts=[{projectId:obra,amount:'100'},{projectId:otra,amount:'200'}];
 await assert.rejects(asAdmin().distribute({type:row.type,id:row.id,parts,version:row.version,requestId:crypto.randomUUID()}),{status:409});
 // A single share of less than the whole payment is refused too; the whole one is accepted.
 await assert.rejects(asAdmin().distribute({type:row.type,id:row.id,parts:[{projectId:obra,amount:'100'}],version:row.version,requestId:crypto.randomUUID()}),{status:409});
 const ok=await asAdmin().distribute({type:row.type,id:row.id,parts:[{projectId:obra,amount:'300'}],version:row.version,requestId:crypto.randomUUID()});
 assert.equal(ok.changed,true);
});

test('its invoice replaces the provisional payment, inherits the class and the obra, and the cost counts once',async()=>{
 const b=await bankRow(-300,'Transporte escombros');
 const {materialId}=await classify(b,'servicios');
 const [rec]=await tab('servicio',{q:'Transporte'});
 await asAdmin().assign({type:rec.type,id:rec.id,projectId:obra,version:rec.version,requestId:crypto.randomUUID()});
 const d=await invoice('GM-2026-41',[200,100]);
 await reconcile(b,d,-300);
 await q('SELECT 1');
 const recs=await active('bank_movement_id=$1 OR document_id=$2',[b,d]);
 assert.deepEqual(recs.map(r=>[r.category,r.gross]),[['subcontract',100],['subcontract',200]],'only the invoice lines count, as services');
 assert.equal((await q('SELECT status FROM ledens.financial_records WHERE material_id=$1',[materialId])).rows[0].status,'excluded');
 const lines=await tab('servicio',{q:'GM-2026-41'});
 assert.equal(lines.length,2);
 assert.ok(lines.every(l=>l.project_id===obra),'the obra passes to the concepts');
 assert.equal((await mov(b)).clase,'servicios');
 assert.ok(!(await tab('material')).some(r=>r.numerodocumento==='GM-2026-41'));
});

test('an invoice already reconciled, with its concepts unclassified, is classified as services whole',async()=>{
 const b=await bankRow(-180,'Pago asesoría');
 const d=await invoice('AS-9',[100,80],'Asesoría Costa');
 await reconcile(b,d,-180);
 assert.equal((await mov(b)).clase,'pendiente');
 assert.equal((await classify(b,'servicios')).via,'registros');
 assert.deepEqual((await active('document_id=$1',[d])).map(r=>r.category),['subcontract','subcontract']);
 assert.equal((await tab('servicio',{q:'AS-9'})).length,2);
 assert.equal((await tab('material',{q:'AS-9'})).length,0);
 // Changing it afterwards asks for a reason, and the provisional-less invoice moves tab.
 await assert.rejects(classify(b,'materiales'),{status:400,message:/motivo/});
 await classify(b,'materiales','Eran materiales de la asesoría');
 assert.equal((await tab('material',{q:'AS-9'})).length,2);
 assert.equal((await tab('servicio',{q:'AS-9'})).length,0);
});

test('services and materials switch both ways: the provisional payment follows the class its invoice will inherit',async()=>{
 const b=await bankRow(-120,'Pago dudoso');
 const {materialId}=await classify(b,'materiales');
 assert.equal((await q('SELECT category FROM ledens.provisional_material_payments WHERE material_id=$1',[materialId])).rows[0].category,'materials');
 await assert.rejects(classify(b,'servicios'),{status:400,message:/motivo/});
 await classify(b,'servicios','Es un servicio de montaje');
 assert.equal((await q('SELECT category FROM ledens.provisional_material_payments WHERE material_id=$1',[materialId])).rows[0].category,'subcontract');
 assert.equal((await mov(b)).clase,'servicios');
 assert.ok((await tab('servicio',{q:'Pago dudoso'})).length===1&&!(await tab('material',{q:'Pago dudoso'})).length);
 // The invoice arrives: it is a service.
 const d=await invoice('MON-3',[120],'Montajes Sur');
 await reconcile(b,d,-120);
 assert.deepEqual((await active('document_id=$1',[d])).map(r=>r.category),['subcontract']);
 // Back to materials: the later lines of the invoice would be materials.
 await classify(b,'materiales','Al final eran materiales');
 assert.equal((await q('SELECT category FROM ledens.provisional_material_payments WHERE material_id=$1',[materialId])).rows[0].category,'materials');
 assert.deepEqual((await active('document_id=$1',[d])).map(r=>r.category),['materials']);
});

test('a provisional payment goes to workers by undoing it; services come back as the same provisional payment',async()=>{
 const b=await bankRow(-90,'Pago a medias');
 const {materialId}=await classify(b,'servicios');
 await assert.rejects(classify(b,'trabajadores'),{status:400,message:/motivo/});
 await classify(b,'trabajadores','Es un jornal');
 assert.equal((await mov(b)).clase,'trabajadores');
 assert.equal((await q('SELECT count(*)::int n FROM ledens.provisional_material_payments WHERE material_id=$1',[materialId])).rows[0].n,0);
 const undone=(await q("SELECT e.reason FROM ledens.finance_events e JOIN ledens.financial_records r ON r.id=e.record_id WHERE r.material_id=$1 AND e.action='provisional_undone'",[materialId])).rows;
 assert.match(undone[0].reason,/Pago de servicios provisional deshecho/);
 // And back: the same payment is restored as a service.
 await classify(b,'servicios','Era un servicio');
 const again=await q('SELECT m.id,p.category FROM ledens.material_expenses m JOIN ledens.provisional_material_payments p ON p.material_id=m.id WHERE m.bank_movement_id=$1',[b]);
 assert.deepEqual(again.rows.map(r=>[r.id,r.category]),[[materialId,'subcontract']]);
 assert.deepEqual(await active('bank_movement_id=$1',[b]),[{category:'subcontract',gross:90,status:'pending'}]);
});

test('only a payment, never Obramat, and only admins',async()=>{
 const cobro=await bankRow(400,'Transferencia cliente');
 await assert.rejects(classify(cobro,'servicios'),{status:409,message:/cobro/i});
 const ob=await bankRow(-60,'Compra Obramat Málaga');
 await assert.rejects(classify(ob,'servicios'),{status:409,message:/Obramat/});
 const p=await bankRow(-30,'Pago cualquiera');
 await assert.rejects(new FinanzasService(pool,jefe).classifyMovement({id:p,clase:'servicios',version:(await mov(p)).version}),{status:403});
 // Nothing was registered by the refused attempts.
 assert.equal((await mov(cobro)).registros+(await mov(ob)).registros+(await mov(p)).registros,0);
});

test('a service goes back to pendiente de clasificación: its provisional payment is undone and it leaves Servicios',async()=>{
 const b=await bankRow(-70,'Pago servicio dudoso');
 const {materialId}=await classify(b,'servicios');
 const plan=await asAdmin().returnToPendingPlan(b);
 assert.deepEqual([plan.posible,plan.provisional,plan.desclasificar,plan.movimiento.clase],[true,true,0,'servicios']);
 await asAdmin().classifyMovement({id:b,clase:'pendiente',version:plan.version,reason:'No sé qué es'});
 assert.deepEqual([(await mov(b)).clase,(await mov(b)).registros],['pendiente',0]);
 assert.ok(!(await tab('servicio')).some(r=>r.id===materialId));
 // A reconciled invoice's concepts go back to unclassified keeping the obra.
 const b2=await bankRow(-40,'Pago factura servicio');
 const d=await invoice('SV-1',[40],'Cerrajería');
 await reconcile(b2,d,-40);
 await classify(b2,'servicios');
 const [line]=await tab('servicio',{q:'SV-1'});
 await asAdmin().assign({type:line.type,id:line.id,projectId:obra,version:line.version,requestId:crypto.randomUUID()});
 const plan2=await asAdmin().returnToPendingPlan(b2);
 assert.deepEqual([plan2.posible,plan2.provisional,plan2.desclasificar,plan2.conservanObra],[true,false,1,1]);
 await asAdmin().classifyMovement({id:b2,clase:'pendiente',version:plan2.version,reason:'Era otra cosa'});
 assert.deepEqual((await active('document_id=$1',[d])).map(r=>r.category),['unclassified']);
 assert.equal((await mov(b2)).clase,'pendiente');
});

test('a cash payment classified as services: same record, category subcontract, in the Servicios tab',async()=>{
 const k=(await asAdmin().createCash({kind:'pago',amount:'55.50',date:'2026-12-11',concept:'Pago grúa en efectivo',counterparty:'Grúas Sur'}));
 const res=await classify(k.id,'servicios');
 assert.equal(res.via,'efectivo');
 assert.equal((await mov(k.id)).clase,'servicios');
 const rows=await tab('servicio',{q:'Pago grúa en efectivo'});
 assert.equal(rows.length,1);
 assert.equal(rows[0].category,'subcontract');
 assert.equal((await q('SELECT assigned_to FROM ledens.cash_movements WHERE id=$1',[k.id])).rows[0].assigned_to,'materiales','cash_movements only admits trabajadores/materiales/clientes');
 assert.ok(!(await tab('material',{q:'Pago grúa en efectivo'})).length);
 // Cash can be assigned to an obra and counted in profitability like any other cost.
 await asAdmin().assign({type:rows[0].type,id:rows[0].id,projectId:obra,version:rows[0].version,requestId:crypto.randomUUID()});
 assert.equal((await tab('servicio',{project:obra,q:'Pago grúa en efectivo'})).length,1);
 // It can go back to Materiales with a reason.
 await classify(k.id,'materiales','Eran materiales');
 assert.equal((await tab('material',{q:'Pago grúa en efectivo'})).length,1);
});

test('Servicios counts in the movements summary, the profitability costs and the assistant search',async()=>{
 const all=await asAdmin().movements({pageSize:100});
 assert.ok(all.resumen.servicios>=1);
 assert.equal((await asAdmin().movements({clase:'servicios',pageSize:100})).total,all.resumen.servicios);
 const rent=await asAdmin().projectResults({project:obra,tipo:'otros'});
 assert.ok(rent.rows.some(r=>r.category==='subcontract'),'services are costs of the obra, in «Otros costes»');
 const found=await asAdmin().searchRecords({terms:['grúa'],type:'servicio'});
 assert.ok(found.total>=1);
 await assert.rejects(asAdmin().listRecords({type:'inventado'}),{status:400});
});
