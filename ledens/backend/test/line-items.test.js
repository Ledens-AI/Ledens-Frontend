import {test} from 'node:test';
import assert from 'node:assert/strict';
import {extractLines} from '../src/finance/ingestion.js';
// The OCR result of an invoice photo, as the reader returns it. Synthetic figures only.
const money=(amount,content,confidence=.9)=>({valueCurrency:{amount,currencyCode:'EUR'},content,confidence});
const invoice=({total,tax,sub,discount,details,items})=>({analyzeResult:{documents:[{fields:{
 InvoiceTotal:money(total,null,.95),...(tax!==undefined?{TotalTax:money(tax,null,.9)}:{}),...(sub!==undefined?{SubTotal:money(sub,null,.9)}:{}),
 ...(discount!==undefined?{TotalDiscount:money(discount,null,.9)}:{}),...(details?{TaxDetails:{valueArray:details}}:{}),
 Items:{valueArray:items.map(([amount,content,rate],i)=>({valueObject:{Description:{valueString:'Producto '+(i+1)},Quantity:{valueNumber:10},
  Amount:money(amount,content),...(rate!==undefined?{TaxRate:{valueString:String(rate),confidence:.9}}:{})}}))}}}]}});
const read=r=>extractLines(r).map(l=>[l.net_amount,l.vat_amount,l.gross_amount,l.evidence.amount_basis]);

test('a fuel ticket: its line amount with three decimals is net and the tax of its totals is the line\'s',()=>{
 // «Importe 30,124», then «IVA 21,00 % de 30,12 € = 6,33 €», «TOTAL 36,45 €».
 assert.deepEqual(read(invoice({total:36.45,tax:6.33,items:[[30.124,'30,124']]})),[['30.12','6.33','36.45','document_tax_single_line']]);
 // The service may take «30,124» for 30 124: its printed text, read as Spanish, is the amount.
 assert.deepEqual(read(invoice({total:36.45,tax:6.33,items:[[30124,'30,124']]})),[['30.12','6.33','36.45','document_tax_single_line']]);
 // A refund the same way, with every figure negative.
 assert.deepEqual(read(invoice({total:-36.45,tax:-6.33,items:[[-30.124,'-30,124']]})),[['-30.12','-6.33','-36.45','document_tax_single_line']]);
 // Without the tax read, its subtotal is its net when the rest up to the total is VAT on it at a
 // Spanish rate; not with a discount it may come before, nor with a withholding (IRPF):
 // 100 + 21 % − 15 % = 106 is not 6 € of VAT.
 assert.deepEqual(read(invoice({total:36.45,sub:30.12,items:[[30.124,'30,124']]})),[['30.12','6.33','36.45','document_tax_single_line']]);
 assert.equal(read(invoice({total:36.45,sub:30.12,discount:1,items:[[30.124,'30,124']]}))[0][2],null);
 assert.equal(read(invoice({total:106,sub:100,items:[[100,'100,00']]}))[0][2],null);
 assert.deepEqual(read(invoice({total:110,sub:100,items:[[100,'100,00']]})),[['100.00','10.00','110.00','document_tax_single_line']]);
 // An amount that does not add up to its net is not forced.
 assert.equal(read(invoice({total:36.45,tax:6.33,items:[[30.134,'30,134']]}))[0][2],null);
});

test('several lines with one tax rate share the document\'s tax to the cent; with several rates nothing is inferred',()=>{
 // 10,03 + 20,03 at 21 %: 2,11 + 4,21 line by line, but 6,31 on the whole base (30,06).
 const same=read(invoice({total:36.37,tax:6.31,items:[[10.03,'10,03',21],[20.03,'20,03',21]]}));
 assert.deepEqual(same,[['10.03','2.11','12.14','document_tax_single_rate_shared'],['20.03','4.20','24.23','document_tax_single_rate_shared']]);
 // The rate stated once, in the document's tax breakdown.
 assert.deepEqual(read(invoice({total:36.37,tax:6.31,details:[{valueObject:{}}],items:[[10.03,'10,03'],[20.03,'20,03']]})).map(l=>l[2]),['12.14','24.23']);
 // Two rates, or no rate at all: the tax of each line is unknown.
 assert.ok(read(invoice({total:36.37,tax:6.31,items:[[10.03,'10,03',21],[20.03,'20,03',10]]})).every(l=>l[2]===null));
 assert.ok(read(invoice({total:36.37,tax:6.31,items:[[10.03,'10,03'],[20.03,'20,03']]})).every(l=>l[2]===null));
});

test('invoices that already reconciled are read as before',()=>{
 // Gross amounts and their rate.
 assert.deepEqual(read(invoice({total:772.56,tax:134.08,items:[[772.56,'772,56',21]]})),[['638.48','134.08','772.56','rate_amount_includes_tax']]);
 // Gross amounts adding up to the total, tax unknown.
 assert.deepEqual(read(invoice({total:30,tax:5.21,items:[[10,'10,00'],[20,'20,00']]})).map(l=>[l[2],l[3]]),
  [['10.00','gross_total_reconciled_tax_requires_review'],['20.00','gross_total_reconciled_tax_requires_review']]);
});
