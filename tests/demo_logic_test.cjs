// Dependency-free DOM harness. Exercises the actual app.js demo handlers, not
// a second implementation. This is a logic test, not a real browser/layout test.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const {webcrypto,randomUUID} = require('node:crypto');
const source=fs.readFileSync(path.join(__dirname,'../docs/app.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../docs/index.html'),'utf8');
const schema=fs.readFileSync(path.join(__dirname,'../supabase/schema.sql'),'utf8');
const upgrade=fs.readFileSync(path.join(__dirname,'../supabase/cloud_face_enrollment_upgrade.sql'),'utf8');
const punchFunction=sql=>sql.match(/create (?:or replace )?function public\.record_punch_with_enrolled_photo\(p_action text,p_method text,p_photo_b64 text,p_enrollment_id uuid\)[\s\S]*?end; \$\$;/)[0].replace('create or replace function','create function');
assert.equal(punchFunction(schema),punchFunction(upgrade));
assert.match(punchFunction(schema),/p_method is distinct from 'local_face'/);
assert.match(punchFunction(schema),/auth\.uid\(\) is null/);
assert.match(punchFunction(schema),/insert into public\.attendance_snapshots/);
assert.match(schema,/alter table public\.attendance_snapshots enable row level security/);
assert.match(schema,/using \(\(select private\.is_admin\(\)\) and captured_at >= now\(\)-interval '7 days'\)/);
assert.match(upgrade,/drop function if exists public\.record_punch\(text,text\)/);
assert.match(upgrade,/drop function if exists public\.record_punch_with_photo\(text,text,text\)/);
assert.match(schema,/vault\.create_secret/);
assert.match(schema,/revoke all on vault\.secrets/);
assert.match(schema,/create (?:or replace )?function public\.reset_face_enrollment/);
assert.doesNotMatch(html,/id="clear-face"|id="settings-clear-face"/);
const shiftSql=fs.readFileSync(path.join(__dirname,'../supabase/shift_schedules_upgrade.sql'),'utf8');
const shiftBlock=sql=>sql.slice(sql.indexOf('-- Employee schedules and immutable schedule-at-Time-In snapshots.'),sql.includes('-- Persist department names')?sql.indexOf('-- Persist department names'):sql.indexOf('\ncommit;',sql.indexOf('-- Employee schedules and immutable schedule-at-Time-In snapshots.'))).trim();
assert.equal(shiftBlock(schema),shiftBlock(shiftSql));
assert.match(shiftSql,/create trigger capture_attendance_schedule before insert on public\.attendance/);
assert.match(shiftSql,/if auth\.uid\(\) is null or not private\.is_admin\(\) then/);
assert.match(shiftSql,/grant execute on function public\.create_employee_with_schedule/);
assert.doesNotMatch(shiftSql,/update public\.attendance set/);
const deptSql=fs.readFileSync(path.join(__dirname,'../supabase/department_settings_upgrade.sql'),'utf8');
const deptBlock=sql=>sql.slice(sql.indexOf('-- Persist department names'),sql.includes('-- Salary privacy:')?sql.indexOf('-- Salary privacy:'):sql.indexOf('\ncommit;',sql.indexOf('-- Persist department names'))).trim();
assert.equal(deptBlock(schema),deptBlock(deptSql));
assert.match(deptSql,/alter table private\.department_settings enable row level security/);
assert.match(deptSql,/revoke all on private\.department_settings from public,anon,authenticated/);
assert.match(deptSql,/auth\.uid\(\) is null or not private\.is_admin\(\)/);
assert.doesNotMatch(deptSql,/update public\.attendance/);
const salarySql=fs.readFileSync(path.join(__dirname,'../supabase/admin_payroll_only_upgrade.sql'),'utf8');
const salaryBlock=sql=>sql.slice(sql.indexOf('-- Salary privacy:'),sql.includes('-- Supervisors must approve')?sql.indexOf('-- Supervisors must approve'):sql.indexOf('\ncommit;',sql.indexOf('-- Salary privacy:'))).trim();
assert.equal(salaryBlock(schema),salaryBlock(salarySql));
assert.match(salarySql,/revoke select on public\.profiles,public\.attendance from public,anon,authenticated/);
assert.match(salarySql,/revoke select \(hourly_rate\) on public\.profiles/);
assert.match(salarySql,/revoke select \(hourly_rate\) on public\.attendance/);
assert.match(salarySql,/revoke all on function public\.record_punch_with_enrolled_photo\(text,text,text,uuid\)/);
assert.match(salarySql,/if auth\.uid\(\) is null or not private\.is_admin\(\) then/);
assert.match(salarySql,/returns boolean language sql security invoker/);
const supervision=fs.readFileSync(path.join(__dirname,'../supabase/supervised_face_enrollment_upgrade.sql'),'utf8');
const supervisionBlock=sql=>sql.slice(sql.indexOf('-- Supervisors must approve'),sql.includes('-- Device activation service')?sql.indexOf('-- Device activation service'):sql.indexOf('\ncommit;',sql.indexOf('-- Supervisors must approve'))).trim();
assert.equal(supervisionBlock(schema),supervisionBlock(supervision));
assert.match(supervision,/where user_id=p_user_id and enrollment_id=p_enrollment_id and approved_at is null/);
assert.match(supervision,/enrollment_id=p_enrollment_id and approved_at is not null/);
assert.match(supervision,/auth\.uid\(\) is null or not private\.is_admin\(\)/);
const activation=fs.readFileSync(path.join(__dirname,'../supabase/employee_activation_upgrade.sql'),'utf8');
assert.match(activation,/r.approved_at is not null and r.consumed_at is null/);
assert.match(activation,/revoke all on function public.request_employee_device.*from public,anon,authenticated/);
assert.match(activation,/grant execute on function public.request_employee_device.*to service_role/);
assert.doesNotMatch(html,/Supabase Auth user ID|Account UUID|id="setup-code"/);
assert.match(html,/id="nav-payroll" data-view="payroll" class="nav admin-only hidden"/);

