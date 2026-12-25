'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const TZ = 'Asia/Manila', config = window.TIMEWORKS_CONFIG || {};
  const urlConfigured = !!config.SUPABASE_URL && !config.SUPABASE_URL.startsWith('YOUR_');
  const keyConfigured = !!config.SUPABASE_PUBLIC_KEY && !config.SUPABASE_PUBLIC_KEY.startsWith('YOUR_');
  const cloud = urlConfigured || keyConfigured;
  function validPublicKey(key){
    if (typeof key !== 'string') return false;
    if (key.startsWith('sb_publishable_')) return true;
    try {const payload=key.split('.')[1]; return JSON.parse(atob(payload.replace(/-/g,'+').replace(/_/g,'/'))).role==='anon';}catch{return false;}
  }
  function validateConfiguration(){
    if(!urlConfigured || !keyConfigured || !/^https:\/\/[^\s]+$/.test(config.SUPABASE_URL) || !validPublicKey(config.SUPABASE_PUBLIC_KEY)){
      throw Error('Invalid cloud configuration. Set a Supabase HTTPS URL and publishable or legacy anon key. Never use or publish secret/service-role credentials; revoke any that were exposed.');
    }
  }
  const DEMO_KEY = 'timeworks-demo-v1';
  const PHOTO_LIMIT=100000, PHOTO_TTL_MS=7*86400000;
  const photoIsValid=s=>typeof s==='string'&&s.length<=PHOTO_LIMIT&&s.length>=8&&s.startsWith('/9j/')&&/^[A-Za-z0-9+/]+={0,2}$/.test(s);
  const photoURL=s=>photoIsValid(s)?'data:image/jpeg;base64,'+s:'';
  const photoIsFresh=p=>Number.isFinite(Date.parse(p.captured_at))&&Date.parse(p.captured_at)>=Date.now()-PHOTO_TTL_MS;

  const state = {profile:null,people:[],records:[],departments:[],departmentError:false,view:'dashboard',entry:null,loginMode:'employee',pendingCode:'',deviceRequest:null,deviceRequests:[],loginBusy:false,faceEnrolled:false,facePending:false,faceLegacy:false,faceStoreError:false,enrollmentId:null,enrollmentList:[],enrollmentListError:false,client:null,stream:null,models:null,busy:false,photos:[],photoError:false};
  // Schedules are wall-clock Philippine times, not UTC instants.
  const NEW_DEPARTMENT='__new_department__';
  const PROFILE_FIELDS='id,employee_code,full_name,department,role,active,created_at,updated_at,shift_start,shift_end,break_minutes';
  const ATTENDANCE_FIELDS='id,user_id,time_in,time_out,in_method,out_method,status,reviewed_by,reviewed_at,created_at,shift_start,shift_end,break_minutes';
  const withoutRate=({hourly_rate,...row})=>row;

  const SHIFT_PRESETS={
    office:{shift_start:'08:30',shift_end:'17:30',break_minutes:60},
    warehouse:{shift_start:'07:30',shift_end:'16:30',break_minutes:60}
  };
  const clockMinutes=v=>Number(v.slice(0,2))*60+Number(v.slice(3,5));
  const validShiftTime=v=>/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  function scheduleOf(row){
    if(!row||row.shift_start==null||row.shift_end==null||row.break_minutes==null||row.break_minutes==='')return null;
    const start=String(row.shift_start).replace(/:00$/,''),end=String(row.shift_end).replace(/:00$/,'');
    // Postgres time values include seconds; normal HTML inputs do not.
    const a=String(row.shift_start).length===5?String(row.shift_start):start,b=String(row.shift_end).length===5?String(row.shift_end):end;
    const br=Number(row.break_minutes);
    if(!validShiftTime(a)||!validShiftTime(b)||a===b||!Number.isInteger(br)||br<0||br>(clockMinutes(b)-clockMinutes(a)+1440)%1440)return null;
    return {shift_start:a,shift_end:b,break_minutes:br};
  }
  const demoDefault=p=>SHIFT_PRESETS[String(p.department).trim().toLowerCase()==='warehouse'?'warehouse':'office'];
  const presetOf=schedule=>Object.keys(SHIFT_PRESETS).find(k=>Object.keys(SHIFT_PRESETS[k]).every(f=>SHIFT_PRESETS[k][f]===schedule?.[f]))||'custom';
  const scheduleLabel=s=>s?s.shift_start+'–'+s.shift_end+' · '+s.break_minutes+' min break':'Not configured';
  const scheduleError='Enter different valid start and end times and whole break minutes between 0 and the scheduled shift duration.';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = n => new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP',minimumFractionDigits:2}).format(n);
  const dateKey = (d=new Date()) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(d)).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
    return p.year+'-'+p.month+'-'+p.day;
  };
  const dateLabel = d => new Intl.DateTimeFormat('en-PH',{timeZone:TZ,month:'short',day:'numeric',year:'numeric'}).format(new Date(d));
  const time = d => d ? new Intl.DateTimeFormat('en-PH',{timeZone:TZ,hour:'numeric',minute:'2-digit',hour12:true}).format(new Date(d)) : '—';
  const shiftDay = (key, offset) => dateKey(new Date(new Date(key+'T12:00:00+08:00').getTime()+offset*86400000));
  function presentRecords(day=dateKey()){
    const start=Date.parse(day+'T00:00:00+08:00'),end=start+86400000;
    return state.records.filter(r=>Date.parse(r.time_in)<end&&(!r.time_out||Date.parse(r.time_out)>=start))
      .sort((a,b)=>Number(!b.time_out)-Number(!a.time_out)||new Date(b.time_in)-new Date(a.time_in));
  }
  const dur = row => row.time_out ? Math.max(0,(new Date(row.time_out)-new Date(row.time_in))/3600000) : 0;
  const hours = n => n.toFixed(2)+' h';
  const initials = name => String(name||'?').trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase();
  const person = id => state.people.find(p=>p.id===id) || {full_name:'Unknown employee',employee_code:'—',department:'—'};
  const isAdmin = () => state.profile?.role==='admin';
  const status = r => r.time_out ? r.status : 'open';
  const statusText = x => ({open:'Clocked in',pending:'Pending review',approved:'Approved',rejected:'Rejected'}[x]||x);
  const statusPill = r => '<span class="pill '+esc(status(r))+'">'+esc(statusText(status(r)))+'</span>';
  const personCell = p => '<div class="person"><span class="avatar">'+esc(initials(p.full_name))+'</span><div><b>'+esc(p.full_name)+'</b><small>'+esc(p.employee_code)+'</small></div></div>';
  const table = (headers,rows) => rows.length
    ? '<table role="table"><thead role="rowgroup"><tr role="row">'+headers.map(h=>'<th scope="col" role="columnheader">'+esc(h)+'</th>').join('')+'</tr></thead><tbody role="rowgroup">'+rows.map(row=>'<tr role="row">'+row.map((c,i)=>'<td role="cell" data-label="'+esc(headers[i])+'"><span class="mobile-cell-label" aria-hidden="true">'+esc(headers[i])+'</span><div class="cell-value">'+c+'</div></td>').join('')+'</tr>').join('')+'</tbody></table>'
    : '<div class="empty">No records match the current filters.</div>';
  function toast(msg) {
    $('toast').textContent=msg; $('toast').classList.remove('hidden');
    clearTimeout(toast.timer); toast.timer=setTimeout(()=>$('toast').classList.add('hidden'),4000);
  }
  function getDemo(){
    try {const found=JSON.parse(localStorage.getItem(DEMO_KEY));if(found?.people?.length && Array.isArray(found.records)){
      let changed=false;
      if(!Array.isArray(found.departments)){found.departments=[];changed=true;}
      found.people.forEach(p=>{if(!scheduleOf(p)){Object.assign(p,demoDefault(p));changed=true;}});
      const prior=Array.isArray(found.photos)?found.photos:[];
      found.photos=prior.filter(p=>photoIsFresh(p)&&photoIsValid(p.photo_b64));
      if(changed||found.photos.length!==prior.length){try{saveDemo(found);}catch{}}
      return found;
    }}catch{}
    const people=[
      {id:'demo-admin',employee_code:'EMP-001',full_name:'Alex Reyes',department:'Administration',hourly_rate:145,role:'admin',active:true},
      {id:'demo-staff',employee_code:'EMP-002',full_name:'Mia Cruz',department:'Operations',hourly_rate:85,role:'employee',active:true},
      {id:'demo-3',employee_code:'EMP-003',full_name:'Daniel Tan',department:'Warehouse',hourly_rate:78,role:'employee',active:true},
      {id:'demo-4',employee_code:'EMP-004',full_name:'Sofia Ramos',department:'Customer Service',hourly_rate:90,role:'employee',active:true},
      {id:'demo-5',employee_code:'EMP-005',full_name:'Gabriel Lim',department:'Warehouse',hourly_rate:82,role:'employee',active:true},
      {id:'demo-6',employee_code:'EMP-006',full_name:'Isabel Santos',department:'E-commerce',hourly_rate:95,role:'employee',active:true}
    ];
    people.forEach(p=>Object.assign(p,demoDefault(p)));
    const records=[], today=dateKey();
    for(let offset=6;offset>0;offset--){
      const day=shiftDay(today,-offset);
      people.slice(0, offset===6?3:offset===4?5:6).forEach((p,i)=>{
        const stamp=new Date(day+'T08:'+String(i*3).padStart(2,'0')+':00+08:00').toISOString();
        records.push({id:'seed-'+offset+'-'+i,user_id:p.id,time_in:stamp,time_out:new Date(new Date(stamp).getTime()+(8+i*.03)*3600000).toISOString(),status:offset===1&&i>3?'pending':'approved',hourly_rate:p.hourly_rate,...scheduleOf(p),in_method:'local_face',out_method:'local_face'});
      });
    }
    const now=Date.now();
    [people[1],people[3],people[5]].forEach((p,i)=>records.push({id:'seed-today-'+i,user_id:p.id,time_in:new Date(now-(i+1)*3600000).toISOString(),time_out:null,status:'pending',hourly_rate:p.hourly_rate,...scheduleOf(p),in_method:'local_face'}));
    const data={people,records,photos:[],departments:[]};saveDemo(data);return data;
  }
  function saveDemo(data){localStorage.setItem(DEMO_KEY,JSON.stringify(data));}
  function requireData(result){if(result.error)throw Error(result.error.message);return result.data;}
  async function allRows(name, sortField){
    const out=[],admin=isAdmin(),identity=state.profile?.id;
    const fields=name==='profiles'?PROFILE_FIELDS:ATTENDANCE_FIELDS;
    for(let start=0;;start+=500){
      const rows=admin
        ?requireData(await state.client.rpc(name==='profiles'?'admin_payroll_profiles':'admin_payroll_attendance',{p_offset:start}))
        :requireData(await state.client.from(name).select(fields).order(sortField,{ascending:false}).order('id',{ascending:true}).range(start,start+499));
      if(state.profile?.id!==identity||isAdmin()!==admin)throw Error('Account session changed.');
      out.push(...(admin?rows:rows.map(withoutRate)));if(rows.length<500)break;
    }
    return out;
  }
  async function loadData(){
    state.photos=[];state.photoError=false;state.departments=[];state.departmentError=false;
    if(!cloud){
      const d=getDemo(),id=state.entry?.id;
      state.profile=d.people.find(p=>p.id===id&&p.active&&p.role===state.entry?.role);
      if(!state.profile)throw Error('Sign in to an active demo account.');
      if(!isAdmin())state.profile=withoutRate(state.profile);
      state.people=isAdmin()?d.people:[state.profile];
      if(isAdmin())state.departments=d.departments;
      state.records=(isAdmin()?d.records:d.records.filter(r=>r.user_id===id).map(withoutRate)).sort((a,b)=>b.time_in.localeCompare(a.time_in));
      if(isAdmin()){const ids=new Set(presentRecords().map(r=>r.id));state.photos=d.photos.filter(p=>ids.has(p.attendance_id));}
    }else{
      const user=requireData(await state.client.auth.getUser()).user;
      if(!user)throw Error('Please sign in.');
      state.profile=requireData(await state.client.from('profiles').select(PROFILE_FIELDS).eq('id',user.id).maybeSingle());
      if(state.profile)state.profile=withoutRate(state.profile);
      if(!state.profile||!state.profile.active||state.profile.id!==state.entry?.id||state.profile.role!==state.entry?.role)throw Error('Your account is inactive or the session has changed. Sign in again.');
      [state.people,state.records]=await Promise.all([allRows('profiles','employee_code'),allRows('attendance','time_in')]);
      if(isAdmin()){
        const identity=state.profile.id,ids=presentRecords().map(r=>r.id),photos=[];
        try{const departments=requireData(await state.client.rpc('list_department_settings'));if(isAdmin()&&state.profile.id===identity)state.departments=departments||[];}catch{if(isAdmin()&&state.profile.id===identity)state.departmentError=true;}
        try{
          // Only today's attendance evidence is fetched. Chunk requests to avoid long URLs.
          for(let i=0;i<ids.length;i+=40){
            photos.push(...requireData(await state.client.from('attendance_snapshots').select('attendance_id,punch,photo_b64,captured_at').in('attendance_id',ids.slice(i,i+40))));
          }
          if(isAdmin()&&state.profile.id===identity)state.photos=photos.filter(p=>photoIsFresh(p)&&photoIsValid(p.photo_b64));
        }catch{if(isAdmin()&&state.profile.id===identity)state.photoError=true;}
      }
    }
  }
  function openShift(){return state.records.find(r=>r.user_id===state.profile?.id&&!r.time_out);}
  function myShifts(){return state.records.filter(r=>r.user_id===state.profile?.id);}
  function shiftSummary(node){
    const open=openShift(), latest=myShifts()[0], today=dateKey();
    const latestToday=latest&&dateKey(latest.time_in)===today?latest:null;
    const shift=open||latestToday;
    node.innerHTML='<div><span>'+ (open&&scheduleOf(open)?'Shift at Time In':'Assigned schedule')+'</span><b>'+esc(scheduleLabel(scheduleOf(open)||scheduleOf(state.profile)))+'</b></div><div><span>Current status</span><b>'+ (open?'Clocked in': 'Clocked out')+'</b></div><div><span>Time in</span><b>'+esc(time(shift?.time_in))+'</b></div><div><span>Time out</span><b>'+esc(time(shift?.time_out))+'</b></div><div><span>Elapsed time</span><b>'+ (open?hours(Math.max(0,(Date.now()-new Date(open.time_in))/3600000)):shift?hours(dur(shift)):'—')+'</b></div>';
  }
  function metric(label,value,subtitle,icon){return '<div class="metric"><div class="metric-top"><span>'+esc(label)+'</span><span class="metric-icon">'+esc(icon)+'</span></div><div class="metric-value">'+esc(value)+'</div><small>'+esc(subtitle)+'</small></div>';}
  function attendancePhoto(record,kind,day){
    const stamp=kind==='in'?record.time_in:record.time_out;
    if(!stamp)return '<span class="muted">Not clocked out</span>';
    const label=(dateKey(stamp)===day?'':dateLabel(stamp)+' ')+time(stamp);
    const photo=state.photos.find(p=>p.attendance_id===record.id&&p.punch===kind&&photoIsFresh(p));
    const src=photoURL(photo?.photo_b64);
    const caption=kind==='in'?'Time In':'Time Out';
    return '<div class="snapshot-cell">'+(src?'<button type="button" class="snapshot-button" data-photo-id="'+esc(record.id)+'" data-photo-kind="'+kind+'" aria-label="View '+caption+' snapshot of '+esc(person(record.user_id).full_name)+'"><img loading="lazy" alt="'+caption+' face snapshot" src="'+esc(src)+'"></button>':'<span class="snapshot-missing">No photo</span>')+'<strong>'+esc(label)+'</strong></div>';
  }
  function renderPresentToday(){
    const panel=$('present-panel');
    if(!isAdmin()){panel.classList.add('hidden');$('present-table').innerHTML='';$('present-count').textContent='';$('present-photo-note').textContent='';return;}
    panel.classList.remove('hidden');
    const day=dateKey(),rows=presentRecords(),people=new Set(rows.map(r=>r.user_id)).size;
    $('present-date').textContent=dateLabel(day+'T12:00:00+08:00')+' · Philippine time';
    $('present-count').textContent=people+' employee'+(people===1?'':'s')+' · '+rows.length+' shift'+(rows.length===1?'':'s');
    $('present-photo-note').textContent=state.photoError?'Photo storage is not configured or could not be loaded. Attendance times remain visible.':'Photos are saved after successful local face matches. Legacy shifts and expired photos may have no image.';
    $('present-table').innerHTML=rows.length?table(['Employee','Time In','Time Out','Attendance status'],rows.map(r=>[
      '<div class="present-person">'+personCell(person(r.user_id))+'<span class="muted">'+esc(person(r.user_id).department)+'</span></div>',
      attendancePhoto(r,'in',day),attendancePhoto(r,'out',day),
      '<div class="present-status"><strong>'+esc(r.time_out?'Clocked out':'Clocked in')+'</strong>'+statusPill(r)+'</div>'
    ])):'<div class="empty">No employees have recorded attendance today.</div>';
  }
  function closeSnapshot(){
    if($('snapshot-dialog').open)$('snapshot-dialog').close();
    $('snapshot-image').removeAttribute('src');$('snapshot-caption').textContent='';
  }
  function showSnapshot(id,kind){
    if(!isAdmin()||!['in','out'].includes(kind))return;
    const r=presentRecords().find(r=>r.id===id),p=state.photos.find(p=>p.attendance_id===id&&p.punch===kind&&photoIsFresh(p));
    const url=photoURL(p?.photo_b64);
    if(!r||!url)return;
    const stamp=kind==='in'?r.time_in:r.time_out;
    $('snapshot-image').setAttribute('src',url);
    $('snapshot-caption').textContent=person(r.user_id).full_name+' · '+(kind==='in'?'Time In':'Time Out')+' · '+dateLabel(stamp)+' '+time(stamp);
    $('snapshot-dialog').showModal();
  }
  $('snapshot-close').onclick=closeSnapshot;
  $('snapshot-dialog').addEventListener('close',()=>{$('snapshot-image').removeAttribute('src');$('snapshot-caption').textContent='';});
  function renderDashboard(){
    const today=dateKey(), todayRecords=state.records.filter(r=>dateKey(r.time_in)===today), open=state.records.filter(r=>!r.time_out), pending=state.records.filter(r=>r.time_out&&r.status==='pending');
    $('welcome').textContent='Good day, '+state.profile.full_name.split(' ')[0];
    $('dashboard-intro').textContent=isAdmin()?'Track your people, attendance and payroll in one place.':'View your attendance, work schedule and time clock.';
    $('metrics').innerHTML=(isAdmin()?[
      metric('Active employees',state.people.filter(p=>p.active).length,'Across all departments','♙'),
      metric('Clocked in',open.length,'Currently on shift','◷'),
      metric('Present today',new Set(presentRecords(today).map(x=>x.user_id)).size,'Employees with recorded attendance','✓'),
      metric('Pending reviews',pending.length,'Completed shifts to review','▤')
    ]:[
      metric('Shifts today',todayRecords.length,'Your attendance today','◷'),metric('Hours today',hours(todayRecords.reduce((s,r)=>s+dur(r),0)),'Completed shifts','↗'),
      metric('Pending reviews',pending.length,'Awaiting administrator','▤'),metric('Attendance days',new Set(state.records.filter(r=>dateKey(r.time_in)>=shiftDay(today,-6)&&dateKey(r.time_in)<=today).map(r=>dateKey(r.time_in))).size,'Last seven days','✓')
    ]).join('');
    const days=Array.from({length:7},(_,i)=>shiftDay(today,i-6));
    const counts=days.map(d=>state.records.filter(r=>r.time_out&&dateKey(r.time_in)===d).length);
    const max=Math.max(1,...counts);
    $('activity-chart').innerHTML=days.map((d,i)=>'<div class="bar-group"><span class="bar-value">'+counts[i]+'</span><div class="bar '+(i===6?'last':'')+'" style="height:'+Math.max(1,counts[i]/max*88)+'%"></div><span class="bar-label">'+esc(new Intl.DateTimeFormat('en-PH',{timeZone:TZ,weekday:'short'}).format(new Date(d+'T12:00:00+08:00')))+'</span></div>').join('');
    shiftSummary($('dash-shift'));
    renderPresentToday();
    $('recent-table').innerHTML=attendanceTable(state.records.slice(0,5),false);
  }
  function attendanceTable(records,review){
    const headers=['Employee','Date','Time in','Time out','Hours','Status','Method'];
    if(review&&isAdmin())headers.push('Review');
    return table(headers,records.map(r=>{
      const row=[personCell(person(r.user_id)),esc(dateLabel(r.time_in)),esc(time(r.time_in)),esc(time(r.time_out)),r.time_out?hours(dur(r)):'—',statusPill(r),esc((r.in_method==='local_face'?'Local face':'Legacy manual')+(r.out_method&&r.out_method!==r.in_method?' / '+(r.out_method==='local_face'?'Local face':'Legacy manual'):''))];
      if(review&&isAdmin())row.push(r.time_out&&r.status==='pending'?'<div class="actions"><button class="btn small outline" data-review="approved" data-id="'+esc(r.id)+'">Approve</button><button class="btn small subtle" data-review="rejected" data-id="'+esc(r.id)+'">Reject</button></div>':'—');
      return row;
    }));
  }
  function filteredRecords(){
    const q=$('record-search').value.trim().toLowerCase(), from=$('record-from').value,to=$('record-to').value,st=$('record-status').value;
    return state.records.filter(r=>{
      const p=person(r.user_id),date=dateKey(r.time_in);
      return (!q||(p.full_name+' '+p.employee_code).toLowerCase().includes(q))&&(!from||date>=from)&&(!to||date<=to)&&(!st||status(r)===st);
    });
  }
  function renderRecords(){$('records-table').innerHTML=attendanceTable(filteredRecords(),true);}
  function renderEmployees(){
    if(!isAdmin()){$('employees-table').innerHTML='';return;}
    const q=$('employee-search').value.trim().toLowerCase();
    const rows=state.people.filter(p=>(p.full_name+' '+p.employee_code+' '+p.department).toLowerCase().includes(q)).sort((a,b)=>a.employee_code.localeCompare(b.employee_code));
    $('employees-table').innerHTML=table(['Employee','Department','Role','Work schedule','Hourly rate','Status','Face enrollment','Action'],rows.map(p=>{
      const enrollment=state.enrollmentList.find(x=>x.user_id===p.id);
      const face=state.enrollmentListError?'<span class="pill neutral">Unavailable</span>':enrollment?(enrollment.approved?'<span class="pill approved">Enrolled</span>':'<span class="pill pending">Awaiting approval</span>'):'<span class="pill neutral">Not enrolled</span>';
      const approve=enrollment&&!enrollment.approved&&p.active?'<button class="btn primary small" data-approve-face="'+esc(p.id)+'" data-enrollment-id="'+esc(enrollment.enrollment_id)+'">Approve face</button>':'';
      const reset=enrollment?'<button class="btn outline small" data-reset-face="'+esc(p.id)+'" data-enrollment-id="'+esc(enrollment.enrollment_id)+'">Reset face</button>':'';
      return [personCell(p),esc(p.department),esc(p.role==='admin'?'Administrator':'Employee'),esc(scheduleLabel(scheduleOf(p))),money(Number(p.hourly_rate)),p.active?'<span class="pill approved">Active</span>':'<span class="pill rejected">Inactive</span>',face,'<div class="actions"><button class="btn outline small" data-edit="'+esc(p.id)+'">Edit</button>'+approve+reset+'</div>'];
    }));
  }
  function payrollRows(){
    if(!isAdmin())return [];
    const from=$('pay-from').value,to=$('pay-to').value;
    if(!from||!to||from>to)return [];
    return state.people.map(p=>{
      const period=state.records.filter(r=>r.user_id===p.id&&dateKey(r.time_in)>=from&&dateKey(r.time_in)<=to);
      const completed=period.filter(r=>r.time_out);
      const approved=completed.filter(r=>r.status==='approved');
      const sumHours=rows=>rows.reduce((n,r)=>n+dur(r),0);
      return {
        p,
        shifts:approved.length,
        completedShifts:completed.length,
        openShifts:period.filter(r=>!r.time_out).length,
        recordedHours:sumHours(completed),
        h:sumHours(approved),
        pendingHours:sumHours(completed.filter(r=>r.status==='pending')),
        rejectedHours:sumHours(completed.filter(r=>r.status==='rejected')),
        pay:Math.round(approved.reduce((n,r)=>n+dur(r)*Number(r.hourly_rate),0)*100)/100
      };
    });
  }
  function renderPayroll(){
    if(!isAdmin()){$('payroll-metrics').innerHTML='';$('payroll-table').innerHTML='';return;}
    const valid=$('pay-from').value&&$('pay-to').value&&$('pay-from').value<=$('pay-to').value;
    const rows=payrollRows();
    $('payroll-metrics').innerHTML=[
      metric('Employees in estimate',rows.filter(r=>r.shifts).length,'With approved shifts','♙'),
      metric('Approved shifts',rows.reduce((n,r)=>n+r.shifts,0),'Completed and reviewed','✓'),
      metric('Approved payroll hours',hours(rows.reduce((n,r)=>n+r.h,0)),'Selected pay period','◷'),
      metric('Draft gross salary',money(rows.reduce((n,r)=>n+r.pay,0)),'Before deductions','₱')
    ].join('');
    $('payroll-table').innerHTML=valid?table(['Employee','Department','Approved shifts','Recorded hours','Approved hours','Pending hours','Rejected hours','Open shifts','Draft gross pay'],rows.map(r=>[personCell(r.p),esc(r.p.department),String(r.shifts),hours(r.recordedHours),hours(r.h),hours(r.pendingHours),hours(r.rejectedHours),String(r.openShifts),'<b>'+money(r.pay)+'</b>'])):'<div class="empty">Select a valid date range.</div>';
  }
  function renderClock(){
    const open=!!openShift(), enabled=state.profile.active, enrolled=hasFace();
    const consent=$('face-consent').checked;
    const cameraReady=!!state.stream&&$('camera').readyState>=2&&consent;
    const ready=enrolled&&!state.facePending&&cameraReady&&!state.faceStoreError;
    $('clock-state').textContent=open?'Clocked in':'Clocked out';
    $('clock-state').className='pill '+(open?'open':'neutral');
    shiftSummary($('current-shift'));
    $('time-in').disabled=open||!enabled||state.busy||!ready;
    $('time-out').disabled=!open||!enabled||state.busy||!ready;
    $('face-status').textContent=state.facePending?'Awaiting approval':enrolled?(cloud?'Enrolled':'Enrolled on this device'):state.faceStoreError?'Unavailable':state.faceLegacy?'Re-enrollment required':'Not enrolled';
    $('face-status').className='pill '+(state.facePending?'pending':enrolled?'approved':'neutral');
    $('enroll').classList.toggle('hidden',enrolled||(cloud&&state.faceStoreError));
    $('enroll').disabled=enrolled||!cameraReady||state.busy||(cloud&&state.faceStoreError);
    $('face-readiness').textContent=state.busy?'Working on face verification…':state.facePending?'Awaiting administrator approval. Refresh after approval.':state.faceStoreError?'Enrollment service unavailable. Refresh or contact your administrator.':!consent?'Confirm the face verification notice.':!cameraReady?'Enable the camera.':!enrolled?'Enroll your face with your administrator present.':'Ready for a live check. Select Time In or Time Out.';
  }
  function render(){
    $('profile-name').textContent=state.profile.full_name;
    $('profile-role').textContent=isAdmin()?'Administrator':'Employee';
    $('profile-avatar').textContent=initials(state.profile.full_name);
    $('connection-label').textContent=cloud?'Cloud connected':'Demo mode';
    $('mode-banner').classList.toggle('hidden',cloud);
    $('signout-label').textContent='Sign out';
    document.querySelectorAll('.admin-only').forEach(x=>x.classList.toggle('hidden',!isAdmin()));
    $('nav-payroll').classList.toggle('hidden',!isAdmin());$('currency-setting').classList.toggle('hidden',!isAdmin());
    $('view-payroll').inert=!isAdmin();$('employee-dialog').inert=!isAdmin();$('activation-dialog').inert=!isAdmin();$('device-requests').classList.toggle('hidden',!cloud||!isAdmin());
    $('settings-connection').innerHTML='<div class="setting-line"><span>Mode</span><strong>'+ (cloud?'Supabase cloud':'Local demo')+'</strong></div><div class="setting-line"><span>Account</span><strong>'+esc(state.profile.employee_code)+'</strong></div>';
    renderDashboard(); renderClock(); renderRecords(); if(isAdmin()){renderEmployees();renderShiftSettings();}else {$('employees-table').innerHTML='';$('shift-department').innerHTML='';$('department-suggestions').innerHTML='';$('shift-settings-panel').classList.add('hidden');}renderPayroll();
  }
  function navigate(view){
    if(!state.entry||!state.profile)return;
    if(['employees','payroll'].includes(view)&&!isAdmin())view='dashboard';
    if(view!=='dashboard')closeSnapshot();
    if(view!=='clock')stopCamera();
    state.view=view;
    document.querySelectorAll('.view').forEach(el=>el.classList.toggle('hidden',el.id!=='view-'+view));
    document.querySelectorAll('[data-view]').forEach(el=>{
      const active=el.dataset.view===view;el.classList.toggle('active',active);
      if(active)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');
    });
    $('crumb').textContent=({dashboard:'Overview',clock:'Time clock',records:'Attendance',employees:'Employees',payroll:'Payroll',settings:'Settings'})[view];
    const wasOpen=$('sidebar').classList.contains('reveal');
    setMenu(false);window.scrollTo({top:0});
    if(wasOpen){const heading=$('view-'+view).querySelector('h1');if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}}
  }
  async function refresh(){if(!state.entry)return;try{await loadData();await refreshEnrollment();render();toast('Data refreshed.');}catch(e){clearEntry();$('login-error').textContent=e.message;}}
  function tick(){
    const value=new Intl.DateTimeFormat('en-PH',{timeZone:TZ,hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true}).format(new Date());
    $('dashboard-clock').textContent=value;$('punch-clock').textContent=value;
    const label=new Intl.DateTimeFormat('en-PH',{timeZone:TZ,weekday:'long',month:'long',day:'numeric',year:'numeric'}).format(new Date());
    document.querySelectorAll('.clock-date').forEach(el=>el.textContent=label);$('today-header').textContent=label;
    if(state.profile){shiftSummary($('current-shift'));shiftSummary($('dash-shift'));}
  }
  const script = src => new Promise((resolve,reject)=>{
    const tag=document.createElement('script'); tag.src=src;tag.onload=resolve;tag.onerror=()=>reject(Error('Dependency could not load. Check your internet connection.'));document.head.append(tag);
  });
  const normalizeCode=value=>String(value??'').trim().toUpperCase();
  const demoAdminEmail='admin@timeworks.test',demoAdminPass='TimeWorksDemo!';
  function setLoginMode(mode){
    state.loginMode=mode;
    const employee=mode==='employee',admin=mode==='admin',setup=mode==='setup';
    $('employee-login-form').classList.toggle('hidden',!employee);
    $('login-form').classList.toggle('hidden',!admin);
    $('activation-form').classList.toggle('hidden',!setup);
    $('employee-access').className='btn '+(admin?'outline':'primary');
    $('admin-access').className='btn '+(admin?'primary':'outline');
    $('employee-access').setAttribute('aria-pressed',String(!admin));
    $('admin-access').setAttribute('aria-pressed',String(admin));
    $('login-title').textContent=employee?'Employee access':admin?'Administrator login':'Activate your private device';
    $('login-intro').textContent=employee?'Enter your Employee ID to open your personal dashboard.':admin?'Sign in with your administrator account.':'Your first device needs approval for '+state.pendingCode+'. After approval, use only your Employee ID while the device remains signed in.';
    $('demo-login-note').classList.toggle('hidden',cloud);
    $('demo-login-note').textContent=cloud?'':admin?'Demo administrator: admin@timeworks.test / TimeWorksDemo! (test data only).':'Try Employee ID EMP-002 or EMP-003. This browser-only demo is not real authentication.';
    $('forget-session').classList.toggle('hidden',!cloud);
    $('login-error').textContent='';
    $('auth-password').value='';$('device-reference').textContent=setup?state.deviceRequest?.request_id||'':'';
  }
  function clearEntry(){
    setMenu(false);closeSnapshot();stopCamera();closeActivation();
    if($('employee-dialog').open)$('employee-dialog').close();$('employee-form').reset();$('employee-error').textContent='';
    state.entry=null;state.profile=null;state.people=[];state.records=[];state.photos=[];state.departments=[];state.departmentError=false;state.faceEnrolled=false;state.facePending=false;state.faceLegacy=false;state.faceStoreError=false;state.enrollmentId=null;state.enrollmentList=[];state.enrollmentListError=false;
    $('face-consent').checked=false;$('face-message').textContent='Enroll with your administrator present and wait for approval.';hideChallenge();
    ['present-table','present-count','present-photo-note','recent-table','records-table','employees-table','payroll-table','metrics','payroll-metrics','settings-connection','dash-shift','current-shift','welcome','profile-name','profile-role','profile-avatar','punch-message'].forEach(id=>{$(id).innerHTML='';});
    $('app').classList.add('hidden');$('login').classList.remove('hidden');
    $('employee-id').value='';$('auth-email').value='';$('auth-password').value='';state.pendingCode='';state.deviceRequest=null;
    setLoginMode('employee');
  }
  async function cloudProfile(){
    const user=requireData(await state.client.auth.getUser()).user;
    if(!user)throw Error('Sign in to this device first.');
    const profile=requireData(await state.client.from('profiles').select(PROFILE_FIELDS).eq('id',user.id).maybeSingle());
    if(!profile||!profile.active)throw Error('Your account has not been activated. Contact your administrator.');
    return profile;
  }
  function checkEmployee(profile,code){
    if(!profile?.active||profile.role!=='employee'||normalizeCode(profile.employee_code)!==code)throw Error('Employee ID does not match an active employee account on this device.');
    return profile;
  }
  async function showApp(profile){
    // No dashboard is shown until the selected identity has passed the relevant login checks.
    state.entry={id:profile.id,role:profile.role};
    try{
      await loadData();await refreshEnrollment();
      if(state.entry?.id!==profile.id||state.profile?.id!==profile.id)throw Error('Login was cancelled.');
      $('login').classList.add('hidden');$('app').classList.remove('hidden');render();navigate('dashboard');
      $('auth-password').value='';
    }catch(err){clearEntry();throw err;}
  }
  async function init(){
    $('pay-to').value=dateKey();$('pay-from').value=dateKey().slice(0,7)+'-01';tick();setInterval(tick,1000);
    $('login').classList.remove('hidden');setLoginMode('employee');
    if(cloud){
      try{
        validateConfiguration();
        await script('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/dist/umd/supabase.js');
        state.client=window.supabase.createClient(config.SUPABASE_URL,config.SUPABASE_PUBLIC_KEY,{auth:{persistSession:true,autoRefreshToken:true}});
        state.client.auth.onAuthStateChange((event,session)=>{
          if(event==='SIGNED_OUT'||(state.entry&&session?.user?.id&&session.user.id!==state.entry.id))clearEntry();
        });
      }catch(e){$('login-error').textContent=e.message;}
    }
  }
  $('employee-access').onclick=()=>{if(!state.loginBusy){state.pendingCode='';state.deviceRequest=null;setLoginMode('employee');}};
  $('admin-access').onclick=()=>{if(!state.loginBusy){state.pendingCode='';state.deviceRequest=null;setLoginMode('admin');}};
  $('employee-login-form').addEventListener('submit',async e=>{
    e.preventDefault();if(state.loginBusy)return;
    $('login-error').textContent='';
    const code=normalizeCode($('employee-id').value);
    if(!code){$('login-error').textContent='Enter your Employee ID.';return;}
    state.loginBusy=true;$('employee-login-submit').disabled=true;
    try{
      if(!cloud){
        const profile=getDemo().people.find(p=>p.active&&p.role==='employee'&&normalizeCode(p.employee_code)===code);
        await showApp(checkEmployee(profile,code));
      }else{
        if(!state.client)throw Error('Cloud client is unavailable. Reload and check your configuration.');
        const session=requireData(await state.client.auth.getSession()).session;
        if(!session){
          const request_id=crypto.randomUUID(),device_secret=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
          await accountOperation({action:'request',employee_code:code,request_id,device_secret});
          state.pendingCode=code;state.deviceRequest={request_id,device_secret,expires:Date.now()+1800000};setLoginMode('setup');return;
        }
        // The ID selects the already-authenticated account; it is never an authentication secret.
        await showApp(checkEmployee(await cloudProfile(),code));
      }
    }catch(err){$('login-error').textContent=err.message;}
    finally{state.loginBusy=false;$('employee-login-submit').disabled=false;}
  });
  async function accountOperation(body){
    if(!state.client)throw Error('Cloud account service unavailable.');
    const result=await state.client.functions.invoke('timeworks-accounts',{body});
    if(result.error){
      let feedback;try{feedback=await result.error.context?.json();}catch{}
      throw Error(feedback?.error||result.error.message||'Cloud account service unavailable.');
    }
    if(result.data?.error)throw Error(result.data.error);
    return result.data;
  }
  $('back-to-id').onclick=()=>{if(!state.loginBusy){state.pendingCode='';state.deviceRequest=null;setLoginMode('employee');}};
  $('activation-form').addEventListener('submit',async e=>{
    e.preventDefault();if(!cloud||state.loginBusy||state.loginMode!=='setup')return;
    const code=state.pendingCode,request=state.deviceRequest;
    $('login-error').textContent='';state.loginBusy=true;$('activation-submit').disabled=true;
    let signedIn=false;
    try{
      if(!code||!request||request.expires<Date.now())throw Error('Request expired. Go back and enter your Employee ID again.');
      const data=await accountOperation({action:'check',request_id:request.request_id,device_secret:request.device_secret});
      if(data?.pending){$('login-error').textContent='Not approved yet. Ask your administrator to verify this device.';return;}
      if(!data?.token_hash)throw Error('Activation could not finish. Return to Employee ID and request again.');
      requireData(await state.client.auth.verifyOtp({token_hash:data.token_hash,type:'email'}));signedIn=true;
      await showApp(checkEmployee(await cloudProfile(),code));state.deviceRequest=null;
    }catch(err){
      if(signedIn){try{await state.client.auth.signOut({scope:'local'});}catch{}clearEntry();}
      $('login-error').textContent=err.message;
    }finally{state.loginBusy=false;$('activation-submit').disabled=false;}
  });
  $('login-form').addEventListener('submit',async e=>{
    e.preventDefault();if(state.loginBusy||state.loginMode!=='admin')return;
    $('login-error').textContent='';state.loginBusy=true;$('auth-login-submit').disabled=true;
    const mode=state.loginMode,email=$('auth-email').value.trim(),password=$('auth-password').value;
    let authenticated=false;
    try{
      if(!cloud){
        if(mode!=='admin'||email.toLowerCase()!==demoAdminEmail||password!==demoAdminPass)throw Error('Incorrect demo administrator credentials.');
        const p=getDemo().people.find(x=>x.id==='demo-admin'&&x.active&&x.role==='admin');
        if(!p)throw Error('Demo administrator account is unavailable.');
        await showApp(p);
      }else{
        if(!state.client)throw Error('Cloud client is unavailable. Reload and check your configuration.');
        requireData(await state.client.auth.signInWithPassword({email,password}));authenticated=true;
        const profile=await cloudProfile();
        if(mode==='admin'){if(profile.role!=='admin')throw Error('Administrator account required.');await showApp(profile);}
        else throw Error('Invalid login mode.');
      }
    }catch(err){
      if(cloud&&authenticated){try{await state.client.auth.signOut({scope:'local'});}catch{}clearEntry();}
      $('login-error').textContent=err.message;
    }finally{$('auth-password').value='';state.loginBusy=false;$('auth-login-submit').disabled=false;}
  });
  async function signOut(){
    if(state.busy||state.loginBusy)return;
    state.loginBusy=true;clearEntry();
    try{if(cloud&&state.client){const {error}=await state.client.auth.signOut({scope:'local'});if(error)throw Error('Sign-out failed.');}}
    catch{$('login-error').textContent='Sign-out request could not complete. Please try again.';}
    finally{state.loginBusy=false;}
  }
  $('signout').onclick=signOut;
  $('forget-session').onclick=signOut;
  $('refresh').onclick=refresh;
  $('present-refresh').onclick=()=>{if(isAdmin())refresh();};
  // The mobile drawer uses the same role-filtered navigation as the desktop sidebar.
  const compactMenu=window.matchMedia('(max-width: 850px)');
  function setMenu(open,restoreFocus=false){
    const visible=!!open&&compactMenu.matches;
    $('sidebar').classList.toggle('reveal',visible);
    $('menu-backdrop').classList.toggle('hidden',!visible);
    $('menu-toggle').setAttribute('aria-expanded',String(visible));
    $('main-content').inert=visible;
    document.body.classList.toggle('menu-open',visible);
    if(visible)$('menu-close').focus();
    else if(restoreFocus&&compactMenu.matches)$('menu-toggle').focus();
  }
  $('menu-toggle').onclick=()=>setMenu(true);
  $('menu-close').onclick=()=>setMenu(false,true);
  $('menu-backdrop').onclick=()=>setMenu(false,true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&$('sidebar').classList.contains('reveal')){e.preventDefault();setMenu(false,true);}
  });
  compactMenu.addEventListener('change',()=>setMenu(false));
  document.addEventListener('click',e=>{
    const photo=e.target.closest('[data-photo-id]');if(photo)showSnapshot(photo.dataset.photoId,photo.dataset.photoKind);
    const go=e.target.closest('[data-go],[data-view]');if(go)navigate(go.dataset.go||go.dataset.view);
    const approve=e.target.closest('[data-approve-face]');if(approve&&isAdmin())approveEnrollment(approve.dataset.approveFace,approve.dataset.enrollmentId,approve);
    const reset=e.target.closest('[data-reset-face]');if(reset&&isAdmin())resetEnrollment(reset.dataset.resetFace,reset.dataset.enrollmentId,reset);
    const edit=e.target.closest('[data-edit]');if(edit&&isAdmin())employeeDialog(edit.dataset.edit);
    const approval=e.target.closest('[data-device-approve]');if(approval&&isAdmin())approveDevice(approval.dataset.deviceApprove,approval);
    const review=e.target.closest('[data-review]');if(review&&isAdmin())reviewShift(review.dataset.id,review.dataset.review,review);
  });
  ['record-search','record-from','record-to','record-status'].forEach(id=>$(id).addEventListener('input',renderRecords));
  $('clear-filters').onclick=()=>{['record-search','record-from','record-to','record-status'].forEach(id=>$(id).value='');renderRecords();};
  $('employee-search').oninput=renderEmployees;
  ['pay-from','pay-to'].forEach(id=>$(id).addEventListener('input',renderPayroll));

  // CSV cells are formula-safe, quoted and UTF-8 encoded.
  function csvCell(v){if(typeof v==='number')return Number.isFinite(v)?String(v):'';let s=String(v??'');if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
  function download(name,rows){
    const blob=new Blob(['\ufeff'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
    const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }
  $('export-attendance').onclick=()=>download('timeworks-attendance.csv',[['Employee ID','Employee','Date (Manila)','Time In (ISO)','Time Out (ISO)','Hours','Status','In method','Out method'],...filteredRecords().map(r=>[person(r.user_id).employee_code,person(r.user_id).full_name,dateKey(r.time_in),r.time_in,r.time_out,r.time_out?dur(r).toFixed(4):'',statusText(status(r)),r.in_method,r.out_method])]);
  const decimalHours=v=>Number(v.toFixed(4));
  const totalTime=v=>{const seconds=Math.round(v*3600);return Math.floor(seconds/3600)+'h '+String(Math.floor(seconds%3600/60)).padStart(2,'0')+'m '+String(seconds%60).padStart(2,'0')+'s';};
  const phtStamp=d=>{
    if(!d)return '';
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(d)).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
    return parts.year+'-'+parts.month+'-'+parts.day+' '+parts.hour+':'+parts.minute+':'+parts.second;
  };
  // Recorded shifts keep their schedule at Time In. Legacy reports may use assumptions.
  const dtrClock=(stamp,day)=>{
    if(!stamp)return '';
    const local=phtStamp(stamp), clock=local.slice(17)==='00'?local.slice(11,16):local.slice(11);
    return local.slice(0,10)===day?clock:local.slice(0,10)+' '+clock;
  };
  const validDay=day=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day+'T12:00:00+08:00'))&&dateKey(day+'T12:00:00+08:00')===day;
  const roundDtr=n=>Number(n.toFixed(2));
  $('export-dtr').onclick=()=>{
    if(!isAdmin())return;
    const from=$('pay-from').value,to=$('pay-to').value;
    if(!validDay(from)||!validDay(to)||from>to){toast('Select a valid pay period.');return;}
    const legacy=scheduleOf({shift_start:$('dtr-start').value,shift_end:$('dtr-end').value,break_minutes:$('dtr-break').value.trim()});
    const currentFallback=$('dtr-current-schedule').checked;
    const holidayDates=$('dtr-holidays').value.trim().split(/[\s,]+/).filter(Boolean);
    if(holidayDates.some(day=>!validDay(day))){toast('Enter holiday dates as YYYY-MM-DD, separated by commas.');return;}
    const holidays=new Set(holidayDates);
    const rows=state.records.filter(r=>(isAdmin()||r.user_id===state.profile?.id)&&dateKey(r.time_in)>=from&&dateKey(r.time_in)<=to)
      .sort((a,b)=>dateKey(a.time_in).localeCompare(dateKey(b.time_in))||person(a.user_id).employee_code.localeCompare(person(b.user_id).employee_code)||new Date(a.time_in)-new Date(b.time_in));
    if(rows.some(r=>!scheduleOf(r)&&!(currentFallback&&scheduleOf(person(r.user_id)))&&!legacy)){toast(scheduleError);return;}
    download('timeworks-dtr.csv',[
      ['Date','Emp ID','Name','Shift Start','Shift End','Time In','Time Out','Break (mins)','Worked Hours','Late (mins)','Overtime (hrs)','Remarks'],
      ...rows.map(r=>{
        const day=dateKey(r.time_in),p=person(r.user_id),actualIn=new Date(r.time_in);
        const saved=scheduleOf(r),assumed=currentFallback&&!saved&&scheduleOf(p);
        const {shift_start:start,shift_end:end,break_minutes:breakMins}=saved||assumed||legacy;
        const plannedStart=new Date(day+'T'+start+':00+08:00');
        const plannedEnd=new Date((end<start?shiftDay(day,1):day)+'T'+end+':00+08:00');
        const completed=!!r.time_out,elapsedMins=completed?dur(r)*60:0;
        const deducted=completed?Math.min(breakMins,elapsedMins):0;
        const worked=(elapsedMins-deducted)/60;
        const late=Math.max(0,(actualIn-plannedStart)/60000);
        const afterEnd=completed?Math.max(0,(new Date(r.time_out)-Math.max(actualIn.getTime(),plannedEnd.getTime()))/3600000):0;
        const overtime=Math.min(worked,afterEnd);
        const remarks=[];
        if(holidays.has(day))remarks.push('Holiday');
        if(assumed)remarks.push('Schedule assumed');
        if(completed&&overtime>0)remarks.push('OT');
        if(!completed)remarks.push('Missing time out');
        else if(r.status!=='approved')remarks.push(statusText(status(r)));
        return [day,p.employee_code,p.full_name,dtrClock(plannedStart,day),dtrClock(plannedEnd,day),dtrClock(r.time_in,day),dtrClock(r.time_out,day),completed?roundDtr(deducted):'',completed?roundDtr(worked):'',roundDtr(late),completed?roundDtr(overtime):'',remarks.join(' / ')||'Regular'];
      })
    ]);
    toast(rows.length?'Daily time record CSV exported.':'No shifts in the selected period; exported headers only.');
  };

  // Preserve the per-employee summary. The main payroll CSV is now one row per shift.
  $('export-payroll-summary').onclick=()=>{
    if(!isAdmin())return;
    const rows=payrollRows();
    const from=$('pay-from').value,to=$('pay-to').value;
    if(!from||!to||from>to){toast('Select a valid pay period.');return;}
    download('timeworks-draft-payroll.csv',[
      ['Employee ID','Employee','Department','Period Start','Period End','Completed Shifts','Approved Shifts','Open Shifts','Total Recorded Hours (decimal)','Approved Payroll Hours (decimal)','Approved Payroll Time (h m s)','Pending Review Hours (decimal)','Rejected Hours (decimal)','Draft Gross PHP'],
      ...rows.map(r=>[r.p.employee_code,r.p.full_name,r.p.department,from,to,r.completedShifts,r.shifts,r.openShifts,decimalHours(r.recordedHours),decimalHours(r.h),totalTime(r.h),decimalHours(r.pendingHours),decimalHours(r.rejectedHours),r.pay])
    ]);
    toast('Payroll summary CSV exported.');
  };
  $('export-payroll').onclick=()=>{
    if(!isAdmin())return;
    const from=$('pay-from').value,to=$('pay-to').value;
    if(!from||!to||from>to){toast('Select a valid pay period.');return;}
    // A shift's Philippine time-in date determines its period; overnight time-outs retain their actual date.
    const rows=state.records.filter(r=>(isAdmin()||r.user_id===state.profile?.id)&&dateKey(r.time_in)>=from&&dateKey(r.time_in)<=to)
      .sort((a,b)=>person(a.user_id).employee_code.localeCompare(person(b.user_id).employee_code)||new Date(a.time_in)-new Date(b.time_in)||String(a.id).localeCompare(String(b.id)));
    download('timeworks-detailed-payroll.csv',[
      ['Employee ID','Employee','Department','Period Start','Period End','Shift Date (PHT)','Time In (PHT)','Time Out (PHT)','Worked Hours (decimal)','Worked Time (h m s)','Attendance Status','Hourly Rate PHP (at time-in)','Approved Payroll Hours (decimal)','Draft Gross PHP (before period rounding)'],
      ...rows.map(r=>{
        const p=person(r.user_id), completed=!!r.time_out, elapsed=dur(r), approved=completed&&r.status==='approved';
        const rate=Number(r.hourly_rate);
        // Preserve the existing summary's period-level rounding rather than rounding each shift to cents.
        return [p.employee_code,p.full_name,p.department,from,to,dateKey(r.time_in),phtStamp(r.time_in),phtStamp(r.time_out),completed?decimalHours(elapsed):'',completed?totalTime(elapsed):'',statusText(status(r)),rate,approved?decimalHours(elapsed):0,approved?Number((elapsed*rate).toFixed(6)):0];
      })
    ]);
    toast(rows.length?'Detailed payroll CSV exported with Time In and Time Out.':'No shifts in the selected period; exported headers only.');
  };

  async function reviewShift(id,verdict,btn){
    if(!isAdmin())return;
    if(!confirm(verdict==='approved'?'Approve this completed shift for draft payroll?':'Reject this completed shift? It will not be included in draft payroll.'))return;
    btn.disabled=true;
    try{
      if(cloud){requireData(await state.client.rpc('review_attendance',{p_id:id,p_status:verdict}));}
      else{const data=getDemo(),r=data.records.find(x=>x.id===id);if(!r||!r.time_out||r.status!=='pending')throw Error('Shift already reviewed or not completed.');r.status=verdict;r.reviewed_by=state.profile.id;saveDemo(data);}
      await loadData();render();toast('Shift '+verdict+'.');
    }catch(e){toast(e.message);}finally{btn.disabled=false;}
  }
  function setScheduleInputs(prefix,schedule){
    $(prefix+'-start').value=schedule.shift_start;$(prefix+'-end').value=schedule.shift_end;$(prefix+'-break').value=String(schedule.break_minutes);
    $(prefix+'-preset').value=presetOf(schedule);
  }
  function readScheduleInputs(prefix){return scheduleOf({shift_start:$(prefix+'-start').value,shift_end:$(prefix+'-end').value,break_minutes:$(prefix+'-break').value.trim()});}
  for(const prefix of ['shift','employee-shift']){
    $(prefix+'-preset').onchange=()=>{const preset=SHIFT_PRESETS[$(prefix+'-preset').value];if(preset)setScheduleInputs(prefix,preset);};
    for(const key of ['start','end','break'])$(prefix+'-'+key).oninput=()=>{$(prefix+'-preset').value=presetOf(readScheduleInputs(prefix));};
  }
  const departmentNames=(people=state.people,departments=state.departments)=>[...new Set([...people.map(p=>p.department),...departments.map(d=>d.name)].filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  function departmentSchedule(name){
    const saved=scheduleOf(state.departments.find(d=>d.name===name));
    if(saved)return saved;
    const members=state.people.filter(p=>p.department===name&&p.active).map(scheduleOf);
    return members.length&&members[0]&&members.every(s=>s&&scheduleLabel(s)===scheduleLabel(members[0]))?members[0]:null;
  }
  function syncDepartmentFields(){
    const selected=$('shift-department').value,isNew=selected===NEW_DEPARTMENT,name=$('shift-department-name');
    $('shift-name-label').classList.toggle('hidden',!selected);
    name.disabled=!selected;name.required=!!selected;
    name.value=isNew?'':selected;
    const saved=selected&&!isNew?departmentSchedule(selected):null;
    setScheduleInputs('shift',saved||SHIFT_PRESETS.office);
    $('shift-apply-members').checked=true;
    const count=state.people.filter(p=>p.active&&p.department===selected).length;
    const info=$('shift-department-info');
    info.textContent=state.departmentError?'Department settings unavailable. Install the database upgrade or refresh.':!selected?'Select a department or choose Custom department to add one.':isNew?'Create a department now, even before assigning employees.':count+' active employee(s). '+(!saved&&count?'Schedules differ or are not configured. Review before applying.':'You can rename the department or change its schedule.');
    $('shift-apply').disabled=!selected||state.departmentError;
  }
  function renderShiftSettings(){
    const select=$('shift-department'),previous=select.value,names=departmentNames();
    select.innerHTML='<option value="">Select department</option>'+names.filter(d=>d!==NEW_DEPARTMENT).map(d=>'<option value="'+esc(d)+'">'+esc(d)+'</option>').join('')+'<option value="'+NEW_DEPARTMENT+'">+ Custom department</option>';
    select.value=names.includes(previous)||previous===NEW_DEPARTMENT?previous:'';
    $('department-suggestions').innerHTML=names.map(d=>'<option value="'+esc(d)+'"></option>').join('');
    $('shift-settings-panel').classList.toggle('hidden',!isAdmin());
    syncDepartmentFields();
  }
  $('shift-department').onchange=()=>{$('shift-error').textContent='';syncDepartmentFields();if($('shift-department').value===NEW_DEPARTMENT)$('shift-department-name').focus();};
  function validateDepartment(previous,name,people,departments){
    if(!name||name.length>80||name===NEW_DEPARTMENT)throw Error('Enter a department name (1–80 characters).');
    const names=departmentNames(people,departments);
    if(previous&&!names.includes(previous))throw Error('This department changed. Refresh and try again.');
    if(names.some(n=>n!==previous&&n.toLowerCase()===name.toLowerCase()))throw Error('Department name already exists. Select it from the dropdown.');
  }
  $('department-shift-form').onsubmit=async e=>{
    e.preventDefault();if(!isAdmin())return;
    const selected=$('shift-department').value,previous=selected===NEW_DEPARTMENT?null:selected;
    const name=$('shift-department-name').value.trim(),schedule=readScheduleInputs('shift'),apply=$('shift-apply-members').checked,error=$('shift-error');
    error.textContent='';
    if(state.departmentError){error.textContent='Department settings unavailable. Refresh or install the database upgrade.';return;}
    if(!selected){error.textContent='Select a department or Custom department.';return;}
    try{validateDepartment(previous,name,state.people,state.departments);}catch(err){error.textContent=err.message;return;}
    if(!schedule){error.textContent=scheduleError;return;}
    const count=state.people.filter(p=>p.active&&p.department===previous).length,rename=previous&&name!==previous;
    if((rename||apply&&count)&&!confirm((rename?'Rename '+previous+' to '+name+' for all assigned employees? ':'')+(apply&&count?'Apply '+scheduleLabel(schedule)+' to '+count+' active employee(s)? ':'')+'Previously recorded shift schedules will not change.'))return;
    const btn=$('shift-apply');btn.disabled=true;
    try{
      let updated;
      if(cloud)updated=requireData(await state.client.rpc('save_department_settings',{p_previous:previous,p_name:name,p_start:schedule.shift_start,p_end:schedule.shift_end,p_break:schedule.break_minutes,p_apply:apply}));
      else{
        const d=getDemo();validateDepartment(previous,name,d.people,d.departments);
        const targets=previous?d.people.filter(p=>p.department===previous):[];
        updated=0;
        for(const p of targets){p.department=name;if(apply&&p.active){Object.assign(p,schedule);updated++;}}
        d.departments=d.departments.filter(d=>d.name!==previous);
        d.departments.push({name,...schedule});saveDemo(d);
      }
      await loadData();render();
      $('shift-department').value=name;syncDepartmentFields();
      toast((rename?'Department renamed. ':'Department saved. ')+(updated?'Schedule updated for '+updated+' employee(s).':''));
    }catch(err){error.textContent=err.message;}finally{btn.disabled=state.departmentError||!$('shift-department').value;}
  };
  // Choosing a department with a saved or uniform schedule suggests its hours.
  // The administrator may still override an individual employee's schedule.
  $('employee-department').onchange=()=>{
    if(!isAdmin())return;
    const input=$('employee-form').elements.department,name=input.value.trim();
    const schedule=departmentSchedule(name);if(schedule)setScheduleInputs('employee-shift',schedule);
  };
  $('add-employee').onclick=()=>employeeDialog();
  $('close-dialog').onclick=()=>$('employee-dialog').close();
  function employeeDialog(id){
    if(!isAdmin())return;
    const form=$('employee-form');form.reset();$('employee-error').textContent='';
    const p=id?state.people.find(x=>x.id===id):null;
    form.elements.existing_id.value=p?.id||'';
    $('new-account-help').classList.toggle('hidden',!cloud||!!p);
    form.elements.employee_code.value=p?.employee_code||'';
    form.elements.full_name.value=p?.full_name||'';
    form.elements.department.value=p?.department||'';
    form.elements.hourly_rate.value=p?.hourly_rate??'';
    setScheduleInputs('employee-shift',scheduleOf(p)||SHIFT_PRESETS.office);
    form.elements.active.checked=p?.active??true;
    form.elements.active.disabled=p?.id===state.profile.id&&isAdmin();
    $('employee-modal-title').textContent=p?'Edit employee':'Add employee';
    $('employee-dialog').showModal();
  }
  $('employee-form').onsubmit=async e=>{
    e.preventDefault();if(!isAdmin())return;const f=e.target.elements,existing=f.existing_id.value;
    const row={id:existing||(cloud?null:crypto.randomUUID()),employee_code:f.employee_code.value.trim(),full_name:f.full_name.value.trim(),department:f.department.value.trim(),hourly_rate:Number(f.hourly_rate.value),active:f.active.checked};
    if(!row.employee_code||!row.full_name||!row.department){$('employee-error').textContent='Please fill all required fields.';return;}
    const schedule=readScheduleInputs('employee-shift');
    if(!schedule){$('employee-error').textContent=scheduleError;return;}
    Object.assign(row,schedule);
    const btn=e.target.querySelector('[type="submit"]');btn.disabled=true;
    const sessionId=state.profile.id;
    try{
      if(cloud){
        if(existing)requireData(await state.client.rpc('update_employee_with_schedule',{p_id:row.id,p_code:row.employee_code,p_name:row.full_name,p_department:row.department,p_rate:row.hourly_rate,p_active:row.active,p_start:row.shift_start,p_end:row.shift_end,p_break:row.break_minutes}));
        else {const data=await accountOperation({action:'create',employee:row});if(!data?.created)throw Error('Employee account was not created.');}
      }else{
        const d=getDemo();if(d.people.some(p=>p.id!==row.id&&p.employee_code.toUpperCase()===row.employee_code.toUpperCase()))throw Error('Employee code must be unique.');
        const p=d.people.find(x=>x.id===row.id);if(p)Object.assign(p,row);else d.people.push({...row,role:'employee'});saveDemo(d);
      }
      if(state.profile?.id!==sessionId||!isAdmin())return;
      $('employee-dialog').close();await loadData();render();toast('Employee saved. Share their Employee ID.');
    }catch(err){$('employee-error').textContent=err.message;}
    finally{btn.disabled=false;}
  };

  function closeActivation(){
    state.deviceRequests=[];$('device-request-list').innerHTML='';$('device-request-error').textContent='';
    if($('activation-dialog').open)$('activation-dialog').close();
  }
  $('close-activation').onclick=closeActivation;
  $('activation-dialog').addEventListener('close',()=>{state.deviceRequests=[];$('device-request-list').innerHTML='';$('device-request-error').textContent='';});
  $('device-requests').onclick=async()=>{
    if(!cloud||!isAdmin())return;
    $('activation-dialog').showModal();await refreshDeviceRequests();
  };
  $('refresh-requests').onclick=refreshDeviceRequests;
  async function refreshDeviceRequests(){
    if(!cloud||!isAdmin())return;
    const admin=state.profile.id;const btn=$('refresh-requests');btn.disabled=true;$('device-request-error').textContent='';
    try{
      const data=await accountOperation({action:'list'});
      if(state.profile?.id!==admin||!isAdmin()||!$('activation-dialog').open)return;
      state.deviceRequests=Array.isArray(data.requests)?data.requests:[];
      $('device-request-list').innerHTML=state.deviceRequests.length?state.deviceRequests.map(r=>'<div class="notice"><b>'+esc(r.full_name)+' · '+esc(r.employee_code)+'</b><p style="overflow-wrap:anywhere">Device: '+esc(r.request_id)+'</p><p>Requested '+esc(time(r.created_at))+'</p><button class="btn primary full" type="button" data-device-approve="'+esc(r.request_id)+'">Approve device</button></div>').join(''):'<p class="muted">No pending device requests.</p>';
    }catch(err){$('device-request-error').textContent=err.message;}finally{btn.disabled=false;}
  }
  async function approveDevice(id,btn){
    const r=state.deviceRequests.find(x=>x.request_id===id);
    if(!cloud||!isAdmin()||!r||btn.disabled)return;
    if(!confirm('Approve the private device for '+r.full_name+' ('+r.employee_code+')? Confirm their identity in person and match the entire device reference '+r.request_id+' on their screen.'))return;
    btn.disabled=true;
    try{const data=await accountOperation({action:'approve',request_id:id});if(!data?.approved)throw Error('Request not approved. Refresh.');toast('Device approved. Ask the employee to check approval.');await refreshDeviceRequests();}
    catch(err){$('device-request-error').textContent=err.message;}finally{btn.disabled=false;}
  }

  // Required browser-side matching. Cloud templates are obtained only by the authenticated owner.
  const accountKey=()=> (cloud?config.SUPABASE_URL:'demo')+':'+state.profile?.id;
  const faceKey=()=> 'timeworks-face-v2:'+accountKey();
  const demoFaceKey=id=>'timeworks-face-v2:demo:'+id;
  const legacyFaceKey=()=> 'timeworks-face-v1:'+accountKey();
  function hasFace(){return !!state.profile&&state.faceEnrolled;}
  function faceMessage(msg,bad=false){$('face-message').textContent=msg;$('face-message').style.color=bad?'#b23535':'';}
  function punchMessage(msg,bad=false){$('punch-message').textContent=msg;$('punch-message').className='notice'+(bad?' bad':'');}
  // Non-extractable WebCrypto key and encrypted template are scoped to this browser/account.
  // IndexedDB is not a substitute for authenticated server identity; never use plaintext fallback.
  function openFaceVault(){
    return new Promise((resolve,reject)=>{
      if(!window.indexedDB||!crypto.subtle){reject(Error('Secure device storage is unavailable. Use a supported HTTPS browser.'));return;}
      const req=window.indexedDB.open('timeworks-face-vault',1);
      req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('enrollments'))req.result.createObjectStore('enrollments');};
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(Error('Unable to access local enrollment storage.'));
      req.onblocked=()=>reject(Error('Close other TimeWorks tabs and retry.'));
    });
  }
  async function vaultOperation(key,mode,operation){
    const db=await openFaceVault();
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction('enrollments',mode),store=tx.objectStore('enrollments');
      const req=operation(store,key);
      tx.oncomplete=()=>resolve(req.result);
      tx.onerror=tx.onabort=()=>reject(Error('Unable to read or write local face enrollment.'));
    });}finally{db.close();}
  }
  const vaultRead=key=>vaultOperation(key,'readonly',(store,k)=>store.get(k));
  const vaultWrite=(key,value)=>vaultOperation(key,'readwrite',(store,k)=>store.add(value,k));
  const vaultUpdate=(key,value)=>vaultOperation(key,'readwrite',(store,k)=>store.put(value,k));
  const vaultDelete=key=>vaultOperation(key,'readwrite',(store,k)=>store.delete(k));
  const localEnrollmentId=saved=>saved?.enrollmentId||'existing-local';
  async function refreshEnrollmentList(){
    state.enrollmentList=[];state.enrollmentListError=false;
    if(!isAdmin())return;
    const identity=state.profile.id;
    try{
      let rows;
      if(cloud)rows=requireData(await state.client.rpc('list_face_enrollments'))||[];
      else rows=(await Promise.all(state.people.map(async p=>{
        const saved=await vaultRead(demoFaceKey(p.id));
        return saved?{user_id:p.id,enrollment_id:localEnrollmentId(saved),approved:saved.approved===true||p.role==='admin'}:null;
      }))).filter(Boolean);
      if(isAdmin()&&state.profile.id===identity)state.enrollmentList=rows;
    }catch{if(isAdmin()&&state.profile.id===identity)state.enrollmentListError=true;}
  }
  async function refreshEnrollment(){
    state.faceEnrolled=false;state.facePending=false;state.faceLegacy=false;state.faceStoreError=false;state.enrollmentId=null;
    if(!state.profile)return;
    const key=faceKey(),identity=state.profile.id;
    try{
      if(cloud){
        const enrolled=requireData(await state.client.rpc('face_enrollment_status'));
        if(state.profile?.id===identity){state.enrollmentId=enrolled?.enrollment_id||null;state.faceEnrolled=!!state.enrollmentId;state.facePending=state.faceEnrolled&&enrolled.approved!==true;}
      }else{
        try{state.faceLegacy=!!localStorage.getItem(legacyFaceKey());}catch{}
        const saved=await vaultRead(key);
        if(state.profile?.id===identity){state.faceEnrolled=!!saved;state.enrollmentId=saved?localEnrollmentId(saved):null;state.facePending=!!saved&&saved.approved!==true&&!isAdmin();}
      }
    }catch{if(state.profile?.id===identity)state.faceStoreError=true;}
    await refreshEnrollmentList();
  }
  async function approveEnrollment(id,enrollmentId,btn){
    if(!isAdmin()||state.busy)return;
    const target=state.people.find(p=>p.id===id),pending=state.enrollmentList.find(p=>p.user_id===id&&p.enrollment_id===enrollmentId&&!p.approved);
    if(!target?.active||!pending){toast('Refresh the employee directory first.');return;}
    if(!confirm('Approve face enrollment for '+target.full_name+' ('+target.employee_code+')? Confirm only if you personally verified their identity and supervised this exact enrollment. Otherwise reset it and supervise a new enrollment.'))return;
    if(btn)btn.disabled=true;
    try{
      if(cloud)requireData(await state.client.rpc('approve_face_enrollment',{p_user_id:id,p_enrollment_id:enrollmentId}));
      else{
        const key=demoFaceKey(id),saved=await vaultRead(key);
        if(!saved||localEnrollmentId(saved)!==enrollmentId||saved.approved===true)throw Error('Enrollment changed. Refresh first.');
        await vaultUpdate(key,{...saved,approved:true,approvedBy:state.profile.id,approvedAt:new Date().toISOString()});
      }
      await refreshEnrollment();if(isAdmin()){render();toast('Face enrollment approved for '+target.full_name+'.');}
    }catch(e){toast(e.message);}finally{if(btn)btn.disabled=false;}
  }
  async function resetEnrollment(id,enrollmentId,btn){
    if(!isAdmin()||state.busy)return;
    const target=state.people.find(p=>p.id===id),current=state.enrollmentList.find(p=>p.user_id===id&&p.enrollment_id===enrollmentId);
    if(!target||!current){toast('Refresh the employee directory first.');return;}
    if(!confirm('Reset face enrollment for '+target.full_name+'? The existing template will be deleted; attendance records and snapshots remain. The employee must enroll again.'))return;
    if(btn)btn.disabled=true;
    try{
      if(cloud)requireData(await state.client.rpc('reset_face_enrollment',{p_user_id:id,p_enrollment_id:enrollmentId}));
      else{
        const key=demoFaceKey(id),saved=await vaultRead(key);
        if(!saved||localEnrollmentId(saved)!==enrollmentId||(!isAdmin()&&saved.approved!==true))throw Error('Enrollment changed or awaiting approval. Refresh first.');
        await vaultDelete(key);try{localStorage.removeItem('timeworks-face-v1:demo:'+id);}catch{}
      }
      await refreshEnrollment();
      if(isAdmin()){render();toast('Face enrollment reset for '+target.full_name+'.');}
    }catch(e){toast(e.message);}
    finally{if(btn)btn.disabled=false;}
  }
  function stopCamera(){
    hideChallenge();
    if(state.stream){state.stream.getTracks().forEach(track=>track.stop());state.stream=null;}
    const video=$('camera');video.srcObject=null;video.parentElement.classList.remove('on');$('camera-placeholder').classList.remove('hidden');$('camera-guide').classList.add('hidden');$('camera-toggle').textContent='Enable camera';
    if(state.profile)renderClock();
  }
  $('camera-toggle').onclick=async()=>{
    if(state.busy)return;
    if(state.stream){stopCamera();return;}
    if(!$('face-consent').checked){faceMessage('Please confirm the face verification notice before enabling the camera.',true);return;}
    if(!navigator.mediaDevices?.getUserMedia){faceMessage('Camera access requires HTTPS or localhost in a supported browser.',true);return;}
    try{
      const current=state.profile.id;
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:640},height:{ideal:480}},audio:false});
      if(state.view!=='clock'||state.profile?.id!==current||!$('face-consent').checked){stream.getTracks().forEach(t=>t.stop());return;}
      state.stream=stream;
      stream.getTracks().forEach(track=>track.addEventListener('ended',()=>{if(state.stream===stream){stopCamera();faceMessage('Camera disconnected. Re-enable it or contact your administrator.',true);}}));
      $('camera').srcObject=stream;await $('camera').play();
      if(state.stream!==stream||state.view!=='clock'||state.profile?.id!==current||!$('face-consent').checked){stream.getTracks().forEach(t=>t.stop());return;}
      $('camera').parentElement.classList.add('on');$('camera-placeholder').classList.add('hidden');$('camera-guide').classList.remove('hidden');$('camera-toggle').textContent='Disable camera';renderClock();faceMessage('Position your own face within the frame in good lighting.');
    }catch(e){stopCamera();faceMessage('Camera unavailable: '+e.message,true);}
  };
  $('face-consent').onchange=()=>{if(!$('face-consent').checked){stopCamera();faceMessage('Camera disabled. Contact your administrator if you cannot use face verification.');}else renderClock();};
  ['loadeddata','emptied'].forEach(event=>$('camera').addEventListener(event,()=>{if(state.profile)renderClock();}));
  async function models(){
    if(!state.models)state.models=(async()=>{
      if(!window.faceapi)await script('https://cdn.jsdelivr.net/npm/face-api.js@0.22.2/dist/face-api.min.js');
      const base='https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@0.22.2/weights';
      await Promise.all([faceapi.nets.tinyFaceDetector.loadFromUri(base),faceapi.nets.faceLandmark68Net.loadFromUri(base),faceapi.nets.faceRecognitionNet.loadFromUri(base)]);
    })().catch(e=>{state.models=null;throw e;});
    return state.models;
  }
  function snapshotCrop(frame,box){
    const {x,y,width,height}=box;
    if(![x,y,width,height].every(Number.isFinite)||width<=0||height<=0)throw Error('Face position could not be captured.');
    const size=Math.min(frame.width,frame.height,Math.max(width,height)*1.35);
    const left=Math.max(0,Math.min(frame.width-size,x+width/2-size/2));
    const top=Math.max(0,Math.min(frame.height-size,y+height/2-size/2));
    if(size<1)throw Error('Face crop was empty.');
    const crop=document.createElement('canvas');crop.width=240;crop.height=240;
    const ctx=crop.getContext('2d');if(!ctx)throw Error('Camera image capture is unavailable.');
    ctx.drawImage(frame,left,top,size,size,0,0,240,240);
    for(const quality of [.75,.55,.35]){
      const encoded=crop.toDataURL('image/jpeg',quality).split(',')[1];
      if(photoIsValid(encoded))return encoded;
    }
    throw Error('Unable to save a compact face snapshot. Try again.');
  }
  async function scanFace(enrolling=false){
    if(!$('face-consent').checked||!state.stream||$('camera').readyState<2)throw Error('Enable your camera and confirm the verification notice first.');
    faceMessage('Loading face models and analyzing the camera locally…');await models();
    const camera=$('camera');
    if(!state.stream||!$('face-consent').checked||camera.readyState<2||!camera.videoWidth||!camera.videoHeight)throw Error('Camera was stopped or is not ready.');
    // Freeze one frame: matching and the saved crop refer to the exact same image.
    const frame=document.createElement('canvas'),scale=Math.min(1,640/Math.max(camera.videoWidth,camera.videoHeight));
    frame.width=Math.max(1,Math.round(camera.videoWidth*scale));frame.height=Math.max(1,Math.round(camera.videoHeight*scale));
    const ctx=frame.getContext('2d');if(!ctx)throw Error('Camera image capture is unavailable.');
    ctx.drawImage(camera,0,0,frame.width,frame.height);
    const detections=await faceapi.detectAllFaces(frame,new faceapi.TinyFaceDetectorOptions({inputSize:320,scoreThreshold:enrolling?.5:.65})).withFaceLandmarks().withFaceDescriptors();
    if(detections.length!==1)throw Error('Exactly one face must be in the frame. Reposition yourself and try again.');
    const box=detections[0].detection.box;
    if(box.width<(enrolling?70:90))throw Error('Move closer to the camera and try again.');
    const sample=Array.from(detections[0].descriptor);
    if(sample.length!==128||!sample.every(Number.isFinite))throw Error('Face scan failed. Try again in good lighting.');
    return {sample,frame,box,landmarks:detections[0].landmarks};
  }
  // Basic active motion challenge. It is deliberately not called certified liveness:
  // browser-side landmarks and descriptors can be spoofed or bypassed.
  const pointDistance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  function motionMetrics(landmarks){
    const points=landmarks?.positions;
    if(!points||points.length!==68||!points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)))throw Error('Face landmarks unavailable. Try again in good lighting.');
    const eye=(i)=>{
      const width=pointDistance(points[i],points[i+3]);
      return width>1?(pointDistance(points[i+1],points[i+5])+pointDistance(points[i+2],points[i+4]))/(2*width):NaN;
    };
    const left=(points[36].x+points[39].x)/2,right=(points[42].x+points[45].x)/2,span=right-left;
    const ear=(eye(36)+eye(42))/2,yaw=(points[30].x-(left+right)/2)/span;
    if(span<15||!Number.isFinite(ear)||!Number.isFinite(yaw))throw Error('Position your face straight in the camera and try again.');
    return {ear,yaw};
  }
  function showChallenge(text){$('live-challenge').textContent=text;$('live-challenge').classList.remove('hidden');}
  function hideChallenge(){$('live-challenge').textContent='';$('live-challenge').classList.add('hidden');}
  function requireMatch(sample,reference){
    const distance=Math.sqrt(sample.reduce((s,x,i)=>s+(x-reference[i])**2,0));
    if(!Number.isFinite(distance)||distance>.5)throw Error('Face comparison did not match. Try again or contact your administrator.');
  }
  async function runLiveChallenge(reference=null){
    const identity=state.profile?.id,stream=state.stream;
    const check=()=>{if(!state.profile||state.profile.id!==identity||state.view!=='clock'||!stream||state.stream!==stream||!$('face-consent').checked||$('camera').readyState<2)throw Error('Live face check cancelled.');};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,120));
    showChallenge('Look straight at the camera with both eyes open.');
    check();const initial=await scanFace();check();
    if(reference)requireMatch(initial.sample,reference);
    const enrolled=reference||initial.sample,base=motionMetrics(initial.landmarks);
    if(base.ear<.16||Math.abs(base.yaw)>.36)throw Error('Start with both eyes open and face straight toward the camera.');
    const random=crypto.getRandomValues(new Uint8Array(2)),dir=random[0]%2===0?1:-1;
    // Preview is mirrored, so positive sensor x corresponds to preview left.
    const turn=dir===1?'left':'right';
    const steps=random[1]%2===0?['eyes','turn']:['turn','eyes'];
    let latest=initial;
    async function waitFor(prompt,predicate){
      showChallenge(prompt);
      const deadline=Date.now()+15000;
      let consecutive=0;
      for(let attempt=0;attempt<80&&Date.now()<deadline;attempt++){
        await pause();check();
        const frame=await scanFace();check();
        requireMatch(frame.sample,enrolled);requireMatch(frame.sample,initial.sample);
        const motion=motionMetrics(frame.landmarks);
        consecutive=predicate(motion)?consecutive+1:0;
        if(consecutive>=2){latest=frame;return;}
      }
      throw Error('Live face check timed out. Follow each movement and retry.');
    }
    for(let i=0;i<steps.length;i++){
      const step=steps[i],prefix='Step '+(i+1)+' of 2 — ';
      if(step==='eyes')await waitFor(prefix+'Close both eyes and hold until instructed.',m=>m.ear<Math.min(.17,base.ear*.65)&&Math.abs(m.yaw-base.yaw)<.18);
      else await waitFor(prefix+'Gently turn your nose toward the '+turn+' side of the preview and hold.',m=>dir*(m.yaw-base.yaw)>.19&&m.ear>=Math.max(.15,base.ear*.72));
      await waitFor('Return to looking straight at the camera with both eyes open.',m=>Math.abs(m.yaw-base.yaw)<.1&&m.ear>=Math.max(.15,base.ear*.78));
    }
    showChallenge('Motion check completed.');
    return latest;
  }
  async function encryptTemplate(desc,account){
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const payload=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(account)},key,new TextEncoder().encode(JSON.stringify(desc)));
    return {version:2,key,iv,payload};
  }
  async function decryptTemplate(saved,account){
    try{
      const data=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:saved.iv,additionalData:new TextEncoder().encode(account)},saved.key,saved.payload)));
      if(!Array.isArray(data)||data.length!==128||!data.every(Number.isFinite))throw Error('Invalid template');return data;
    }catch{throw Error('Local enrollment cannot be opened. Enroll again with supervision.');}
  }
  $('enroll').onclick=async()=>{
    if(state.busy||!state.profile||state.view!=='clock')return;
    if(hasFace()){faceMessage('Face already enrolled. Contact your administrator for a reset.',true);return;}
    if(cloud&&state.faceStoreError){faceMessage('Cloud enrollment is unavailable. Ask your administrator to install the database upgrade.',true);return;}
    state.busy=true;renderClock();
    const key=faceKey(),old=legacyFaceKey(),stream=state.stream,identity=state.profile.id;
    try{
      // An earlier demo enrollment is locked too, even if the UI is stale.
      if(!cloud&&await vaultRead(key))throw Error('Already enrolled. Contact your administrator for a reset.');
      showChallenge("Look straight at the camera. Hold still for a moment.");
      const {sample}=await scanFace(true);
      if(state.view!=='clock'||!stream||stream!==state.stream||state.profile?.id!==identity||!$('face-consent').checked)throw Error('Enrollment was cancelled.');
      if(cloud){
        const saved=requireData(await state.client.rpc('enroll_face_once',{p_template:sample}));
        if(!saved?.enrollment_id)throw Error('Cloud enrollment did not return a confirmation.');
        // Previous local-only enrollments are superseded by the new cloud enrollment.
        try{await vaultDelete(key);localStorage.removeItem(old);}catch{}
      }else{
        const encoded=await encryptTemplate(sample,key);encoded.enrollmentId=crypto.randomUUID();encoded.approved=isAdmin();
        await vaultWrite(key,encoded);try{localStorage.removeItem(old);}catch{}
      }
      if(state.profile?.id===identity){
        await refreshEnrollment();
        if(isAdmin())renderEmployees();
        faceMessage(state.facePending?'Enrollment saved. Wait for your administrator to approve it after supervising your identity.':'Enrollment saved and locked. Only an administrator can reset it.');toast(state.facePending?'Face enrollment submitted for approval.':'Face enrollment saved.');
      }
    }catch(e){faceMessage(e.message,true);if(state.profile?.id===identity)await refreshEnrollment();}
    finally{hideChallenge();state.busy=false;if(state.profile)renderClock();}
  };
  async function verifyFace(){
    let reference,enrollmentId;
    if(cloud){
      const saved=requireData(await state.client.rpc('get_my_face_template'));
      if(!saved?.enrollment_id){await refreshEnrollment();throw Error(state.facePending?'Awaiting administrator approval. Refresh after approval.':'Face enrollment has been reset or is missing. Enroll again.');}
      reference=saved.template;enrollmentId=saved.enrollment_id;
      if(!Array.isArray(reference)||reference.length!==128||!reference.every(Number.isFinite))throw Error('Cloud face enrollment could not be read. Contact your administrator.');
    }else{
      const key=faceKey(),saved=await vaultRead(key);
      if(!saved){state.faceEnrolled=false;state.enrollmentId=null;throw Error('Enroll your face on this device first.');}
      if(saved.approved!==true&&!isAdmin())throw Error('Awaiting administrator approval. Refresh after approval.');
      reference=await decryptTemplate(saved,key);enrollmentId=localEnrollmentId(saved);
    }
    const {frame,box}=await runLiveChallenge(reference);
    const photo=snapshotCrop(frame,box);
    faceMessage('Face and motion check matched. Saving attendance snapshot.');return {photo,enrollmentId};
  }
  async function punch(action){
    if(state.busy)return;
    if(!state.profile?.active||state.view!=='clock'){punchMessage('Open your active account time clock first.',true);return;}
    const method='local_face';
    if(action==='in'&&openShift()||action==='out'&&!openShift()){punchMessage('Refresh the time clock and try again.',true);return;}
    state.busy=true;renderClock();$('punch-message').classList.add('hidden');
    const identity=state.profile.id,stream=state.stream;
    try{
      if(!hasFace())throw Error('Enroll your face first.');
      if(state.facePending)throw Error('Awaiting administrator approval. Refresh after approval.');
      if(!stream||!$('face-consent').checked||$('camera').readyState<2)throw Error('Enable the camera and confirm the face verification notice.');
      const {photo,enrollmentId}=await verifyFace();
      if(state.profile?.id!==identity||!state.profile.active||state.view!=='clock'||state.stream!==stream||!$('face-consent').checked||$('camera').readyState<2)throw Error('Punch cancelled.');
      if(cloud){requireData(await state.client.rpc('record_attendance_punch',{p_action:action,p_method:method,p_photo_b64:photo,p_enrollment_id:enrollmentId}));}
      else{
        const saved=await vaultRead(faceKey());if(!saved||localEnrollmentId(saved)!==enrollmentId||(!isAdmin()&&saved.approved!==true))throw Error('Enrollment changed or awaiting approval. Refresh first.');
        const d=getDemo(),active=d.records.find(r=>r.user_id===identity&&!r.time_out);
        const stamp=new Date().toISOString();let record;
        if(action==='in'){if(active)throw Error('You already have an open shift.');record={id:crypto.randomUUID(),user_id:identity,time_in:stamp,time_out:null,status:'pending',hourly_rate:d.people.find(p=>p.id===identity).hourly_rate,...scheduleOf(d.people.find(p=>p.id===identity)),in_method:method};d.records.unshift(record);}
        else{if(!active)throw Error('No open shift to close.');active.time_out=stamp;active.out_method=method;record=active;}
        d.photos.push({attendance_id:record.id,punch:action,photo_b64:photo,captured_at:stamp});
        saveDemo(d);
      }
      await loadData();render();punchMessage(action==='in'?'Time in recorded. Have a productive shift!':'Time out recorded. Your completed shift is pending review.');toast('Attendance and snapshot saved.');
    }catch(e){punchMessage(e.message,true);}
    finally{hideChallenge();state.busy=false;if(state.profile)renderClock();}
  }
  $('time-in').onclick=()=>punch('in');$('time-out').onclick=()=>punch('out');
  window.addEventListener('pagehide',stopCamera);
  init().catch(e=>{$('login').classList.remove('hidden');$('login-error').textContent=e.message;});
})();
