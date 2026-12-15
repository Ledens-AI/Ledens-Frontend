import {cents,decimal,INVOICE_MIN_CONFIDENCE} from '../bridge/rules.js';
const money=f=>f?.valueCurrency?.amount??f?.valueNumber??null;
const amount=f=>cents(money(f));
const trusted=f=>f&&typeof f.confidence==='number'&&f.confidence>=INVOICE_MIN_CONFIDENCE&&f.confidence<=1;
const round=(n,d)=>n<0n?-((-n+d/2n)/d):(n+d/2n)/d;
const VAT_RATES=[2100n,1000n,500n,400n];
const rate=f=>{const s=String(f?.valueNumber??f?.valueString??'').replace('%','').trim().replace(',','.');const n=cents(s);return n!==null&&n>=0n&&n<=10000n?n:null;};
// A number in cents, rounded half away from zero when it has more decimals; anything else null.
const toCents=v=>{
 const m=/^(-?)(\d+)(?:\.(\d+))?$/.exec(typeof v==='number'&&Number.isFinite(v)?String(v):typeof v==='string'?v.trim():'');
 if(!m)return null;
 const d=(m[3]||'').padEnd(3,'0'),n=BigInt(m[2])*100n+BigInt(d.slice(0,2))+(d[2]>='5'?1n:0n);
 return m[1]&&n?-n:n;
};
// The printed text of an amount read the Spanish way («1.234,567 €» is 1234,567), in cents.
const printed=f=>{
 const m=/^(-?)(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$/.exec(String(f?.content||'').replace(/€|EUR|\s/gi,''));
 return m?toCents(`${m[1]}${m[2].replace(/\./g,'')}${m[3]?'.'+m[3]:''}`):null;
};
// What a line's amount may be, in cents. A fuel ticket prints the amount of its line with three
// decimals («Importe 57,413», the product's total being 57,41): it is taken rounded to the cent.
// Its printed text read as Spanish is offered too, in case the service took «57,413» for 57 413.
// Only an exact reconciliation with the document's totals chooses among them.
const readings=f=>[...new Set([toCents(money(f)),printed(f)].filter(n=>n!==null).map(String))].map(BigInt);
// An amount shared among parts in proportion to them, to the cent: the shares add up to it exactly.
const share=(parts,whole,amount)=>{
 const sign=whole<0n?-1n:1n;let cum=0n,given=0n;
 return parts.map(n=>{cum+=n;const upTo=round(amount*cum*sign,whole*sign),v=upTo-given;given=upTo;return v;});
};
// Amounts printed in the reader's text («92,89», «1.234,56», «-32,51» as 32,51), in cents, with where they are.
const PRINTED_AMOUNT=/(?<![\d.,])(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2}|\d+\.\d{2})(?![\d])/g;
// A percentage («35,00 %», «2%») is not an amount of money: `pct` marks it.
const printedAmounts=text=>{text=String(text||'');return [...text.matchAll(PRINTED_AMOUNT)]
 .map(m=>({at:m.index,pct:/^ ?%/.test(text.slice(m.index+m[0].length)),value:toCents(m[1].includes(',')?m[1].replace(/\./g,'').replace(',','.'):m[1])}));};
