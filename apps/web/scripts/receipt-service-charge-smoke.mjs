import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { inflateSync } from 'node:zlib';
import { buildA4InvoicePdf, invoicePdfRequiresSystemPrint } from '../src/lib/invoice-pdf.ts';
assert.equal(invoicePdfRequiresSystemPrint({business:{name:'दुकान'},items:[]}),true);
assert.equal(invoicePdfRequiresSystemPrint({items:[{product_name_snapshot:'चावल'}]}),true);
assert.equal(invoicePdfRequiresSystemPrint({business:{name:'Shop'},items:[]}),false);
assert.throws(()=>buildA4InvoicePdf({business:{name:'दुकान'},items:[]}),/Save as PDF/,'Never export garbled customer/product names with unsupported PDF fonts');
import * as i18n from '../src/lib/pos-i18n.ts';

// Execute the actual receipt builder without mounting the browser-only invoice screen.
const source=readFileSync(new URL('../src/components/pos/InvoiceDetailView.tsx',import.meta.url),'utf8');
const nodeRequire=createRequire(import.meta.url);
const {transformSync}=nodeRequire('next/dist/build/swc');
const compiled=transformSync(source,{filename:'InvoiceDetailView.tsx',jsc:{parser:{syntax:'typescript',tsx:true},target:'es2022',transform:{react:{runtime:'automatic'}}},module:{type:'commonjs'}}).code;
const exports={};
runInNewContext(compiled,{exports,require:name=>{
  if(name==='@/lib/pos-i18n')return i18n;
  if(name==='@/lib/pos-language')return {uiText:(language,en,hi,hinglish)=>language==='hi'?hi:language==='hinglish'?hinglish:en};
  if(name==='@/lib/pos')return {formatDateTime:value=>value};
  if(name.startsWith('@/')||name==='next/navigation')return {};
  return nodeRequire(name);
}});
const {miniReceiptLines}=exports;
assert.equal(typeof miniReceiptLines,'function');
const business={name:'Receipt test',address:null,phone:null,email:null,gstin:null};
const item={product_name_snapshot:'Item',hsn_sac_snapshot:null,unit_snapshot:'pcs',quantity:1,unit_price:100,tax_rate:18,line_total:118};
const base={invoice_number:'TEST-1',status:'COMPLETED',payment_method:'CASH',payment_status:'PAID',subtotal:100,discount_amount:10,taxable_amount:90,cgst:8.1,sgst:8.1,igst:0,grand_total:106.2,amount_paid:106.2,amount_due:0,created_at:'2026-12-01T12:00:00Z',customers:null};
const charged={...base,service_charge:20,service_charge_tax_rate:18,taxable_amount:110,cgst:9.9,sgst:9.9,grand_total:129.8,amount_paid:129.8};
const mini=invoice=>miniReceiptLines(invoice,[item],business,'en','','').map(line=>typeof line==='string'?line:line.text);
assert.ok(!mini(base).some(line=>line.startsWith('Service charge')),'legacy invoices do not gain a charge');
const chargedLines=mini(charged);
assert.equal(chargedLines.filter(line=>line==='Service charge: Rs.20.00').length,1);
assert.equal(chargedLines.filter(line=>line==='Service GST @ 18%').length,1);
assert.equal(chargedLines.filter(line=>line==='GST: Rs.19.80').length,1,'SC03 uses stored combined GST exactly once');
assert.ok(chargedLines.includes('Total: Rs.129.80'));
const exemptLines=mini({...charged,service_charge_tax_rate:0,cgst:8.1,sgst:8.1,grand_total:126.2});
assert.ok(exemptLines.includes('Service charge: Rs.20.00'));
assert.ok(!exemptLines.some(line=>line.startsWith('Service GST @ ')));
assert.ok(miniReceiptLines(charged,[item],business,'hi','','').includes('सेवा शुल्क: Rs.20.00'));

function pdfText(invoice,items=[item]){
  const {doc}=buildA4InvoicePdf({invoice,items,business,customer:null});
  const content=Buffer.from(doc.output('arraybuffer'));
  const raw=content.toString('latin1');
  let text='';
  for(const match of raw.matchAll(/(?:^|\n)stream\r?\n/g)){
    const start=match.index+match[0].length,end=raw.indexOf('endstream',start);
    text+=inflateSync(content.subarray(start,end)).toString('latin1');
  }
  return {doc,text};
}
const pdf=pdfText(charged);
assert.equal((pdf.text.match(/\(Service charge\)/g)||[]).length,1);
assert.equal((pdf.text.match(/\(GST @ 18%\)/g)||[]).length,1);
assert.ok(pdf.text.includes('(INR 129.80)'),'A4 uses saved grand total');
assert.equal((pdf.text.match(/\(INR 9.90\)/g)||[]).length,2,'A4 CGST/SGST already contain service-charge GST');
assert.ok(!pdfText(base).text.includes('(Service charge)'));
assert.ok(!pdfText({...charged,service_charge_tax_rate:0}).text.includes('(GST @ '));
const long=pdfText({...charged,amount_paid:100,amount_due:29.8},Array.from({length:23},()=>item));
assert.ok(long.doc.getNumberOfPages()>1,'long receipts move all totals onto another page');
assert.equal((long.text.match(/\(Service charge\)/g)||[]).length,1);
console.log('Service-charge receipt tests passed: SC03 and A4, taxed/untaxed/legacy bills, stored totals without duplicate GST, and multipage totals.');
