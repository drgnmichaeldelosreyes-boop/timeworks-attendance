'use strict';
(() => {
  const $=id=>document.getElementById(id),cfg=window.TIMEWORKS_CONFIG||{};
  const base=String(cfg.SUPABASE_URL||''),key=String(cfg.SUPABASE_PUBLIC_KEY||'');
  const cloud=/^https:\/\//.test(base)&&!!key&&!key.startsWith('YOUR_');
  const storageKey='timeworks-kiosk-v1:'+base,legacyAuthKey='sb-'+(cloud?new URL(base).hostname.split('.')[0]:'')+'-auth-token';
  let token='',employee=null,stream=null,busy=false,generation=0,timeout=null,sdk=null,ready=false;
  const validKey=()=>{try{return key.startsWith('sb_publishable_')||JSON.parse(atob(key.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).role==='anon';}catch{return false;}};
  const format=(value,opts)=>new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',...opts}).format(new Date(value));
  const stamp=value=>value?format(value,{hour:'numeric',minute:'2-digit',hour12:true,month:'short',day:'numeric'}):'—';
  const tick=()=>{$('kiosk-clock').textContent=format(Date.now(),{hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true});$('kiosk-date').textContent=format(Date.now(),{weekday:'long',month:'long',day:'numeric',year:'numeric'});};
  function message(text='',bad=false){const n=$('kiosk-message');n.textContent=text;n.className=text?'notice'+(bad?' bad':''):'notice hidden';}
  function mode(name){for(const id of ['loading','setup','entry','punch'])$('kiosk-'+id).classList.toggle('hidden',id!==name);}
  function setBusy(value){busy=value;for(const id of ['kiosk-register','kiosk-continue','kiosk-camera-toggle','kiosk-cancel'])$(id).disabled=value;renderButtons();}
  function renderButtons(){
    const video=$('kiosk-video'),can=!!employee&&!!stream&&video.readyState>=2&&video.videoWidth>0&&stream.getVideoTracks().some(t=>t.readyState==='live')&&!busy;
    $('kiosk-in').disabled=!can||!!employee?.open_shift_id;
    $('kiosk-out').disabled=!can||!employee?.open_shift_id;
  }
  function stopCamera(){if(stream)stream.getTracks().forEach(t=>t.stop());stream=null;$('kiosk-video').srcObject=null;$('kiosk-camera-frame').classList.remove('on');$('kiosk-camera-placeholder').classList.remove('hidden');$('kiosk-camera-toggle').textContent='Enable camera';renderButtons();}
  function clearEmployee(){generation++;clearTimeout(timeout);employee=null;stopCamera();$('kiosk-name').textContent='';$('kiosk-person-code').textContent='';$('kiosk-time-in').textContent='—';$('kiosk-time-out').textContent='—';$('kiosk-employee-id').value='';}
  function home(text='',bad=false){clearEmployee();mode(token?'entry':'setup');message(text,bad);if(token)$('kiosk-employee-id').focus();}
  function forget(){token='';ready=false;try{localStorage.removeItem(storageKey);}catch{}$('kiosk-connection').textContent='Not registered';$('kiosk-connection').className='pill neutral';home();}
  function showRegistered(){ready=true;$('kiosk-connection').textContent='Phone registered';$('kiosk-connection').className='pill approved';home();}
  async function api(action,extra={}){
    if(!token)throw Error('This phone is not registered.');
    const headers={'Content-Type':'application/json','apikey':key};
    if(!key.startsWith('sb_publishable_'))headers.Authorization='Bearer '+key;
    const res=await fetch(base.replace(/\/$/,'')+'/functions/v1/timeworks-accounts',{method:'POST',headers,body:JSON.stringify({action,kiosk_token:token,...extra}),cache:'no-store'});
    let result;try{result=await res.json();}catch{throw Error('Kiosk service unavailable. Please try again.');}
    if(!res.ok||result.error){if(res.status===401){forget();}throw Error(result.error||'Kiosk service unavailable.');}
    return result.data;
  }
  function loadSDK(){
    if(!sdk)sdk=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/dist/umd/supabase.js';s.onload=()=>resolve(window.supabase);s.onerror=()=>{sdk=null;reject(Error('Manager sign-in service could not load. Check your connection.'));};document.head.append(s);});
    return sdk;
  }
  const requireData=r=>{if(r.error)throw Error(r.error.message);return r.data;};
  const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  $('kiosk-setup-form').addEventListener('submit',async e=>{
    e.preventDefault();if(busy||!cloud||!validKey())return;
    setBusy(true);message();let client=null;
    try{
      // Browser storage must be writable before replacing an existing kiosk.
      localStorage.setItem(storageKey+':probe','1');localStorage.removeItem(storageKey+':probe');
      const supabase=await loadSDK();
      client=supabase.createClient(base,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false,storageKey:'timeworks-kiosk-manager-ephemeral'}});
      requireData(await client.auth.signInWithPassword({email:$('kiosk-email').value.trim(),password:$('kiosk-password').value}));
      $('kiosk-password').value='';
      const status=requireData(await client.rpc('attendance_kiosk_status'));
      if(status?.active&&!confirm('A kiosk is already registered. Replace it with this phone? The previous phone will stop accepting attendance.'))return;
      const next=hex(crypto.getRandomValues(new Uint8Array(32)));
      const hash=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(next))));
      if(requireData(await client.rpc('register_attendance_kiosk',{p_token_hash:hash}))!==true)throw Error('Phone registration failed.');
      try{localStorage.setItem(storageKey,next);token=next;}catch{await client.rpc('revoke_attendance_kiosk');throw Error('Phone could not store its kiosk credential. Enable browser storage and try again.');}
      // Discard the short-lived manager session before opening employee access.
      await client.auth.signOut({scope:'local'});client=null;
      $('kiosk-email').value='';
      await api('ping');showRegistered();message('Kiosk ready. Employees can enter their ID.');
    }catch(err){message(err.message,true);}
    finally{if(client){try{await client.auth.signOut({scope:'local'});}catch{}}$('kiosk-password').value='';setBusy(false);}
  });
  function armTimeout(){clearTimeout(timeout);timeout=setTimeout(()=>{if(!busy)home('Session cleared. Enter your Employee ID again.');else armTimeout();},60000);}
  function showEmployee(data){
    employee=data;mode('punch');
    $('kiosk-name').textContent=data.full_name;$('kiosk-person-code').textContent=data.employee_code;
    $('kiosk-shift-state').textContent=data.open_shift_id?'Clocked in':'Clocked out';$('kiosk-shift-state').className='pill '+(data.open_shift_id?'open':'neutral');
    $('kiosk-assigned-shift').textContent=String(data.shift_start).slice(0,5)+' – '+String(data.shift_end).slice(0,5);
    $('kiosk-time-in').textContent=stamp(data.time_in);$('kiosk-time-out').textContent=stamp(data.time_out);
    renderButtons();armTimeout();
  }
  $('kiosk-id-form').addEventListener('submit',async e=>{
    e.preventDefault();if(busy||!ready)return;
    const code=$('kiosk-employee-id').value.trim();if(!code)return;
    setBusy(true);message();const version=generation;
    try{const data=await api('lookup',{employee_code:code});if(version!==generation)return;if(!data?.id)throw Error('Employee ID not found or inactive.');$('kiosk-employee-id').value='';showEmployee(data);}
    catch(err){message(err.message,true);}
    finally{setBusy(false);}
  });
  $('kiosk-camera-toggle').onclick=async()=>{
    if(busy||!employee)return;if(stream){stopCamera();return;}
    setBusy(true);message();const version=generation,video=$('kiosk-video');
    try{
      if(!navigator.mediaDevices?.getUserMedia)throw Error('Camera requires a supported HTTPS browser.');
      const captured=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:640},height:{ideal:640}}});
      if(version!==generation){captured.getTracks().forEach(t=>t.stop());return;}
      stream=captured;video.srcObject=captured;await video.play();
      $('kiosk-camera-frame').classList.add('on');$('kiosk-camera-placeholder').classList.add('hidden');$('kiosk-camera-toggle').textContent='Turn off camera';armTimeout();
    }catch(err){stopCamera();message(err.message||'Allow camera access and try again.',true);}
    finally{setBusy(false);}
  };
  $('kiosk-video').addEventListener('loadeddata',renderButtons);
  function capture(){
    const v=$('kiosk-video');if(!stream||v.readyState<2||!v.videoWidth||!v.videoHeight)throw Error('Enable the camera first.');
    const canvas=document.createElement('canvas'),side=Math.min(v.videoWidth,v.videoHeight);
    canvas.width=320;canvas.height=320;const ctx=canvas.getContext('2d');if(!ctx)throw Error('Camera capture unavailable.');
    ctx.drawImage(v,(v.videoWidth-side)/2,(v.videoHeight-side)/2,side,side,0,0,320,320);
    for(const q of [.78,.6,.4]){const photo=canvas.toDataURL('image/jpeg',q).split(',')[1];if(photo?.startsWith('/9j/')&&photo.length<=100000)return photo;}
    throw Error('Snapshot is too large. Try again.');
  }
  async function punch(action){
    if(busy||!employee||!stream)return;
    const person=employee,version=generation;
    if(action==='in'&&person.open_shift_id||action==='out'&&!person.open_shift_id)return;
    setBusy(true);message();
    try{
      const photo=capture();
      const result=await api('punch',{punch:action,employee_id:person.id,employee_code:person.employee_code,open_shift_id:person.open_shift_id||null,photo});
      if(!result?.recorded_at)throw Error('Attendance confirmation missing. Check your ID status before retrying.');
      home((action==='in'?'Time In':'Time Out')+' recorded at '+stamp(result.recorded_at)+'. Next employee may continue.');
    }catch(err){if(generation===version)home(err.message+' Enter your Employee ID to check your latest status.',true);else message(err.message,true);}
    finally{setBusy(false);}
  }
  $('kiosk-in').onclick=()=>punch('in');$('kiosk-out').onclick=()=>punch('out');
  $('kiosk-cancel').onclick=()=>{if(!busy)home();};
  document.addEventListener('visibilitychange',()=>{if(document.hidden){clearEmployee();if(token)mode('entry');message();$('kiosk-password').value='';}});
  window.addEventListener('pagehide',clearEmployee);
  async function init(){
    tick();setInterval(tick,1000);
    if(!cloud||!validKey()){mode('setup');$('kiosk-register').disabled=true;message('This kiosk requires the configured Supabase cloud project. Use the main site for browser-only demo testing.',true);return;}
    try{localStorage.removeItem(legacyAuthKey);token=localStorage.getItem(storageKey)||'';}catch{message('Enable browser storage to use this phone.',true);}
    if(!/^[0-9a-f]{64}$/.test(token)){forget();return;}
    try{await api('ping');showRegistered();}
    catch(err){if(token){mode('entry');ready=true;$('kiosk-connection').textContent='Connection not verified';}message(err.message,true);}
  }
  init().catch(err=>{mode('setup');message(err.message,true);});
})();
