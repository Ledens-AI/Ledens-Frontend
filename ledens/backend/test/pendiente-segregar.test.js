import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {FinanzasService} from '../src/finanzas/service.js';
// «Materiales pendiente de asignación» lists every material invoice still to be
// segregated — a provisional material payment (its invoice not processed yet) or a
// «Documento pendiente de desglose» — even when it already has a project, and none
// of them can be assigned to an obra until segregated: then its concepts are.
// Synthetic rows only.
let db,pool,admin,obra,obra2;
const asAdmin=()=>new FinanzasService(pool,admin);
const PDF=Buffer.from('%PDF-1.4 detalle');
const field=(amount)=>({valueCurrency:{amount,currencyCode:'EUR'},confidence:0.95});
const reading=(amounts,total)=>({status:'succeeded',analyzeResult:{content:'',documents:[{fields:{InvoiceTotal:field(total),
 Items:{valueArray:amounts.map((a,i)=>({valueObject:{Description:{valueString:'Producto '+(i+1)},Amount:field(a)}}))}}}]}});
const reader=(result)=>({async start(){return 'op';},async poll(){return result;}});
before(async()=>{
 const {PGlite}=await import('@electric-sql/pglite');db=new PGlite();pool={query:(...a)=>db.query(...a),connect:async()=>({query:(...a)=>db.query(...a),release(){}})};
 await db.exec(await fs.readFile(new URL('./finance-fixture.sql',import.meta.url),'utf8'));
 await db.exec('ALTER TABLE users ADD COLUMN name text');
 for(const name of ['004_invoice_ingestion.sql','005_bank_bridge.sql','006_project_finance.sql','010_finanzas_imputacion.sql','013_pago_trabajadores.sql','016_cash_movements.sql','026_materiales_provisionales.sql','029_provisional_todas_las_facturas.sql','066_pago_servicios.sql','027_transferencias_internas.sql','028_treasury_movements.sql','030_efectivo_importado.sql'])
  await db.exec(await fs.readFile(new URL('../src/db/migrations/'+name,import.meta.url),'utf8'));
 [admin]=(await db.query("INSERT INTO users(email,role,name) VALUES('admin@ps.test','admin','Admin') RETURNING id,role")).rows;
 obra=(await db.query("INSERT INTO ledens.projects(name,project_id) VALUES('Obra Segregar','P-SEG') RETURNING id")).rows[0].id;
 obra2=(await db.query("INSERT INTO ledens.projects(name,project_id) VALUES('Obra Otra','P-OTRA') RETURNING id")).rows[0].id;
});
after(()=>db?.close());
const pending=async(extra={})=>(await asAdmin().listRecords({type:'material',pending:true,pageSize:100,...extra})).rows;
const bankRow=async(amount,description)=>(await db.query(`INSERT INTO ledens.bank_movements(source_id,amount,total_amount,completed_on,description,currency,state)
 VALUES($1,$2,$2,'2026-11-10',$3,'EUR','COMPLETED') RETURNING id`,['MOV-'+description,amount,description])).rows[0].id;
const classify=async(id)=>{const r=(await asAdmin().movements({pageSize:100})).rows.find(x=>x.id===id);return asAdmin().classifyMovement({id,clase:'materiales',version:r.version});};
const assign=(r,projectId,reason)=>asAdmin().assign({type:r.type,id:r.id,projectId,version:r.version,requestId:crypto.randomUUID(),reason});
const legacyAssign=(recordId,projectId)=>db.query('INSERT INTO ledens.project_financial_allocations(record_id,project_id,allocated_amount) SELECT id,$2,gross_amount FROM ledens.financial_records WHERE id=$1',[recordId,projectId]);

test('a provisional material payment is listed as pendiente de segregar and cannot be assigned, distributed or bulk-assigned',async()=>{
 const b=await bankRow(-90,'Ferreteria sin factura');
 const {materialId}=await classify(b);
 // An imported material (already its products) next to it, assignable as always.
 const imp=(await db.query("INSERT INTO ledens.material_expenses(und,description,quantity,unit_price,total,occurred_on) VALUES('ud','Saco de cemento',2,5,-10,'2026-11-01') RETURNING id")).rows[0].id;
 const rows=await pending();
 const p=rows.find(r=>r.id===materialId),m=rows.find(r=>r.id===imp);
 assert.deepEqual([p.pendiente_segregar,p.segregar,p.provisional,p.segregable],[true,'provisional',true,true]);
 assert.deepEqual([m.pendiente_segregar,m.segregar],[false,null]);
 await assert.rejects(assign(p,obra),e=>e.status===409&&/añade su factura a la carpeta de facturas \(«Landing facturas»\)/.test(e.message)&&e.extra?.pendiente_segregar===true);
 await assert.rejects(asAdmin().distribute({type:'material',id:materialId,parts:[{projectId:obra,amount:'45'},{projectId:obra2,amount:'45'}],version:p.version,requestId:crypto.randomUUID()}),{status:409,message:/pendiente de segregar/});
 const res=await asAdmin().bulk({action:'assign',projectId:obra,requestId:crypto.randomUUID(),items:[{type:'material',id:materialId,version:p.version},{type:'material',id:imp,version:m.version}]});
 assert.deepEqual([res.ok,res.failed],[1,1]);
 assert.match(res.results.find(x=>x.id===materialId).error,/pendiente de segregar/);
 // The canonical engine refuses it too (any other caller of the API).
 await assert.rejects(asAdmin().finance.bulk(admin,{request_id:crypto.randomUUID(),reason:'Asignación por la API',records:[{record_id:p.record_id,version:p.version,allocations:[{project_id:obra,amount:p.importe}]}]}),{message:'segregation_required'});
 assert.equal((await db.query('SELECT count(*)::int n FROM ledens.project_financial_allocations WHERE record_id=$1',[p.record_id])).rows[0].n,0);
 // It can still be marked for review.
 assert.equal((await asAdmin().bulk({action:'review',requestId:crypto.randomUUID(),items:[{type:'material',id:materialId,version:p.version}]})).ok,1);
 // Filters and counts of the window.
 assert.ok((await pending({segregar:'si'})).every(r=>r.pendiente_segregar));
 assert.ok((await pending({segregar:'si'})).some(r=>r.id===materialId));
 assert.ok(!(await pending({segregar:'no'})).some(r=>r.id===materialId));
 await assert.rejects(asAdmin().listRecords({type:'material',segregar:'quizas'}),{status:400});
 const s=(await asAdmin().pendingSummary()).materiales;
 assert.ok(s.segregar>=1&&Number(s.importe_segregar)>=90);
 assert.equal(s.pendientes,(await pending()).length,'the badge counts what the window lists');
});

