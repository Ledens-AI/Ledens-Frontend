import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {FinanzasService} from '../src/finanzas/service.js';
// «Devolver a pendiente de clasificación»: a movement classified as Pago de
// materiales (or Reembolso de proveedor) goes back to «Pendiente de clasificación»
// in Concepto de movimientos, from Materiales pendiente de asignación or from
// Concepto de movimientos itself. Synthetic rows only.
let db,pool,admin,jefe,obra;
const asAdmin=()=>new FinanzasService(pool,admin);
before(async()=>{
 const {PGlite}=await import('@electric-sql/pglite');db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),release(){}})};
 await db.exec(await fs.readFile(new URL('./finance-fixture.sql',import.meta.url),'utf8'));
 await db.exec('ALTER TABLE users ADD COLUMN name text');
 for(const name of ['004_invoice_ingestion.sql','005_bank_bridge.sql','006_project_finance.sql','010_finanzas_imputacion.sql','013_pago_trabajadores.sql','016_cash_movements.sql','026_materiales_provisionales.sql','029_provisional_todas_las_facturas.sql','066_pago_servicios.sql','027_transferencias_internas.sql','028_treasury_movements.sql','030_efectivo_importado.sql'])
  await db.exec(await fs.readFile(new URL('../src/db/migrations/'+name,import.meta.url),'utf8'));
 [admin,jefe]=(await db.query("INSERT INTO users(email,role,name) VALUES('admin@dp.test','admin','Admin'),('jefe@dp.test','jefe','Jefe') RETURNING id,role")).rows;
 obra=(await db.query("INSERT INTO ledens.projects(name,project_id) VALUES('Obra Devolver','P-DEV') RETURNING id")).rows[0].id;
});
after(()=>db?.close());
const q=(sql,p)=>db.query(sql,p);
const bankRow=async(amount,description)=>(await q(`INSERT INTO ledens.bank_movements(source_id,amount,total_amount,completed_on,description,currency,state)
 VALUES($1,$2,$2,'2026-11-20',$3,'EUR','COMPLETED') RETURNING id`,['MOV-'+description,amount,description])).rows[0].id;
const mov=async(id)=>(await asAdmin().movements({pageSize:100})).rows.find(x=>x.id===id);
const classify=async(id,clase,reason)=>asAdmin().classifyMovement({id,clase,version:(await mov(id)).version,reason});
const pending=async(extra={})=>(await asAdmin().listRecords({type:'material',pending:true,pageSize:100,...extra})).rows;
const invoice=async(numero,lines,tercero='Ferretería Centro')=>{
 const d=(await q("INSERT INTO ledens.documents(total,tipo,document_on,numerodocumento,tercero) VALUES($1,'Pagar','2026-11-19',$2,$3) RETURNING id",[-lines.reduce((a,b)=>a+b,0),numero,tercero])).rows[0].id;
 for(const [i,g] of lines.entries()){const l=(await q('INSERT INTO ledens.invoice_lines(document_id,line_number,description) VALUES($1,$2,$3) RETURNING id',[d,i+1,numero+' línea '+(i+1)])).rows[0].id;
  await q("INSERT INTO ledens.financial_records(invoice_line_id,document_id,occurred_on,description,gross_amount,currency) VALUES($1,$2,'2026-11-19',$3,$4,'EUR')",[l,d,numero+' línea '+(i+1),g]);}
 return d;
};
const reconcile=(b,d,amount)=>q("INSERT INTO ledens.bank_document_allocations(bank_movement_id,document_id,allocated_amount,state,reconciled_on) VALUES($1,$2,$3,'Confirmado','2026-11-20')",[b,d,amount]);