assert.ok(html.indexOf('id="time-in"')>html.indexOf('id="camera"')&&html.indexOf('id="time-out"')<html.indexOf('class="panel punch-panel"'));

class Element {
  constructor(id=''){
    this.id=id;this.value='';this.innerHTML='';this.textContent='';this.disabled=false;this.checked=false;this.style={};this.dataset={}; this.listeners={};this.attributes={};this.inert=false;
    const set=new Set(); this.classList={toggle:(c,force)=>{if(force??!set.has(c))set.add(c);else set.delete(c);},add:c=>set.add(c),remove:c=>set.delete(c),contains:c=>set.has(c)};
    this.parentElement={classList:this.classList};
  }
  addEventListener(t,fn){this.listeners[t]=fn}
  setAttribute(n,v){this.attributes[n]=String(v)}
  removeAttribute(n){delete this.attributes[n]}
  focus(){this.focused=true}
  querySelector(){return new Element()}
  showModal(){this.open=true} close(){this.open=false} click(){this.clicked=true;if(this.download)exportedFilename=this.download;}
  reset(){ for(const x of Object.values(this.elements||{})){x.value='';x.checked=false} }
}
const elements=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element(m[1])]));
elements.app.classList.add('hidden');elements.login.classList.add('hidden');
const fields=['existing_id','employee_code','full_name','department','hourly_rate','active'];
elements['employee-form'].elements=Object.fromEntries(fields.map(f=>[f,new Element(f)]));
assert.doesNotMatch(html,/id="punch-method"|Manual — subject to review|id="face-passphrase"|id="demo-switch"/);
elements.camera.readyState=2;elements.camera.videoWidth=640;elements.camera.videoHeight=480;elements.camera.play=async()=>{};
const views=[...html.matchAll(/id="(view-[^"]+)"/g)].map(m=>elements[m[1]]);
const nav=[...html.matchAll(/data-view="([^"]+)"/g)].map(m=>{const n=new Element();n.dataset.view=m[1];return n});
const labels=[new Element(),new Element()], sidebar=new Element();
const events={};const storage=new Map();let exportedBlob,exportedFilename;
const captureURL={createObjectURL:blob=>{exportedBlob=blob;return "blob:payroll-test";},revokeObjectURL(){}};
const compactMedia={matches:false,listeners:{},addEventListener(name,fn){this.listeners[name]=fn}};
const document={
  body:new Element('body'),
  getElementById:id=>{assert.ok(elements[id],'Unknown id '+id);return elements[id]},
  querySelector:s=>sidebar,querySelectorAll:s=>s==='.view'?views:s==='[data-view]'?nav:s==='.clock-date'?labels:[],
  addEventListener:(name,fn)=>events[name]=fn,
  createElement:tag=>tag==='canvas'?{width:0,height:0,getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,/9j/2Q=='}:new Element(),head:{append(){}}
};
const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,val)=>storage.set(key,val),removeItem:key=>storage.delete(key)};
// Synthetic numeric vectors only: no real face images or templates in this test.
let observedVector=Array(128).fill(0.01), observedCount=1, staticFace=false;
function fixtureLandmarks(){
  const prompt=staticFace?'':elements['live-challenge'].textContent;
  const half=prompt.includes('Close both eyes')?.8:3.6;
  const yaw=prompt.includes('left side')?.27:prompt.includes('right side')?-.27:0;
  const positions=Array.from({length:68},()=>({x:0,y:0}));
  for(const [i,x] of [[36,92],[42,152]])[
    [x,65],[x+6,65-half],[x+18,65-half],[x+24,65],[x+18,65+half],[x+6,65+half]
  ].forEach(([x,y],j)=>positions[i+j]={x,y});
  positions[30]={x:134+yaw*60,y:90};
  return {positions};
}
const faceapi={
  nets:Object.fromEntries(['tinyFaceDetector','faceLandmark68Net','faceRecognitionNet'].map(name=>[name,{loadFromUri:async()=>{}}])),
  TinyFaceDetectorOptions:function(){},
  detectAllFaces:()=>({withFaceLandmarks:()=>({withFaceDescriptors:async()=>Array.from({length:observedCount},()=>({detection:{box:{x:80,y:60,width:120,height:120}},descriptor:observedVector,landmarks:fixtureLandmarks()}))})})
};
const navigator={mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){},addEventListener(){}}]})}};
// Simulate IndexedDB transaction completion while exercising actual WebCrypto.
const vaultRows=new Map();
const indexedDB={open(){
  const request={};
  setImmediate(()=>{
    request.result={objectStoreNames:{contains:()=>true},close(){},transaction(){
      const tx={objectStore(){
        function op(result){const req={result};setImmediate(()=>tx.oncomplete?.());return req;}
        return {get:key=>op(vaultRows.get(key)),put:(value,key)=>{vaultRows.set(key,value);return op(key);},add:(value,key)=>{if(vaultRows.has(key))throw Error('Duplicate enrollment');vaultRows.set(key,value);return op(key);},delete:key=>{vaultRows.delete(key);return op(undefined);}};
      }};return tx;
    }};
    request.onsuccess?.();
  });
  return request;
}};
const context={document,window:{TIMEWORKS_CONFIG:{},indexedDB,faceapi,matchMedia:()=>compactMedia,scrollTo(){},addEventListener(){}},localStorage,crypto:{randomUUID,subtle:webcrypto.subtle,getRandomValues:arr=>webcrypto.getRandomValues(arr)},navigator,faceapi,setTimeout:(fn,ms)=>ms===120?setImmediate(fn):0,clearTimeout(){},setInterval:()=>0,confirm:()=>true,Intl,Date,JSON,console,Blob,URL:captureURL,btoa,atob,TextEncoder,TextDecoder};
vm.createContext(context);vm.runInContext(source,context);
const flush=()=>new Promise(r=>setImmediate(r));
const el=id=>elements[id];
function clickNav(view){events.click({target:{closest:s=>s==='[data-go],[data-view]'?{dataset:{view}}:null}})}
async function employeeLogin(code='EMP-002'){
  el('employee-access').onclick();el('employee-id').value=code;
  await el('employee-login-form').listeners.submit({preventDefault(){}});
}
async function adminLogin(password='TimeWorksDemo!'){
  el('admin-access').onclick();el('auth-email').value='admin@timeworks.test';el('auth-password').value=password;
  await el('login-form').listeners.submit({preventDefault(){}});
}
async function switchEmployee(code='EMP-002'){await el('signout').onclick();await employeeLogin(code);}
async function switchAdmin(){await el('signout').onclick();await adminLogin();}
async function enableCamera(){el('face-consent').checked=true;el('face-consent').onchange();await el('camera-toggle').onclick();}
async function enrollSyntheticFace(pending=false){
  el('face-consent').checked=true;el('face-consent').onchange();
  await el('camera-toggle').onclick();
  await el('enroll').onclick();
  assert.match(el('face-status').textContent,pending?/Awaiting approval/:/Enrolled/);
  assert.equal(el('enroll').classList.contains('hidden'),true);assert.equal(el('enroll').disabled,true);
}
async function main(){
  await flush();
  assert.equal(el('app').classList.contains('hidden'),true);assert.equal(el('login').classList.contains('hidden'),false);
  await employeeLogin('UNKNOWN');assert.match(el('login-error').textContent,/does not match/);
  await employeeLogin('EMP-001');assert.match(el('login-error').textContent,/does not match/);
  await adminLogin('incorrect');assert.match(el('login-error').textContent,/Incorrect/);
  localStorage.setItem('timeworks-face-v1:demo:demo-admin','old-encrypted-template-fixture');
  await adminLogin();assert.equal(el('face-status').textContent,'Re-enrollment required');
  assert.match(el('welcome').textContent,/Alex/);assert.match(el('metrics').innerHTML,/Active employees/);
  assert.equal(el('present-panel').classList.contains('hidden'),false);
  assert.match(el('present-table').innerHTML,/Time In/);assert.match(el('present-table').innerHTML,/No photo|No employees/);
  // Responsive navigation: opened only on compact screens, background inert,
  // closes on Escape, navigation, backdrop click, and desktop resize.
  el('menu-toggle').onclick();assert.equal(el('sidebar').classList.contains('reveal'),false);
  compactMedia.matches=true;el('menu-toggle').onclick();
  assert.equal(el('sidebar').classList.contains('reveal'),true);
  assert.equal(el('menu-toggle').attributes['aria-expanded'],'true');
  assert.equal(el('main-content').inert,true);
  events.keydown({key:'Escape',preventDefault(){}});
  assert.equal(el('menu-toggle').attributes['aria-expanded'],'false');assert.equal(el('main-content').inert,false);
  el('menu-toggle').onclick();el('menu-backdrop').onclick();assert.equal(el('sidebar').classList.contains('reveal'),false);
  el('menu-toggle').onclick();el('menu-close').onclick();assert.equal(el('main-content').inert,false);
  el('menu-toggle').onclick();clickNav('records');assert.equal(el('sidebar').classList.contains('reveal'),false);assert.equal(el('main-content').inert,false);
  assert.match(el('records-table').innerHTML,/data-label="Time in"/);
  assert.match(el('records-table').innerHTML,/role="columnheader"/);
  el('menu-toggle').onclick();compactMedia.matches=false;compactMedia.listeners.change();assert.equal(el('main-content').inert,false);assert.equal(el('sidebar').classList.contains('reveal'),false);

  clickNav('clock');
  const countBefore=JSON.parse(storage.get('timeworks-demo-v1')).records.length;
  assert.equal(el('time-in').disabled,true);
  await el('time-in').onclick();assert.match(el('punch-message').textContent,/Enroll/);
  assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).records.length,countBefore);
  await enrollSyntheticFace();
  assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).photos.length,0);
  assert.equal(el('time-in').disabled,false);
  const savedEnrollment=vaultRows.get('timeworks-face-v2:demo:demo-admin');
  assert.ok(savedEnrollment);assert.equal(savedEnrollment.key.extractable,false);assert.ok(savedEnrollment.payload.byteLength>0);
  await el('enroll').onclick();assert.match(el('face-message').textContent,/already enrolled/i);assert.equal(vaultRows.get('timeworks-face-v2:demo:demo-admin'),savedEnrollment);
  assert.equal(storage.get('timeworks-face-v1:demo:demo-admin'),undefined);
  observedVector=Array(128).fill(0.5);await el('time-in').onclick();assert.match(el('punch-message').textContent,/did not match/);
  assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).records.length,countBefore);assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).photos.length,0);
  observedVector=Array(128).fill(0.01);observedCount=2;await el('time-in').onclick();assert.match(el('punch-message').textContent,/Exactly one face/);
  observedCount=1;staticFace=true;await el('time-in').onclick();assert.match(el('punch-message').textContent,/Live face check timed out/);assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).records.length,countBefore);
  staticFace=false;await el('time-in').onclick();assert.match(el('punch-message').textContent,/Time in recorded/);assert.equal(el('time-in').disabled,true);
  let demo=JSON.parse(storage.get('timeworks-demo-v1'));
  const shift=demo.records.find(r=>r.user_id==='demo-admin'&&!r.time_out);assert.ok(shift);assert.equal(shift.in_method,'local_face');assert.equal(shift.shift_start,'08:30');assert.equal(shift.shift_end,'17:30');assert.equal(shift.break_minutes,60);
  assert.equal(demo.photos.length,1);assert.equal(demo.photos[0].attendance_id,shift.id);assert.equal(demo.photos[0].punch,'in');
  assert.match(el('present-table').innerHTML,/data:image\/jpeg;base64,/);assert.match(el('present-table').innerHTML,/Alex Reyes/);
  assert.equal(el('time-out').disabled,false);
  observedVector=Array(128).fill(.5);await el('time-out').onclick();assert.match(el('punch-message').textContent,/did not match/);
  assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).records.find(r=>r.id===shift.id).time_out,null);assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).photos.length,1);
  observedVector=Array(128).fill(.01);await el('time-out').onclick();assert.match(el('punch-message').textContent,/Time out recorded/);assert.equal(el('time-out').disabled,true);
  assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).records.find(r=>r.id===shift.id).out_method,'local_face');
  assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).photos.filter(p=>p.attendance_id===shift.id).length,2);
  assert.match(el('present-table').innerHTML,/data-photo-kind="in"/);assert.match(el('present-table').innerHTML,/data-photo-kind="out"/);
  // Snapshot viewer is bound to the actual shift and is cleared on closing.
  clickNav('dashboard');events.click({target:{closest:s=>s==='[data-photo-id]'?{dataset:{photoId:shift.id,photoKind:'out'}}:null}});
  assert.equal(el('snapshot-dialog').open,true);assert.match(el('snapshot-caption').textContent,/Alex Reyes.*Time Out/);
  el('snapshot-close').onclick();assert.equal(el('snapshot-dialog').open,false);assert.equal(el('snapshot-image').attributes.src,undefined);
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
  await switchEmployee();
  assert.equal(el('profile-name').textContent,'Mia Cruz');
  assert.equal(el('face-status').textContent,'Not enrolled');
  assert.equal(el('present-panel').classList.contains('hidden'),true);assert.equal(el('present-table').innerHTML,'');
  events.click({target:{closest:s=>s==='[data-photo-id]'?{dataset:{photoId:shift.id,photoKind:'in'}}:null}});
  assert.equal(el('snapshot-dialog').open,false);
  el('record-search').value='';el('record-status').value='';el('record-search').listeners.input();
  assert.doesNotMatch(el('records-table').innerHTML,/Alex Reyes/);
  assert.doesNotMatch(el('records-table').innerHTML,/data-review/);
  clickNav('employees');assert.equal(el('crumb').textContent,'Overview');
  clickNav('clock');assert.equal(el('time-in').disabled,true);assert.equal(el('time-out').disabled,true);
  await enrollSyntheticFace(true);
  assert.equal(el('time-out').disabled,true);
  await el('time-out').onclick();assert.match(el('punch-message').textContent,/Awaiting administrator approval/);
  const pendingId=vaultRows.get('timeworks-face-v2:demo:demo-staff').enrollmentId;
  await switchAdmin();clickNav('employees');assert.match(el('employees-table').innerHTML,/Approve face/);
  events.click({target:{closest:s=>s==='[data-approve-face]'?{dataset:{approveFace:'demo-staff',enrollmentId:pendingId},disabled:false}:null}});
  for(let i=0;i<15;i++)await flush();
  assert.equal(vaultRows.get('timeworks-face-v2:demo:demo-staff').approved,true);
  await switchEmployee();clickNav('clock');await enableCamera();
  await el('time-out').onclick();assert.match(el('punch-message').textContent,/Time out recorded/);
  const d=JSON.parse(storage.get('timeworks-demo-v1'));assert.equal(d.people.length,7);
  assert.ok(d.records.find(x=>x.user_id==='demo-staff'&&x.time_out));
  // Payroll CSV regression: completed approved/pending/rejected shifts plus an open shift.
  await switchAdmin();
  assert.match(el('face-status').textContent,/Enrolled/);
  assert.equal(el('present-panel').classList.contains('hidden'),false);
  assert.match(el('present-table').innerHTML,/Mia Cruz/);assert.match(el('present-table').innerHTML,/data-photo-kind="out"/);
  const expired=JSON.parse(storage.get('timeworks-demo-v1'));
  expired.photos.push({attendance_id:shift.id,punch:'out',photo_b64:'/9j/2Q==',captured_at:'2000-01-01T00:00:00Z'});
  storage.set('timeworks-demo-v1',JSON.stringify(expired));await el('refresh').onclick();
  assert.ok(!JSON.parse(storage.get('timeworks-demo-v1')).photos.some(p=>p.captured_at==='2000-01-01T00:00:00Z'));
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
  // DTR uses the requested exact column order, with scheduled breaks and potential overtime.
  const dtrDate='2020-01-16';
  fixture.records.push({id:'dtr-example',user_id:'demo-admin',time_in:'2020-01-16T00:05:00Z',time_out:'2020-01-16T09:30:00Z',status:'approved',hourly_rate:75,in_method:'manual',out_method:'manual'},
    {id:'dtr-open',user_id:'demo-staff',time_in:'2020-01-16T00:10:00Z',time_out:null,status:'pending',hourly_rate:85,in_method:'manual'});
  storage.set('timeworks-demo-v1',JSON.stringify(fixture));
  await el('refresh').onclick();
  el('pay-from').value=dtrDate;el('pay-to').value=dtrDate;
  el('dtr-start').value='08:00';el('dtr-end').value='17:00';el('dtr-break').value='60';el('dtr-holidays').value=dtrDate;
  el('export-dtr').onclick();
  assert.equal(exportedFilename,'timeworks-dtr.csv');
  const dtr=(await exportedBlob.text()).trim().split('\r\n');
  assert.equal(dtr[0],'"Date","Emp ID","Name","Shift Start","Shift End","Time In","Time Out","Break (mins)","Worked Hours","Late (mins)","Overtime (hrs)","Remarks"');
  assert.equal(dtr[1],'"2020-01-16","EMP-001","Alex Reyes","08:00","17:00","08:05","17:30",60,8.42,5,0.5,"Holiday / OT"');
  assert.equal(dtr[2],'"2020-01-16","EMP-002","Mia Cruz","08:00","17:00","08:10","","","",10,"","Holiday / Missing time out"');
  // Invalid settings must not silently generate a misleading report.
  const previousBlob=exportedBlob;
  el('dtr-break').value='-1';el('export-dtr').onclick();assert.equal(exportedBlob,previousBlob);assert.match(el('toast').textContent,/break minutes/);
  el('dtr-break').value='60';el('dtr-holidays').value='2020-02-30';el('export-dtr').onclick();assert.equal(exportedBlob,previousBlob);assert.match(el('toast').textContent,/holiday dates/);
  // Overnight shifts keep their time-out date and calculate a seven-hour net shift.
  el('pay-from').value=testDate;el('pay-to').value=testDate;
  el('dtr-start').value='22:00';el('dtr-end').value='06:00';el('dtr-holidays').value='';
  el('export-dtr').onclick();
  const nightDtr=await exportedBlob.text();
  assert.match(nightDtr,/"2020-01-15","EMP-002","Mia Cruz","22:00","2020-01-16 06:00","22:00","2020-01-16 06:00",60,7,0,0,"Regular"/);
  // Set a department-wide schedule, then individually edit an employee.
  clickNav('settings');assert.match(el('shift-department').innerHTML,/Warehouse/);
  el('shift-department').value='Warehouse';el('shift-department').onchange();el('shift-preset').value='warehouse';el('shift-preset').onchange();
  assert.equal(el('shift-start').value,'07:30');assert.equal(el('shift-end').value,'16:30');
  el('shift-start').value='10:00';el('shift-end').value='10:00';
  await el('department-shift-form').onsubmit({preventDefault(){}});
  assert.match(el('shift-error').textContent,/valid start and end/);
  el('shift-preset').onchange();
  await el('department-shift-form').onsubmit({preventDefault(){}});
  let updated=JSON.parse(storage.get('timeworks-demo-v1'));
  assert.ok(updated.people.filter(p=>p.department==='Warehouse').every(p=>p.shift_start==='07:30'&&p.shift_end==='16:30'));
  assert.equal(updated.people.find(p=>p.id==='demo-admin').shift_start,'08:30');
  clickNav('employees');assert.match(el('employees-table').innerHTML,/07:30–16:30/);

  events.click({target:{closest:s=>s==='[data-edit]'?{dataset:{edit:'demo-admin'}}:null}});
  assert.equal(el('employee-shift-preset').value,'office');
  el('employee-shift-start').value='09:00';el('employee-shift-end').value='18:00';el('employee-shift-start').oninput();
  assert.equal(el('employee-shift-preset').value,'custom');
  await el('employee-form').onsubmit({preventDefault(){},target:el('employee-form')});
  updated=JSON.parse(storage.get('timeworks-demo-v1'));
  assert.equal(updated.people.find(p=>p.id==='demo-admin').shift_start,'09:00');
  assert.equal(updated.records.find(r=>r.id===shift.id).shift_start,'08:30');
  // Create an empty custom department, reload, rename it, and use its saved hours in the employee editor.
  clickNav('settings');assert.match(el('shift-department').innerHTML,/Custom department/);
  el('shift-department').value='__new_department__';el('shift-department').onchange();
  assert.equal(el('shift-name-label').classList.contains('hidden'),false);
  el('shift-department-name').value='Live Sellers';el('shift-start').value='10:00';el('shift-end').value='19:00';el('shift-break').value='45';
  await el('department-shift-form').onsubmit({preventDefault(){}});
  assert.equal(el('shift-department').value,'Live Sellers');
  await el('refresh').onclick();
  assert.match(el('shift-department').innerHTML,/Live Sellers/);
  assert.equal(el('shift-start').value,'10:00');
  assert.equal(el('shift-break').value,'45');
  el('shift-department-name').value='Warehouse';await el('department-shift-form').onsubmit({preventDefault(){}});
  assert.match(el('shift-error').textContent,/already exists/);
  el('shift-department-name').value='Live Commerce';await el('department-shift-form').onsubmit({preventDefault(){}});
  assert.equal(el('shift-department').value,'Live Commerce');assert.doesNotMatch(el('shift-department').innerHTML,/Live Sellers/);
  clickNav('employees');el('add-employee').onclick();assert.match(el('department-suggestions').innerHTML,/Live Commerce/);
  const deptForm=el('employee-form').elements;deptForm.department.value='Live Commerce';el('employee-department').onchange();
  assert.equal(el('employee-shift-start').value,'10:00');assert.equal(el('employee-shift-end').value,'19:00');assert.equal(el('employee-shift-break').value,'45');el('close-dialog').onclick();
  // Rename an existing group without modifying assigned shifts.
  clickNav('settings');el('shift-department').value='Warehouse';el('shift-department').onchange();
  el('shift-department-name').value='Warehouse Staff';el('shift-start').value='09:00';el('shift-end').value='18:00';el('shift-apply-members').checked=false;
  await el('department-shift-form').onsubmit({preventDefault(){}});
  updated=JSON.parse(storage.get('timeworks-demo-v1'));
  assert.ok(updated.people.filter(p=>p.id==='demo-3'||p.id==='demo-5').every(p=>p.department==='Warehouse Staff'&&p.shift_start==='07:30'));
  assert.equal(updated.departments.find(d=>d.name==='Warehouse Staff').shift_start,'09:00');
  assert.equal(updated.records.find(r=>r.id===shift.id).shift_start,'08:30');
  // Different assigned schedules for same actual clocking times, regardless of later profile edits.
  const multiDate='2020-01-17',sameIn=multiDate+'T08:35:00+08:00',sameOut=multiDate+'T17:45:00+08:00';
  updated.records.push(
    {id:'office-saved',user_id:'demo-admin',time_in:sameIn,time_out:sameOut,status:'approved',hourly_rate:75,shift_start:'08:30:00',shift_end:'17:30:00',break_minutes:60},
    {id:'warehouse-saved',user_id:'demo-3',time_in:sameIn,time_out:sameOut,status:'approved',hourly_rate:75,shift_start:'07:30',shift_end:'16:30',break_minutes:60},
    {id:'legacy-shift',user_id:'demo-staff',time_in:sameIn,time_out:sameOut,status:'approved',hourly_rate:75}
  );
  storage.set('timeworks-demo-v1',JSON.stringify(updated));await el('refresh').onclick();
  el('pay-from').value=multiDate;el('pay-to').value=multiDate;el('dtr-current-schedule').checked=true;
  el('export-dtr').onclick();const multiDtr=await exportedBlob.text();
  assert.match(multiDtr,/"EMP-001","Alex Reyes","08:30","17:30","08:35","17:45",60,8\.17,5,0\.25,"OT"/);
  assert.match(multiDtr,/"EMP-003","Daniel Tan","07:30","16:30","08:35","17:45",60,8\.17,65,1\.25,"OT"/);
  assert.match(multiDtr,/"EMP-002","Mia Cruz","08:30","17:30","08:35","17:45",60,8\.17,5,0\.25,"Schedule assumed \/ OT"/);
  // Employee can see personal attendance, but payroll controls, calculations and CSVs are administrator-only.
  await switchEmployee();
  assert.equal(el('shift-settings-panel').classList.contains('hidden'),true);
  assert.equal(el('nav-payroll').classList.contains('hidden'),true);
  assert.equal(el('currency-setting').classList.contains('hidden'),true);
  assert.doesNotMatch(el('metrics').innerHTML,/Hourly rate|₱|salary|payroll/i);
  assert.doesNotMatch(el('dashboard-intro').textContent,/payroll|salary/i);
  assert.equal(el('payroll-metrics').innerHTML,'');assert.equal(el('payroll-table').innerHTML,'');
  assert.equal(el('view-payroll').inert,true);
  clickNav('payroll');assert.equal(el('crumb').textContent,'Overview');assert.equal(el('view-payroll').classList.contains('hidden'),true);
  await el('department-shift-form').onsubmit({preventDefault(){}});
  assert.equal(JSON.parse(storage.get('timeworks-demo-v1')).people.find(p=>p.id==='demo-admin').shift_start,'09:00');
  const priorExport=exportedBlob;
  for(const id of ['export-payroll','export-payroll-summary','export-dtr'])el(id).onclick();
  assert.equal(exportedBlob,priorExport);
  el('pay-from').listeners.input();assert.equal(el('payroll-table').innerHTML,'');
  clickNav('records');el('export-attendance').onclick();
  assert.equal(exportedFilename,'timeworks-attendance.csv');const employeeAttendance=await exportedBlob.text();
  assert.match(employeeAttendance,/"EMP-002"/);assert.doesNotMatch(employeeAttendance,/"EMP-001"|Hourly Rate|Gross PHP|Salary/i);
  await switchAdmin();assert.equal(el('nav-payroll').classList.contains('hidden'),false);
  clickNav('payroll');assert.equal(el('crumb').textContent,'Payroll');assert.match(el('payroll-table').innerHTML,/Draft gross pay/);
  el('export-payroll').onclick();assert.equal(exportedFilename,'timeworks-detailed-payroll.csv');
  console.log('PASS: employee ID/demo admin login, account-specific encrypted enrollment without passphrase, present today administrator snapshots, role isolation, expiry, supervised enrollment, randomized motion challenge (synthetic model), rejected static frames, rejected unverified/mismatched punches, responsive menu and accessible table markup, demo logic, payroll summary and shift-detail CSV, Philippine time-in/out including overnight shifts, blank open time-out, approval-based pay, administrator-only payroll and employee attendance export isolation, DTR exact columns, custom departments, duplicate prevention, rename and schedule preservation, department and individual schedules, schedule-at-Time-In preservation, mixed-schedule DTR, break deductions, lateness, overtime, holiday remarks, and invalid settings.');
}
// Cloud authentication contract test with a synthetic Supabase client; no live service or
// real accounts are accessed. ID alone must never authenticate an unregistered cloud device.
async function cloudLoginContract(){
  const accounts=[
    {id:'cloud-staff',employee_code:'EMP-101',full_name:'Cloud Employee',department:'Operations',hourly_rate:100,active:true,role:'employee',shift_start:'08:30:00',shift_end:'17:30:00',break_minutes:60,email:'staff@example.test',password:'sample-staff-password'},
    {id:'cloud-admin',employee_code:'EMP-900',full_name:'Cloud Administrator',department:'Office',hourly_rate:100,active:true,role:'admin',shift_start:'08:30:00',shift_end:'17:30:00',break_minutes:60,email:'admin@example.test',password:'sample-admin-password'}
  ];
  let signedIn=null,onAuth=()=>{},verifiedToken=null;
  const requests=new Map();
  const cloudVault=new Map(),cloudDepartments=new Map();
  const result=data=>({data,error:null});
  const client={
    auth:{
      getSession:async()=>result({session:signedIn?{user:{id:signedIn.id}}:null}),
      getUser:async()=>result({user:signedIn?{id:signedIn.id}:null}),
      onAuthStateChange:fn=>{onAuth=fn;},
      verifyOtp:async({token_hash,type})=>{
        assert.equal(type,'email');if(!verifiedToken||token_hash!==verifiedToken.token)return {error:{message:'Invalid token'},data:null};
        signedIn=verifiedToken.account;verifiedToken=null;return result({user:{id:signedIn.id}});
      },
      signInWithPassword:async({email,password})=>{
        const account=accounts.find(a=>a.email===email&&a.password===password);
        if(!account)return {error:{message:'Invalid credentials'},data:null};
        signedIn=account;return result({user:{id:account.id}});
      },
      signOut:async()=>{signedIn=null;onAuth('SIGNED_OUT',null);return result(null);}
    },
    functions:{invoke:async(name,{body})=>{
      assert.equal(name,'timeworks-accounts');const fail=message=>({error:{message},data:null});
      if(body.action==='request'){
        const p=accounts.find(a=>a.employee_code===body.employee_code&&a.role==='employee'&&a.active);
        if(p)requests.set(body.request_id,{...body,account:p,approved:false,consumed:false,created_at:new Date().toISOString()});
        return result({pending:true});
      }
      if(body.action==='check'){
        const r=requests.get(body.request_id);
        if(!r||r.secret!==undefined||r.device_secret!==body.device_secret||!r.approved||r.consumed)return result({pending:true});
        r.consumed=true;verifiedToken={account:r.account,token:randomUUID()};return result({token_hash:verifiedToken.token});
      }
      if(signedIn?.role!=='admin')return fail('Administrator required');
      if(body.action==='create'){
        const p=body.employee;if(accounts.some(a=>a.employee_code===p.employee_code))return fail('Employee ID is already in use');
        accounts.push({...p,id:randomUUID(),role:'employee'});return result({created:true});
      }
      if(body.action==='list')return result({requests:[...requests.values()].filter(r=>!r.approved).map(r=>({request_id:r.request_id,employee_code:r.account.employee_code,full_name:r.account.full_name,created_at:r.created_at}))});
      if(body.action==='approve'){const r=requests.get(body.request_id);if(!r||r.approved)return fail('Already handled');r.approved=true;return result({approved:true});}
      return fail('Unknown operation');
    }},
    rpc:async(name,args={})=>{
      const fail=message=>({data:null,error:{message}});
      if(!signedIn)return fail('Authentication required');
      const current=cloudVault.get(signedIn.id);
      if(name==='face_enrollment_status')return result(current?{enrollment_id:current.enrollment_id,approved:current.approved}:null);
      if(name==='enroll_face_once'){
        if(current)return fail('Already enrolled');
        const row={user_id:signedIn.id,enrollment_id:randomUUID(),template:args.p_template,approved:signedIn.role==='admin'};
        cloudVault.set(signedIn.id,row);return result({enrollment_id:row.enrollment_id});
      }
      if(name==='get_my_face_template')return result(current?.approved?current:null);
      if(name==='admin_payroll_profiles'||name==='admin_payroll_attendance'){
        if(signedIn.role!=='admin')return fail('Administrator required');
        return result(name==='admin_payroll_profiles'&&args.p_offset===0?accounts:[]);
      }
      if(name==='record_attendance_punch')return current?.approved?result(true):fail('Awaiting administrator approval');
      if(name==='list_department_settings')return signedIn.role==='admin'?result([...cloudDepartments.values()]):fail('Administrator required');
      if(name==='save_department_settings'){
        if(signedIn.role!=='admin')return fail('Administrator required');
        const names=[...accounts.map(p=>p.department),...cloudDepartments.keys()];
        if(names.some(n=>n!==args.p_previous&&n.toLowerCase()===args.p_name.toLowerCase()))return fail('Department name already exists');
        const targets=args.p_previous?accounts.filter(p=>p.department===args.p_previous):[];
        let count=0;
        for(const p of targets){p.department=args.p_name;if(p.active&&args.p_apply){Object.assign(p,{shift_start:args.p_start,shift_end:args.p_end,break_minutes:args.p_break});count++;}}
        cloudDepartments.delete(args.p_previous);
        cloudDepartments.set(args.p_name,{name:args.p_name,shift_start:args.p_start,shift_end:args.p_end,break_minutes:args.p_break});
        return result(count);
      }
      if(name==='update_employee_with_schedule'){
        if(signedIn.role!=='admin')return fail('Administrator required');
        const p=accounts.find(x=>x.id===args.p_id);if(!p)return fail('Employee not found');
        Object.assign(p,{employee_code:args.p_code,full_name:args.p_name,department:args.p_department,hourly_rate:args.p_rate,active:args.p_active,shift_start:args.p_start,shift_end:args.p_end,break_minutes:args.p_break});return result(p);
      }

      if(name==='list_face_enrollments')return signedIn.role==='admin'?result([...cloudVault.values()].map(({user_id,enrollment_id,approved})=>({user_id,enrollment_id,approved}))):fail('Administrator required');
      if(name==='approve_face_enrollment'){
        if(signedIn.role!=='admin')return fail('Administrator required');
        const row=cloudVault.get(args.p_user_id);if(!row||row.enrollment_id!==args.p_enrollment_id||row.approved)return fail('Enrollment changed');
        row.approved=true;return result(true);
      }
      if(name==='reset_face_enrollment'){
        if(signedIn.role!=='admin')return fail('Administrator required');
        if(cloudVault.get(args.p_user_id)?.enrollment_id!==args.p_enrollment_id)return fail('Enrollment changed');
        cloudVault.delete(args.p_user_id);return result(null);
      }
      return fail('Unexpected RPC '+name);
    },
    from:name=>{
      let fields='';
      const safe=p=>Object.fromEntries(Object.entries(p).filter(([key])=>fields.split(',').includes(key)));
      const q={select(columns){fields=columns;assert.doesNotMatch(columns,/hourly_rate|\*/);return q;},eq(){return q;},order(){return q;},maybeSingle:async()=>result(signedIn?safe(signedIn):null),
        range:async()=>result(name==='profiles'?(signedIn?.role==='admin'?accounts.map(safe):[safe(signedIn)]):[]),in:async()=>result([])};
      return q;
    }
  };
  document.head.append=tag=>setImmediate(()=>tag.onload?.());
  context.window.TIMEWORKS_CONFIG={SUPABASE_URL:'https://timeworks-test.invalid',SUPABASE_PUBLIC_KEY:'sb_publishable_test_fixture'};
  context.window.supabase={createClient:()=>client};
  el('app').classList.add('hidden');el('login').classList.add('hidden');
  vm.runInContext(source,context);await flush();await flush();
  await employeeLogin('EMP-101');
  assert.equal(el('app').classList.contains('hidden'),true);
  assert.match(el('login-title').textContent,/Activate/);
  assert.equal(el('login-form').classList.contains('hidden'),true);
  const requestId=el('device-reference').textContent;
  assert.ok(requests.has(requestId));
  await el('activation-form').listeners.submit({preventDefault(){}});
  assert.equal(signedIn,null);assert.match(el('login-error').textContent,/Not approved/);
  assert.match((await client.functions.invoke('timeworks-accounts',{body:{action:'approve',request_id:requestId}})).error.message,/Administrator required/);
  // Approval is made on a separate admin session/device.
  signedIn=accounts[1];assert.equal((await client.functions.invoke('timeworks-accounts',{body:{action:'approve',request_id:requestId}})).data.approved,true);signedIn=null;
  await el('activation-form').listeners.submit({preventDefault(){}});
  assert.equal(el('app').classList.contains('hidden'),false);
  assert.equal(el('profile-name').textContent,'Cloud Employee');
  assert.equal(el('nav-payroll').classList.contains('hidden'),true);
  assert.doesNotMatch(el('metrics').innerHTML,/Hourly rate|₱|salary/i);
  assert.match((await client.rpc('admin_payroll_profiles',{p_offset:0})).error.message,/Administrator required/);
  assert.equal(el('present-panel').classList.contains('hidden'),true);
  clickNav('clock');await enrollSyntheticFace(true);
  assert.equal(cloudVault.get('cloud-staff').template.length,128);
  assert.equal(el('time-in').disabled,true);
  assert.equal((await client.rpc('get_my_face_template',{})).data,null);
  assert.match((await client.rpc('record_attendance_punch',{})).error.message,/Awaiting administrator/);
  assert.match((await client.rpc('approve_face_enrollment',{p_user_id:'cloud-staff',p_enrollment_id:cloudVault.get('cloud-staff').enrollment_id})).error.message,/Administrator required/);
  assert.ok(![...vaultRows.keys()].some(k=>k.includes('cloud-staff')));
  await el('signout').onclick();assert.equal(signedIn,null);
  assert.equal((await client.functions.invoke('timeworks-accounts',{body:{action:'check',request_id:requestId,device_secret:requests.get(requestId).device_secret}})).data.pending,true);
  // A persisted but separately authenticated staff session can reopen only its own ID.
  signedIn=accounts[0];
  await employeeLogin('EMP-900');assert.equal(el('app').classList.contains('hidden'),true);assert.match(el('login-error').textContent,/does not match/);
  await employeeLogin('EMP-101');assert.equal(el('app').classList.contains('hidden'),false);assert.equal(el('profile-name').textContent,'Cloud Employee');
  assert.equal(el('enroll').classList.contains('hidden'),true);
  await el('signout').onclick();
  el('admin-access').onclick();el('auth-email').value='staff@example.test';el('auth-password').value='sample-staff-password';
  await el('login-form').listeners.submit({preventDefault(){}});
  assert.equal(el('app').classList.contains('hidden'),true);assert.match(el('login-error').textContent,/Administrator account required/);
  el('admin-access').onclick();el('auth-email').value='admin@example.test';el('auth-password').value='sample-admin-password';
  await el('login-form').listeners.submit({preventDefault(){}});
  assert.equal(el('app').classList.contains('hidden'),false);assert.equal(el('profile-name').textContent,'Cloud Administrator');
  assert.equal(el('nav-payroll').classList.contains('hidden'),false);assert.match(el('employees-table').innerHTML,/₱100\.00/);
  clickNav('settings');el('shift-department').value='Operations';el('shift-department').onchange();el('shift-preset').value='warehouse';el('shift-preset').onchange();
  await el('department-shift-form').onsubmit({preventDefault(){}});
  assert.equal(accounts[0].shift_start,'07:30');assert.equal(accounts[0].shift_end,'16:30');
  assert.equal(accounts[1].shift_start,'08:30:00');
  el('shift-department').value='__new_department__';el('shift-department').onchange();el('shift-department-name').value='Cloud Sales';
  await el('department-shift-form').onsubmit({preventDefault(){}});
  assert.ok(cloudDepartments.has('Cloud Sales'));assert.match(el('shift-department').innerHTML,/Cloud Sales/);
  clickNav('employees');assert.match(el('employees-table').innerHTML,/07:30–16:30/);
  el('add-employee').onclick();
  const f=el('employee-form').elements;
  f.employee_code.value='EMP-102';f.full_name.value='New Fixture';f.department.value='Office';f.hourly_rate.value='90';f.active.checked=true;
  await el('employee-form').onsubmit({preventDefault(){},target:el('employee-form')});
  assert.equal(accounts.find(a=>a.employee_code==='EMP-102')?.role,'employee');
  const newId=randomUUID();await client.functions.invoke('timeworks-accounts',{body:{action:'request',employee_code:'EMP-102',request_id:newId,device_secret:'0'.repeat(64)}});
  await el('device-requests').onclick();assert.match(el('device-request-list').innerHTML,/EMP-102/);
  events.click({target:{closest:s=>s==='[data-device-approve]'?{dataset:{deviceApprove:newId},disabled:false}:null}});
  await flush();await flush();await flush();assert.equal(requests.get(newId).approved,true);el('close-activation').onclick();
  events.click({target:{closest:s=>s==='[data-edit]'?{dataset:{edit:'cloud-staff'}}:null}});
  el('employee-shift-preset').value='office';el('employee-shift-preset').onchange();
  await el('employee-form').onsubmit({preventDefault(){},target:el('employee-form')});
  assert.equal(accounts[0].shift_start,'08:30');assert.equal(accounts[0].shift_end,'17:30');
  assert.match(el('employees-table').innerHTML,/Reset face/);
  const id=cloudVault.get('cloud-staff').enrollment_id;
  events.click({target:{closest:s=>s==='[data-approve-face]'?{dataset:{approveFace:'cloud-staff',enrollmentId:id},disabled:false}:null}});
  for(let i=0;i<10;i++)await flush();assert.equal(cloudVault.get('cloud-staff').approved,true);
  events.click({target:{closest:s=>s==='[data-reset-face]'?{dataset:{resetFace:'cloud-staff',enrollmentId:id},disabled:false}:null}});
  for(let i=0;i<8;i++)await flush();
  assert.equal(cloudVault.has('cloud-staff'),false);
  await el('signout').onclick();signedIn=accounts[0];await employeeLogin('EMP-101');
  assert.equal(el('enroll').classList.contains('hidden'),false);
  console.log('PASS: cloud department and shift schedule RPC contract, locked cloud enrollment, cross-device account reuse, administrator-only approval and reset, mocked cloud login, administrator account creation, device approval, ID bound to authenticated employee, role isolation and separate admin credentials.');
}
main().then(cloudLoginContract).catch(e=>{console.error(e);process.exitCode=1});