test('one assigned before the rule is listed with its project, can only lose it, and its concepts carry it when its invoice arrives',async()=>{
 const b=await bankRow(-60,'Pintura sin factura');
 const {materialId}=await classify(b);
 let p=(await pending({q:'Pintura sin factura'}))[0];
 await legacyAssign(p.record_id,obra);
 p=(await pending({q:'Pintura sin factura'}))[0];
 assert.ok(p,'still listed in Materiales pendiente de asignación although it has a project');
 assert.deepEqual([p.project_id,p.estado,p.pendiente_segregar],[obra,'asignado',true]);
 assert.equal((await pending({segregar:'no',q:'Pintura sin factura'})).length,0);
 await assert.rejects(assign(p,obra2,'Otra obra correcta'),{status:409,message:/pendiente de segregar/});
 // Taking the project away is allowed (with a reason); it stays listed.
 assert.deepEqual(await asAdmin().assign({type:'material',id:materialId,projectId:null,version:p.version,requestId:crypto.randomUUID(),reason:'Obra equivocada'}),{changed:true});
 p=(await pending({q:'Pintura sin factura'}))[0];
 assert.deepEqual([p.project_id,p.estado,p.pendiente_segregar],[null,'pendiente',true]);
 // Its invoice is processed and reconciled: its concepts replace it and are assignable one by one.
 const d=(await db.query("INSERT INTO ledens.documents(total,tipo,document_on,numerodocumento,tercero) VALUES(-60,'Pagar','2026-11-09','PIN-1','Pinturas') RETURNING id")).rows[0].id;
 for(const [n,g] of [[1,40],[2,20]]){const l=(await db.query('INSERT INTO ledens.invoice_lines(document_id,line_number,description) VALUES($1,$2,$3) RETURNING id',[d,n,'Pintura '+n])).rows[0].id;
  await db.query("INSERT INTO ledens.financial_records(invoice_line_id,document_id,occurred_on,description,gross_amount,currency) VALUES($1,$2,'2026-11-09',$3,$4,'EUR')",[l,d,'Pintura '+n,g]);}
 await db.query("INSERT INTO ledens.bank_document_allocations(bank_movement_id,document_id,allocated_amount,state,reconciled_on) VALUES($1,$2,-60,'Confirmado','2026-11-10')",[b,d]);
 assert.ok(!(await pending()).some(r=>r.id===materialId),'the provisional payment leaves the window once segregated');
 const lines=(await pending({q:'PIN-1'}));
 assert.deepEqual(lines.map(r=>[Number(r.importe),r.pendiente_segregar]).sort((a,b)=>a[0]-b[0]),[[20,false],[40,false]]);
 for(const l of lines)assert.deepEqual(await assign(l,obra),{changed:true});
});

test('a «Documento pendiente de desglose» of materials is listed, blocked, and its lines are assignable once its detail is attached',async()=>{
 const d=(await db.query("INSERT INTO ledens.documents(total,tipo,document_on,numerodocumento,tercero,niftercero) VALUES(-50,'Pagar','2026-11-05','DES-1','Azulejos Sur','B12345674') RETURNING id")).rows[0].id;
 const l=(await db.query("INSERT INTO ledens.invoice_lines(document_id,line_number,description,evidence) VALUES($1,10000,'Documento pendiente de desglose','{\"kind\":\"document_review_envelope\"}') RETURNING id",[d])).rows[0].id;
 await db.query("INSERT INTO ledens.financial_records(invoice_line_id,document_id,occurred_on,description,gross_amount,currency,category) VALUES($1,$2,'2026-11-05','Documento pendiente de desglose',50,'EUR','materials')",[l,d]);
 const e=(await pending({q:'DES-1'}))[0];
 assert.deepEqual([e.type,e.pendiente_segregar,e.segregar,e.segregable],['concepto',true,'desglose',true]);
 await assert.rejects(assign(e,obra),{status:409,message:/se procesó sin el detalle de sus productos/});
 const res=await asAdmin().attachDocumentDetail({id:null,documentId:d,content:PDF,ocr:reader(reading([30,20],50)),pollMs:1});
 assert.equal(res.lineas,2);
 const lines=await pending({q:'DES-1'});
 assert.deepEqual(lines.map(r=>[Number(r.importe),r.pendiente_segregar,r.category]).sort((a,b)=>a[0]-b[0]),[[20,false,'materials'],[30,false,'materials']]);
 for(const x of lines)assert.deepEqual(await assign(x,obra),{changed:true});
 assert.equal((await pending({q:'DES-1'})).length,0);
});