test('a provisional Pago de materiales goes back to pendiente: the payment is undone, audited, and comes back if classified again',async()=>{
 const b=await bankRow(-75,'Pago almacén sin factura');
 const {materialId}=await classify(b,'materiales');
 const row=(await pending()).find(r=>r.id===materialId);
 assert.equal(row.devolver_movimiento,b,'the row offers going back to Concepto de movimientos');
 const plan=await asAdmin().returnToPendingPlan(b);
 assert.deepEqual([plan.posible,plan.provisional,plan.desclasificar,plan.otrosMovimientos,plan.movimiento.clase],[true,true,0,0,'materiales']);
 await assert.rejects(asAdmin().classifyMovement({id:b,clase:'pendiente',version:plan.version}),{status:400,message:/motivo/});
 await assert.rejects(new FinanzasService(pool,jefe).classifyMovement({id:b,clase:'pendiente',version:plan.version,reason:'No es material'}),{status:403});
 const res=await asAdmin().classifyMovement({id:b,clase:'pendiente',version:plan.version,reason:'Es una nómina, no material'});
 assert.deepEqual([res.clase,res.deshechos,res.desclasificados],['pendiente',1,0]);
 assert.deepEqual([(await mov(b)).clase,(await mov(b)).registros],['pendiente',0]);
 assert.ok(!(await pending()).some(r=>r.id===materialId),'it leaves Materiales pendiente de asignación');
 assert.equal((await q('SELECT count(*)::int n FROM ledens.provisional_material_payments WHERE material_id=$1',[materialId])).rows[0].n,0);
 const ev=(await q("SELECT e.reason FROM ledens.finance_events e JOIN ledens.financial_records r ON r.id=e.record_id WHERE r.material_id=$1 AND e.action='provisional_undone'",[materialId])).rows;
 assert.match(ev[0].reason,/pendiente de clasificación: Es una nómina, no material/);
 // Already pending: nothing to return.
 assert.match((await asAdmin().returnToPendingPlan(b)).motivo,/Ya está pendiente/);
 // Classified as materials again, the same provisional payment comes back.
 const again=await classify(b,'materiales');
 assert.deepEqual([again.materialId,again.provisional,again.restored],[materialId,true,true]);
 assert.equal((await mov(b)).origen,'provisional');
});

test('the concepts of its invoice go back to unclassified, keeping their obra; a shared invoice leaves its other payment pending too',async()=>{
 const b1=await bankRow(-100,'Pago 1 ferretería'),b2=await bankRow(-50,'Pago 2 ferretería');
 const d=await invoice('FER-77',[90,60]);
 await reconcile(b1,d,-100);await reconcile(b2,d,-50);
 assert.equal((await classify(b1,'materiales')).via,'registros');
 assert.deepEqual([(await mov(b1)).clase,(await mov(b2)).clase],['materiales','materiales']);
 const lines=await pending({q:'FER-77'});
 assert.equal(lines.length,2);
 assert.ok(lines.every(r=>[b1,b2].includes(r.devolver_movimiento)));
 // One concept already has its obra.
 await asAdmin().assign({type:lines[0].type,id:lines[0].id,projectId:obra,version:lines[0].version,requestId:crypto.randomUUID()});
 const plan=await asAdmin().returnToPendingPlan(b1);
 assert.deepEqual([plan.posible,plan.provisional,plan.desclasificar,plan.conservanObra,plan.otrosMovimientos],[true,false,2,1,1]);
 await asAdmin().classifyMovement({id:b1,clase:'pendiente',version:plan.version,reason:'Son herramientas, no material'});
 assert.deepEqual([(await mov(b1)).clase,(await mov(b2)).clase],['pendiente','pendiente']);
 const recs=(await q(`SELECT r.category,(SELECT project_id FROM ledens.project_financial_allocations a WHERE a.record_id=r.id) obra FROM ledens.financial_records r WHERE r.document_id=$1 ORDER BY r.gross_amount`,[d])).rows;
 assert.deepEqual(recs.map(r=>r.category),['unclassified','unclassified']);
 assert.equal(recs.filter(r=>r.obra===obra).length,1,'the obra already chosen is kept');
 assert.equal((await asAdmin().listRecords({type:'material',q:'FER-77',pageSize:100})).total,0,'they leave Materiales');
 assert.equal((await q("SELECT count(*)::int n FROM ledens.finance_events e JOIN ledens.financial_records r ON r.id=e.record_id WHERE r.document_id=$1 AND e.action='reclassified' AND e.reason LIKE 'Devuelto a pendiente de clasificación:%'",[d])).rows[0].n,2);
 // Classified again from Concepto de movimientos (here as workers' pay), as any pending movement.
 assert.equal((await classify(b1,'trabajadores')).via,'registros');
 assert.deepEqual((await q('SELECT DISTINCT category FROM ledens.financial_records WHERE document_id=$1',[d])).rows.map(r=>r.category),['labor']);
});

