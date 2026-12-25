// Dependency-free DOM harness. Exercises the actual app.js demo handlers, not
// a second implementation. This is a logic test, not a real browser/layout test.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const {webcrypto,randomUUID} = require('node:crypto');
const source=fs.readFileSync(path.join(__dirname,'../docs/app.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../docs/index.html'),'utf8');
class Element {
  constructor(id=''){
    this.id=id;this.value='';this.innerHTML='';this.textContent='';this.disabled=false;this.checked=false;this.style={};this.dataset={}; this.listeners={};
    const set=new Set(); this.classList={toggle:(c,force)=>{if(force??!set.has(c))set.add(c);else set.delete(c);},add:c=>set.add(c),remove:c=>set.delete(c),contains:c=>set.has(c)};
    this.parentElement={classList:this.classList};
  }
  addEventListener(t,fn){this.listeners[t]=fn}
  querySelector(){return new Element()}
  showModal(){this.open=true} close(){this.open=false} click(){this.clicked=true;if(this.download)exportedFilename=this.download;}
  reset(){ for(const x of Object.values(this.elements||{})){x.value='';x.checked=false} }
}
const elements=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element(m[1])]));
const fields=['existing_id','user_id','employee_code','full_name','department','hourly_rate','active'];
elements['employee-form'].elements=Object.fromEntries(fields.map(f=>[f,new Element(f)]));
elements['punch-method'].value='manual';
const views=[...html.matchAll(/id="(view-[^"]+)"/g)].map(m=>elements[m[1]]);
const nav=[...html.matchAll(/data-view="([^"]+)"/g)].map(m=>{const n=new Element();n.dataset.view=m[1];return n});
const labels=[new Element(),new Element()], sidebar=new Element();
const events={};const storage=new Map();let exportedBlob,exportedFilename;
const captureURL={createObjectURL:blob=>{exportedBlob=blob;return "blob:payroll-test";},revokeObjectURL(){}};
const document={
  getElementById:id=>{assert.ok(elements[id],'Unknown id '+id);return elements[id]},
  querySelector:s=>sidebar,querySelectorAll:s=>s==='.view'?views:s==='[data-view]'?nav:s==='.clock-date'?labels:[],
  addEventListener:(name,fn)=>events[name]=fn,
  createElement:()=>new Element(),head:{append(){}}
};
const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,val)=>storage.set(key,val),removeItem:key=>storage.delete(key)};
const context={document,window:{TIMEWORKS_CONFIG:{},scrollTo(){},addEventListener(){}},localStorage,crypto:{randomUUID,subtle:webcrypto.subtle,getRandomValues:arr=>webcrypto.getRandomValues(arr)},navigator:{},setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,confirm:()=>true,Intl,Date,JSON,console,Blob,URL:captureURL,btoa,atob,TextEncoder,TextDecoder};
vm.createContext(context);vm.runInContext(source,context);
const flush=()=>new Promise(r=>setImmediate(r));
const el=id=>elements[id];
function clickNav(view){events.click({target:{closest:s=>s==='[data-go],[data-view]'?{dataset:{view}}:null}})}
async function main(){
  await flush();
  assert.match(el('welcome').textContent,/Alex/);assert.match(el('metrics').innerHTML,/Active employees/);
  clickNav('clock');
  await el('time-in').onclick();assert.match(el('punch-message').textContent,/Time in recorded/);assert.equal(el('time-in').disabled,true);
  let demo=JSON.parse(storage.get('timeworks-demo-v1'));
  const shift=demo.records.find(r=>r.user_id==='demo-admin'&&!r.time_out);assert.ok(shift);
  await el('time-out').onclick();assert.match(el('punch-message').textContent,/Time out recorded/);assert.equal(el('time-out').disabled,true);
  clickNav('records');
  el('record-search').value='Alex Reyes';el('record-status').value='pending';el('record-search').listeners.input();
  assert.match(el('records-table').innerHTML,new RegExp(shift.id));
  events.click({target:{closest:s=>s==='[data-review]'?{dataset:{id:shift.id,review:'approved'},disabled:false}:null}});
  await flush();
  demo=JSON.parse(storage.get('timeworks-demo-v1'));
  assert.equal(demo.records.find(r=>r.id===shift.id).status,'approved');
  clickNav('employees');el('add-employee').onclick();
  const f=el('employee-form').elements;f.employee_code.value='EMP-007';f.full_name.value='Logic Test';f.department.value='Operations';f.hourly_rate.value='90';f.active.checked=true;
  await el('employee-form').onsubmit({preventDefault(){},target:el('employee-form')});
  assert.match(el('employees-table').innerHTML,/Logic Test/);
  assert.match(el('payroll-table').innerHTML,/Draft gross pay/);
  await el('demo-switch').onclick();
  assert.equal(el('profile-name').textContent,'Mia Cruz');
  el('record-search').value='';el('record-status').value='';el('record-search').listeners.input();
  assert.doesNotMatch(el('records-table').innerHTML,/Alex Reyes/);
  assert.doesNotMatch(el('records-table').innerHTML,/data-review/);
  clickNav('employees');assert.equal(el('crumb').textContent,'Overview');
  clickNav('clock');assert.equal(el('time-in').disabled,true);
  await el('time-out').onclick();assert.match(el('punch-message').textContent,/Time out recorded/);
  const d=JSON.parse(storage.get('timeworks-demo-v1'));assert.equal(d.people.length,7);
  assert.ok(d.records.find(x=>x.user_id==='demo-staff'&&x.time_out));
  // Payroll CSV regression: completed approved/pending/rejected shifts plus an open shift.
  await el('demo-switch').onclick();
  const fixture=JSON.parse(storage.get('timeworks-demo-v1'));
  const testDate='2020-01-15';
  const makeShift=(id,inAt,outAt,status)=>({id,user_id:'demo-admin',time_in:testDate+'T'+inAt+':00+08:00',time_out:outAt?testDate+'T'+outAt+':00+08:00':null,status,hourly_rate:75,in_method:'manual',out_method:outAt?'manual':null});
  fixture.records.push(makeShift('test-approved','01:00','09:00','approved'),makeShift('test-pending','09:00','11:00','pending'),makeShift('test-rejected','11:00','12:00','rejected'),makeShift('test-open','12:00',null,'pending'));
  storage.set('timeworks-demo-v1',JSON.stringify(fixture));
  el('pay-from').value=testDate;el('pay-to').value=testDate;
  await el('refresh').onclick();
  assert.match(el('payroll-table').innerHTML,/11\.00 h/);
  assert.match(el('payroll-table').innerHTML,/8\.00 h/);
  el('export-payroll-summary').onclick();
  assert.equal(exportedFilename,'timeworks-draft-payroll.csv');
  const csv=await exportedBlob.text();
  const [header,adminRow]=csv.trim().split('\r\n');
  assert.match(header,/"Total Recorded Hours \(decimal\)","Approved Payroll Hours \(decimal\)","Approved Payroll Time \(h m s\)","Pending Review Hours \(decimal\)","Rejected Hours \(decimal\)","Draft Gross PHP"/);
  assert.equal(adminRow,'"EMP-001","Alex Reyes","Administration","2020-01-15","2020-01-15",3,1,1,11,8,"8h 00m 00s",2,1,600');
  el('export-payroll').onclick();
  assert.equal(exportedFilename,'timeworks-detailed-payroll.csv');
  const detail=(await exportedBlob.text()).trim().split('\r\n');
  assert.match(detail[0],/"Time In \(PHT\)","Time Out \(PHT\)","Worked Hours \(decimal\)"/);
  assert.equal(detail.length,5);
  const rowPrefix='"EMP-001","Alex Reyes","Administration","2020-01-15","2020-01-15","2020-01-15",';
  assert.equal(detail[1],rowPrefix+'"2020-01-15 01:00:00","2020-01-15 09:00:00",8,"8h 00m 00s","Approved",75,8,600');
  assert.equal(detail[2],rowPrefix+'"2020-01-15 09:00:00","2020-01-15 11:00:00",2,"2h 00m 00s","Pending review",75,0,0');
  assert.equal(detail[3],rowPrefix+'"2020-01-15 11:00:00","2020-01-15 12:00:00",1,"1h 00m 00s","Rejected",75,0,0');
  assert.equal(detail[4],rowPrefix+'"2020-01-15 12:00:00","","","","Clocked in",75,0,0');
  // UTC timestamps across midnight must display the correct Philippine day and be attributed to the time-in date.
  fixture.records.push({id:'overnight',user_id:'demo-staff',time_in:'2020-01-15T14:00:00Z',time_out:'2020-01-15T22:00:00Z',status:'approved',hourly_rate:85,in_method:'manual',out_method:'manual'});
  storage.set('timeworks-demo-v1',JSON.stringify(fixture));
  await el('refresh').onclick();
  el('export-payroll').onclick();
  const overnightCsv=await exportedBlob.text();
  assert.match(overnightCsv,/"2020-01-15 22:00:00","2020-01-16 06:00:00",8,"8h 00m 00s","Approved",85,8,680/);
  // Employee exports only their own rows, both detailed and summary.
  await el('demo-switch').onclick();el('export-payroll').onclick();
  const staffDetail=await exportedBlob.text();
  assert.match(staffDetail,/"EMP-002"/);assert.doesNotMatch(staffDetail,/"EMP-001"/);
  el('export-payroll-summary').onclick();
  const staffCsv=await exportedBlob.text();
  assert.match(staffCsv,/"EMP-002"/);assert.doesNotMatch(staffCsv,/"EMP-001"/);
  console.log('PASS: demo logic, payroll summary and shift-detail CSV, Philippine time-in/out including overnight shifts, blank open time-out, approval-based pay and employee export isolation.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