const percent=s=>cents(s.replace(',','.'));
// A VAT rate printed next to its label («21,00 % IVA», «IVA 21 %», «I.V.A. (21%)») with the whole net
// as its base right after it («21,00 % IVA S/ 60,38»), and that rate on the net is the document's tax:
// a tax breakdown of one row the reader did not return as TaxDetails. With several rates no row has
// the whole net as its base. A percentage without the VAT label (a discount: «Dto 10 % · Base
// imponible 170,00») is not a VAT rate.
const PRINTED_VAT_RATE=/\b(?:I\.?V\.?A|VAT)\.?\s*[:(]?\s*(\d{1,2}(?:,\d{1,2})?) ?%|(?<![\d.,])(\d{1,2}(?:,\d{1,2})?) ?%\s*(?:DE\s+)?(?:I\.?V\.?A|VAT)\b/gi;
function printedSingleRate(text,amounts,net,tax){
 if(net===null||net<=0n||tax<=0n)return false;
 return [...String(text||'').matchAll(PRINTED_VAT_RATE)].some(m=>{
  const r=percent(m[1]||m[2]),end=m.index+m[0].length;
  return VAT_RATES.includes(r)&&round(net*r,10000n)===tax&&amounts.some(a=>!a.pct&&a.value===net&&a.at>=end&&a.at-end<=30);
 });
}
// A discount on the whole document, bound to its label by the text: with the percentage printed
// right after «Dto»/«Descuento» («Dto: 35,00 % S/ 92,89 … −32,51»), an amount up to 120 characters
// after it (a totals box may be read as its labels, then its figures) that is exactly that
// percentage of the net plus itself; with no percentage, the first amount printed on its row
// («Descuento −32,51»). Another deduction near it (a withholding: «Dto: 0,00 % · IRPF 15 % −15,00»,
// the VAT) is neither.
const DISCOUNT_LABEL=/\b(?:DTO|DCTO|DESCTO|DESCUENTOS?)\b/gi;
const LABEL_PERCENT=/^[\s:.(]*(\d{1,3}(?:,\d{1,2})?) ?%/;
function documentDiscounts(text,amounts,net){
 const out=new Set();text=String(text||'');
 for(const m of text.matchAll(DISCOUNT_LABEL)){
  const from=m.index+m[0].length,p=LABEL_PERCENT.exec(text.slice(from,from+20));
  const after=amounts.filter(a=>!a.pct&&a.value!==null&&a.value>0n&&a.at>=from&&a.at-from<=120);
  if(p){const pct=percent(p[1]);if(pct!==null&&pct>0n&&pct<10000n)for(const a of after)if(round((net+a.value)*pct,10000n)===a.value)out.add(String(a.value));}
  else if(after[0]&&after[0].at-from<=40)out.add(String(after[0].value));
 }
 return [...out].map(BigInt);
}
// The one way of taking one value per line that adds up to target; null when there is none or several.
function uniqueSum(lists,target){
 let states=new Map([['0',{sum:0n,count:1,previous:null,value:null}]]);
 for(const values of lists){
  const next=new Map();
  for(const p of states.values())for(const v of values){
   const sum=p.sum+v,key=String(sum),old=next.get(key);
   if(old)old.count=Math.min(2,old.count+p.count);else next.set(key,{sum,count:p.count,previous:p,value:v});
   if(next.size>2048)return null;
  }
  states=next;
 }
 const s=states.get(String(target));if(s?.count!==1)return null;
 const out=[];for(let n=s;n.previous;n=n.previous)out.unshift(n.value);return out;
}
export function extractedLineItems(result){
 const doc=result.analyzeResult?.documents?.[0],fields=doc?.fields||{},items=fields.Items?.valueArray;
 if(!Array.isArray(items)||items.length>500)return [];
 const rows=items.map((item,index)=>{const f=item.valueObject||{};return {line_number:index+1,description:(f.Description?.valueString||f.Description?.content||'').slice(0,1000),quantity:f.Quantity?.valueNumber??null,
  product_code:(f.ProductCode?.valueString||'').slice(0,100),unit_price:money(f.UnitPrice),net_amount:money(f.Amount),vat_amount:money(f.Tax),gross_amount:null,currency:f.Amount?.valueCurrency?.currencyCode||null,confidence:f.Amount?.confidence||0,
  evidence:{origin:'azure-di',product_code:f.ProductCode?.valueString||null,unit_price:money(f.UnitPrice),raw_amount:money(f.Amount),raw_tax:money(f.Tax),tax_rate:f.TaxRate?.valueString??f.TaxRate?.valueNumber??null,amount_basis:'unverified'},fields:f};});
 // A product printed on two rows (its code with the figures, its description below) may be read
 // as two items, one of them with no amount at all. When the rows as read do not add up, those
 // items are taken as text of the product before them (of the next one when none comes before)
 // and tried again: they carry no money, so only an exact reconciliation can accept them.
 const bare=rows.map(r=>money(r.fields.Amount)===null);
 const joined=bare.some(Boolean)&&!bare.every(Boolean)?joinTextRows(rows,bare):null;
 const content=result.analyzeResult?.content||'';
 return reconcile(rows,fields,content)??(joined&&reconcile(joined,fields,content))??rows.map(({fields,...r})=>r);
}
function joinTextRows(rows,bare){
 const text=r=>[r.product_code,r.description].filter(Boolean).join(' ');
 const out=[];let lead=[];
 rows.forEach((r,i)=>{
  if(!bare[i]){out.push({...r,before:lead,after:[]});lead=[];}
  else if(out.length)out.at(-1).after.push(r);else lead.push(r);
 });
 return out.map(({before,after,...r},i)=>{
  const extra=[...before,...after];
  return {...r,line_number:i+1,description:[...before.map(text),r.description,...after.map(text)].filter(Boolean).join(' ').slice(0,1000),
   product_code:r.product_code||extra.find(x=>x.product_code)?.product_code||'',quantity:r.quantity??extra.find(x=>x.quantity!=null)?.quantity??null,
   evidence:extra.length?{...r.evidence,joined_text_rows:extra.length}:r.evidence};
 });
}
// The lines reconciled with the document's totals, or null.
function reconcile(rows,fields,content){
 const total=amount(fields.InvoiceTotal),tax=amount(fields.TotalTax);
 if(total===null||!trusted(fields.InvoiceTotal))return null;
 // The document's net: its total less its tax or, without a tax read, its subtotal, only when
 // what lies between it and the total is exactly the VAT of a Spanish rate on it: a withholding
 // (IRPF: 100 + 21 % − 15 % = 106), a surcharge or a discount leaves something else.
 const sub=amount(fields.SubTotal),discount=amount(fields.TotalDiscount);
 const subIsNet=sub!==null&&sub!==0n&&trusted(fields.SubTotal)&&!discount&&VAT_RATES.some(r=>round(sub*r,10000n)===total-sub);
 const net=tax!==null&&trusted(fields.TotalTax)?total-tax:subIsNet?sub:null;
 const amounts=rows.map(r=>trusted(r.fields.Amount)?readings(r.fields.Amount):[]);
 const candidates=rows.map((r,i)=>{
  const f=r.fields,t=trusted(f.Tax)?toCents(money(f.Tax)):null,pct=rate(f.TaxRate),options=new Map();
  const add=(n,v,basis)=>{const g=n+v;if(!g)return;options.set(n+':'+v,{net:n,vat:v,gross:g,basis});};
  for(const a of amounts[i]){
   if(t!==null){add(a,t,'amount_excludes_tax');add(a-t,t,'amount_includes_tax');}
   if(pct!==null&&trusted(f.TaxRate)){add(a,round(a*pct,10000n),'rate_amount_excludes_tax');const n=round(a*10000n,10000n+pct);add(n,a-n,'rate_amount_includes_tax');}
  }
  return [...options.values()];
 });
 // A unique reconciliation of line gross AND net is required before inferring tax basis.
 let states=new Map([['0:0',{gross:0n,net:0n,count:1,previous:null,choice:null}]]),overflow=false;
 if(net===null||candidates.some(c=>!c.length))states.clear();
 for(const options of candidates){
  const next=new Map();
  for(const previous of states.values())for(const choice of options){
   const gross=previous.gross+choice.gross,n=previous.net+choice.net,key=gross+':'+n;
   const old=next.get(key);if(old)old.count=Math.min(2,old.count+previous.count);else next.set(key,{gross,net:n,count:previous.count,previous,choice});
   if(next.size>2048){overflow=true;break;}
  }
  if(overflow){states.clear();break;}states=next;
 }
 const solution=net===null?null:states.get(total+':'+net);
 if(solution?.count===1){
  const chosen=[];for(let n=solution;n?.choice;n=n.previous)chosen.unshift(n.choice);
  return rows.map(({fields,...r},i)=>({...r,net_amount:decimal(chosen[i].net),vat_amount:decimal(chosen[i].vat),gross_amount:decimal(chosen[i].gross),evidence:{...r.evidence,amount_basis:chosen[i].basis,document_totals_reconciled:true}}));
 }
 // Even with unknown tax, explicit line gross amounts can be assigned if their sum is exact.
 const gross=uniqueSum(amounts,total);
 if(gross){
  return rows.map(({fields,...r},i)=>({...r,net_amount:null,vat_amount:null,gross_amount:decimal(gross[i]),evidence:{...r.evidence,amount_basis:'gross_total_reconciled_tax_requires_review',document_totals_reconciled:true}}));
 }
 // Lines without a tax that adds up (a fuel ticket: «Importe 57,413», then «IVA 21 % de
 // 57,41 €» only in its totals) whose amounts add up exactly to the document's net: they are
 // net and the document's tax is theirs. All of it for a single line; shared in proportion
 // to their amounts, to the cent, when the document shows it has one tax rate: every line
 // states the same one, or its tax breakdown («B. Imponible 29,14 · IVA 21 % · 6,12») has one
 // row, or the document prints that row with the whole net as its base, «21,00 % IVA S/ 60,38»,
 // and its tax breakdown, if read, has no other). A total tax that happens to be one rate on the
 // whole net proves nothing (110 at 4 % and 60 at 21 % are 17, 10 % of 170). Several rates: the
 // tax of each line is unknown.
 const lineRates=rows.map(r=>trusted(r.fields.TaxRate)?rate(r.fields.TaxRate):null),stated=new Set(lineRates.filter(x=>x!==null).map(String));
 const details=fields.TaxDetails?.valueArray,shown=printedAmounts(content);
 const oneRate=rows.length===1||(stated.size===1&&lineRates.every(x=>x!==null))||(stated.size<=1&&Array.isArray(details)&&details.length===1)
  ||(stated.size<=1&&!(Array.isArray(details)&&details.length>1)&&net!==null&&printedSingleRate(content,shown,net,total-net));
 const nets=net!==null&&net!==0n&&total!==net&&oneRate?uniqueSum(amounts,net):null;
 if(nets){
  const vats=share(nets,net,total-net);
  const basis=rows.length===1?'document_tax_single_line':'document_tax_single_rate_shared';
  return rows.map(({fields,...r},i)=>({...r,net_amount:decimal(nets[i]),vat_amount:decimal(vats[i]),gross_amount:decimal(nets[i]+vats[i]),evidence:{...r.evidence,amount_basis:basis,document_totals_reconciled:true}}));
 }
 // A discount on the whole document («Total bruto 92,89 · Dto: 35,00 % S/ 92,89 −32,51 · Sub Total
 // 60,38»): the lines, priced before it, add up exactly to the net plus a discount the document
 // shows (documentDiscounts), a sum it also prints. Only one such discount may add up. It is
 // shared among the lines in proportion to their amounts, to the cent, and then the tax as above
 // (one rate). A credit note, or a line of a return, is left alone.
 if(net!==null&&net>0n&&total>net&&oneRate){
  const found=documentDiscounts(content,shown,net).flatMap(off=>{
   const before=net+off,lines=shown.some(a=>!a.pct&&a.value===before)?uniqueSum(amounts,before):null;
   return lines&&lines.every(n=>n>0n)?[{off,before,lines}]:[];
  });
  if(found.length===1){
   const {off,before,lines}=found[0],offs=share(lines,before,off),discounted=lines.map((n,i)=>n-offs[i]),vats=share(discounted,net,total-net);
   if(discounted.every(n=>n>0n))return rows.map(({fields,...r},i)=>({...r,net_amount:decimal(discounted[i]),vat_amount:decimal(vats[i]),gross_amount:decimal(discounted[i]+vats[i]),
    evidence:{...r.evidence,amount_basis:'document_discount_shared',amount_before_discount:decimal(lines[i]),discount_amount:decimal(offs[i]),document_discount:decimal(off),document_totals_reconciled:true}}));
  }
 }
 return null;
}