test('refused for Obramat, for another class, with approved records and with a stale version',async()=>{
 // Obramat: always materials (the Obramat rule would classify it again).
 const ob=await bankRow(-30,'OBRAMAT MALAGA');
 const {materialId}=await classify(ob,'materiales');
 assert.equal((await pending()).find(r=>r.id===materialId).devolver_movimiento,undefined);
 const p=await asAdmin().returnToPendingPlan(ob);
 assert.equal(p.posible,false);assert.match(p.motivo,/Obramat/);
 await assert.rejects(asAdmin().classifyMovement({id:ob,clase:'pendiente',version:p.version,reason:'Probando Obramat'}),{status:409,message:/Obramat/});
 // Another class.
 const w=await bankRow(-60,'Pago a Juan');
 await classify(w,'trabajadores');
 const pw=await asAdmin().returnToPendingPlan(w);
 assert.match(pw.motivo,/pago a trabajadores: solo un pago de materiales/);
 // Approved records.
 const b=await bankRow(-121,'Pago fontanería');
 const d=await invoice('FON-1',[121],'Fontanería Sur');await reconcile(b,d,-121);
 await classify(b,'materiales');
 await q("UPDATE ledens.financial_records SET status='approved',net_amount=100,vat_amount=21,nondeductible_vat=0,withholding_amount=0,recognized_on='2026-11-19' WHERE document_id=$1",[d]);
 const pa=await asAdmin().returnToPendingPlan(b);
 assert.match(pa.motivo,/validado contablemente/);
 await assert.rejects(asAdmin().classifyMovement({id:b,clase:'pendiente',version:pa.version,reason:'No es material'}),{status:409,message:/validado/});
 // A stale version.
 const s=await bankRow(-20,'Pago pequeño');
 await classify(s,'materiales');
 await assert.rejects(asAdmin().classifyMovement({id:s,clase:'pendiente',version:'0'.repeat(32),reason:'Versión vieja'}),{status:409,message:/ha cambiado/});
});

test('a supplier refund and a cash material go back to pendiente as well',async()=>{
 const r=await bankRow(18,'Devolución ferretería');
 const {materialId}=await classify(r,'reembolso_proveedor');
 assert.equal((await mov(r)).clase,'reembolso_proveedor');
 const p=await asAdmin().returnToPendingPlan(r);
 assert.deepEqual([p.posible,p.reembolso],[true,true]);
 await asAdmin().classifyMovement({id:r,clase:'pendiente',version:p.version,reason:'Es un cobro de cliente'});
 assert.equal((await mov(r)).clase,'pendiente');
 assert.equal((await q('SELECT status FROM ledens.financial_records WHERE material_id=$1',[materialId])).rows[0].status,'excluded');
 // Cash paid for materials.
 const k=(await asAdmin().createCash({kind:'pago',amount:'25',date:'2026-11-18',concept:'Tornillos en efectivo',counterparty:'Ferretería'})).id;
 await asAdmin().assignCash({id:k,target:'materiales',description:'Tornillos'});
 assert.equal((await mov(k)).clase,'materiales');
 const cashRow=(await pending({q:'Tornillos'})).find(x=>x.devolver_movimiento===k);
 assert.ok(cashRow,'the cash material offers it too');
 const pk=await asAdmin().returnToPendingPlan(k);
 assert.deepEqual([pk.posible,pk.desclasificar],[true,1]);
 await asAdmin().classifyMovement({id:k,clase:'pendiente',version:pk.version,reason:'Era un pago a un trabajador'});
 assert.equal((await mov(k)).clase,'pendiente');
 assert.ok(!(await pending({q:'Tornillos'})).some(x=>x.id===cashRow.id));
});
