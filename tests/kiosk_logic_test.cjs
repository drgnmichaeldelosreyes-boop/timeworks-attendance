const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),{webcrypto}=require('node:crypto');
const path=require('node:path'),root=path.join(__dirname,'../docs');
const html=fs.readFileSync(path.join(root,'kiosk.html'),'utf8'),source=fs.readFileSync(path.join(root,'kiosk.js'),'utf8');
class El{
 constructor(){this.value='';this.textContent='';this.disabled=false;this.listeners={};const classes=new Set();this.classList={toggle:(c,v)=>v?classes.add(c):classes.delete(c),add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c)};}
 addEventListener(k,f){this.listeners[k]=f;}focus(){} 
}
const els=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new El()]));
const el=id=>{assert.ok(els[id],id);return els[id];};
Object.assign(el('kiosk-video'),{readyState:2,videoWidth:640,videoHeight:480,play:async()=>{}});
const uri='https://fixture.supabase.co',storage=new Map(),events={},punches=[];
let authorizedHash='',active=true,openShift=null,signedIn=false,createdManagerSession=false,stopped=0,credential='',lastPhoto='';
const employee={id:'00000000-0000-0000-0000-000000000010',employee_code:'EMP-100',full_name:'Fixture Employee',shift_start:'08:30',shift_end:'17:30'};
const result=data=>({data,error:null}),error=message=>({data:null,error:{message}});
const sdk={createClient:(url,key,opts)=>{
 assert.equal(opts.auth.persistSession,false);
 return {auth:{signInWithPassword:async({email,password})=>{if(email!=='manager@example.test'||password!=='fixture')return error('Invalid manager login');signedIn=true;createdManagerSession=true;return result({});},signOut:async()=>{signedIn=false;return result(null);}},
  rpc:async(name,args={})=>{assert.equal(signedIn,true);if(name==='attendance_kiosk_status')return result({active:!!authorizedHash});if(name==='register_attendance_kiosk'){authorizedHash=args.p_token_hash;return result(true);}throw Error(name);}
 };
}};
const document={getElementById:el,addEventListener:(name,fn)=>events[name]=fn,head:{append:s=>queueMicrotask(s.onload)},createElement:tag=>tag==='canvas'?{getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,/9j/2Q=='}:new El()};
const window={TIMEWORKS_CONFIG:{SUPABASE_URL:uri,SUPABASE_PUBLIC_KEY:'sb_publishable_fixture'},supabase:sdk,addEventListener:(name,fn)=>events[name]=fn};
const hex=buf=>Buffer.from(buf).toString('hex');
const fetch=async(url,init)=>{
 assert.equal(url,uri+'/functions/v1/timeworks-accounts');assert.equal(init.headers.apikey,'sb_publishable_fixture');assert.equal(signedIn,false);
 const b=JSON.parse(init.body);credential=b.kiosk_token;const digest=hex(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(credential)));
 const response=(data,status=200)=>({ok:status===200,status,json:async()=>status===200?{data}:{error:data}});
 if(digest!==authorizedHash)return response('Kiosk is not authorized',401);
 if(b.action==='ping')return response(true);
 if(b.employee_code!==employee.employee_code||!active)return response('Employee ID not found or inactive',409);
 if(b.action==='lookup')return response({...employee,open_shift_id:openShift,time_in:openShift?'2026-12-25T00:30:00Z':null,time_out:null});
 assert.equal(b.action,'punch');assert.equal(b.employee_id,employee.id);assert.equal(b.open_shift_id,openShift);assert.ok(b.photo.startsWith('/9j/'));lastPhoto=b.photo;
 openShift=b.punch==='in'?'shift-1':null;punches.push(b.punch);
 return response({action:b.punch,recorded_at:'2026-12-25T00:30:00Z'});
};
const ctx=vm.createContext({window,document,navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){stopped++;}}],getVideoTracks:()=>[{readyState:'live'}]})}},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},crypto:webcrypto,TextEncoder,URL,fetch,confirm:()=>true,atob,clearTimeout(){},setTimeout:()=>1,setInterval:()=>1,console});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const submit=id=>el(id).listeners.submit({preventDefault(){}});
async function main(){
 vm.runInContext(source,ctx);await flush();
 assert.equal(el('kiosk-entry').classList.contains('hidden'),true);
 assert.equal(el('kiosk-setup').classList.contains('hidden'),false);
 el('kiosk-email').value='manager@example.test';el('kiosk-password').value='fixture';
 await submit('kiosk-setup-form');
 assert.equal(createdManagerSession,true);assert.equal(signedIn,false);assert.equal(el('kiosk-password').value,'');
 assert.equal(el('kiosk-entry').classList.contains('hidden'),false);
 assert.ok(/^[a-f0-9]{64}$/.test(storage.get('timeworks-kiosk-v1:'+uri)));
 assert.notEqual(credential,authorizedHash);
 el('kiosk-employee-id').value='wrong';await submit('kiosk-id-form');assert.match(el('kiosk-message').textContent,/not found/);
 el('kiosk-employee-id').value=employee.employee_code;await submit('kiosk-id-form');
 assert.equal(el('kiosk-name').textContent,employee.full_name);assert.equal(el('kiosk-in').disabled,true);
 await el('kiosk-camera-toggle').onclick();assert.equal(el('kiosk-in').disabled,false);assert.equal(el('kiosk-out').disabled,true);
 await el('kiosk-in').onclick();assert.equal(el('kiosk-entry').classList.contains('hidden'),false);assert.equal(el('kiosk-name').textContent,'');assert.equal(el('kiosk-employee-id').value,'');assert.equal(stopped,1);
 el('kiosk-employee-id').value=employee.employee_code;await submit('kiosk-id-form');await el('kiosk-camera-toggle').onclick();assert.equal(el('kiosk-in').disabled,true);assert.equal(el('kiosk-out').disabled,false);
 await el('kiosk-out').onclick();assert.deepEqual(punches,['in','out']);assert.ok(lastPhoto);assert.equal(stopped,2);
 active=false;el('kiosk-employee-id').value=employee.employee_code;await submit('kiosk-id-form');assert.match(el('kiosk-message').textContent,/inactive/);
 authorizedHash='replacement';el('kiosk-employee-id').value=employee.employee_code;await submit('kiosk-id-form');
 assert.equal(el('kiosk-entry').classList.contains('hidden'),true);assert.equal(el('kiosk-setup').classList.contains('hidden'),false);assert.equal(storage.has('timeworks-kiosk-v1:'+uri),false);
 console.log('PASS: shared-phone manager setup, hashed revocable credential, Employee ID only, invalid/inactive ID, camera snapshot Time In/Out, automatic cleanup and replacement revocation.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
