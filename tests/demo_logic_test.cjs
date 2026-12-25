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
  showModal(){this.open=true} close(){this.open=false} click(){this.clicked=true}
  reset(){ for(const x of Object.values(this.elements||{})){x.value='';x.checked=false} }
}
const elements=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element(m[1])]));
const fields=['existing_id','user_id','employee_code','full_name','department','hourly_rate','active'];
elements['employee-form'].elements=Object.fromEntries(fields.map(f=>[f,new Element(f)]));
elements['punch-method'].value='manual';
const views=[...html.matchAll(/id="(view-[^"]+)"/g)].map(m=>elements[m[1]]);
const nav=[...html.matchAll(/data-view="([^"]+)"/g)].map(m=>{const n=new Element();n.dataset.view=m[1];return n});
const labels=[new Element(),new Element()], sidebar=new Element();
const events={};const storage=new Map();
const document={
  getElementById:id=>{assert.ok(elements[id],'Unknown id '+id);return elements[id]},
  querySelector:s=>sidebar,querySelectorAll:s=>s==='.view'?views:s==='[data-view]'?nav:s==='.clock-date'?labels:[],
  addEventListener:(name,fn)=>events[name]=fn,
  createElement:()=>new Element(),head:{append(){}}
};
const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,val)=>storage.set(key,val),removeItem:key=>storage.delete(key)};
const context={document,window:{TIMEWORKS_CONFIG:{},scrollTo(){},addEventListener(){}},localStorage,crypto:{randomUUID,subtle:webcrypto.subtle,getRandomValues:arr=>webcrypto.getRandomValues(arr)},navigator:{},setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,confirm:()=>true,Intl,Date,JSON,console,Blob,URL,btoa,atob,TextEncoder,TextDecoder};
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
  console.log('PASS: demo startup, server-independent punch logic, duplicate prevention in UI, approval, filtering, employee creation, payroll table, role isolation, and persistence.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
