// Server-side only. The privileged key is provided by the Supabase Edge runtime.
// The public activation route authenticates a high-entropy single-use activation code;
// administrative routes explicitly validate the user's JWT and role.
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
const ORIGIN = "https://drgnmichaeldelosreyes-boop.github.io";
const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Content-Type": "application/json",
  "Vary": "Origin"
};
const response = (body: unknown, status=200) => new Response(JSON.stringify(body),{status,headers:cors});
const fail = (message: string, status=400) => response({error:message},status);
const authOptions = {persistSession:false,autoRefreshToken:false,detectSessionInUrl:false};
const hex = (bytes: Uint8Array) => Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const digest = async (s:string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))));
const randomHex = (size:number) => hex(crypto.getRandomValues(new Uint8Array(size)));
const normalizedCode = (s:unknown) => typeof s==="string"?s.trim().toUpperCase():"";
const validUuid = (s:unknown):s is string => typeof s==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const alphabet="23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const newActivationCode=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>alphabet[b&31]).join("");
const invalidCode="Invalid or expired activation code. Ask your administrator for a new code.";
const minutes = (s:string) => Number(s.slice(0,2))*60+Number(s.slice(3,5));
const timeValid = (s:unknown):s is string => typeof s==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(s);

Deno.serve(async (req:Request)=>{
  if(req.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
  const origin=req.headers.get("origin");
  if(origin&&origin!==ORIGIN) return fail("Origin not allowed.",403);
  if(req.method!=="POST")return fail("Method not allowed.",405);
  try {
    const len=Number(req.headers.get("content-length")||0);
    if(len>4096)return fail("Request too large.",413);
    const raw=await req.text();
    if(raw.length>4096)return fail("Request too large.",413);
    let body:any;
    try{body=JSON.parse(raw);}catch{return fail("Invalid request.");}
    if(!body||typeof body!=="object"||Array.isArray(body))return fail("Invalid request.");
    const url=Deno.env.get("SUPABASE_URL"), serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), anonKey=Deno.env.get("SUPABASE_ANON_KEY");
    if(!url||!serviceKey||!anonKey)return fail("Account service is not configured.",503);
    const service=createClient(url,serviceKey,{auth:authOptions});
    if(body.action==="activate"){
      const employee=normalizedCode(body.employee_code);
      const code=typeof body.activation_code==="string"?body.activation_code.replace(/[\s-]/g,"").toUpperCase():"";
      if(!employee||employee.length>30||! /^[2-9A-HJ-NP-Z]{16}$/.test(code))return fail(invalidCode,401);
      const {data:id,error}=await service.rpc("consume_employee_activation",{p_employee_code:employee,p_code_hash:await digest(code)});
      if(error)return fail("Activation is temporarily unavailable.",503);
      if(!id)return fail(invalidCode,401);
      const {data:profile}=await service.from("profiles").select("id,role,active,employee_code").eq("id",id).maybeSingle();
      if(!profile?.active||profile.role!=="employee"||normalizedCode(profile.employee_code)!==employee)return fail(invalidCode,401);
      const {data:authUser,error:authError}=await service.auth.admin.getUserById(id);
      if(authError||!authUser.user?.email)return fail("Activation could not finish. Ask your administrator for a new code.",409);
      const {data:link,error:linkError}=await service.auth.admin.generateLink({type:"magiclink",email:authUser.user.email});
      if(linkError||!link?.properties?.hashed_token||link.user?.id!==id)return fail("Activation could not finish. Ask your administrator for a new code.",409);
      return response({token_hash:link.properties.hashed_token});
    }
    if(!["create","issue"].includes(body.action))return fail("Unknown operation.");
    const token=req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if(!token)return fail("Administrator sign-in required.",401);
    const {data:actor,error:authError}=await service.auth.getUser(token);
    if(authError||!actor.user)return fail("Administrator sign-in required.",401);
    const {data:admin,error:adminError}=await service.from("profiles").select("id,role,active").eq("id",actor.user.id).maybeSingle();
    if(adminError||admin?.role!=="admin"||!admin.active)return fail("Administrator required.",403);

    async function issueCode(id:string){
      const secret=newActivationCode();
      const {data:expires,error}=await service.rpc("issue_employee_activation",{p_user_id:id,p_admin_id:admin.id,p_code_hash:await digest(secret)});
      if(error||!expires)return null;
      return {code:secret.match(/.{4}/g)!.join("-"),expires_at:expires};
    }
    if(body.action==="issue"){
      if(!validUuid(body.user_id))return fail("Invalid employee account.");
      const activation=await issueCode(body.user_id);
      if(!activation)return fail("Choose an active employee. Activation code could not be issued.",409);
      return response({activation});
    }
    let id:string;
      const p=body.employee;
      if(!p||typeof p!=="object")return fail("Enter employee details.");
      const code=normalizedCode(p.employee_code), name=typeof p.full_name==="string"?p.full_name.trim():"", department=typeof p.department==="string"?p.department.trim():"";
      if(!code||code.length>30||!name||name.length>100||!department||department.length>80||
         typeof p.hourly_rate!=="number"||!Number.isFinite(p.hourly_rate)||p.hourly_rate<0||p.hourly_rate>100000||
         typeof p.active!=="boolean"||!timeValid(p.shift_start)||!timeValid(p.shift_end)||p.shift_start===p.shift_end||
         !Number.isInteger(p.break_minutes)||p.break_minutes<0||p.break_minutes>(minutes(p.shift_end)-minutes(p.shift_start)+1440)%1440)
        return fail("Check the employee ID, name, department, hourly rate and shift schedule.");
      // Auth account uses a generated internal mailbox name and a random, never
      // displayed password. No email is sent or expected. Public signup stays off.
      const email="employee-"+crypto.randomUUID()+"@timeworks.invalid";
      const password="Tw!"+randomHex(32)+"aA9";
      const {data:newUser,error:createError}=await service.auth.admin.createUser({email,password,email_confirm:true});
      if(createError||!newUser.user)return fail("Employee account could not be created. Contact your administrator.",409);
      id=newUser.user.id;
      // Existing RPC rechecks administrator permissions at mutation time.
      const scoped=createClient(url,anonKey,{auth:authOptions,global:{headers:{Authorization:"Bearer "+token}}});
      const {error:profileError}=await scoped.rpc("create_employee_with_schedule",{
        p_id:id,p_code:code,p_name:name,p_department:department,p_rate:p.hourly_rate,p_active:p.active,
        p_start:p.shift_start,p_end:p.shift_end,p_break:p.break_minutes
      });
      if(profileError){
        // Delete only the Auth account created by this request if it has no profile.
        // If a network error occurred after commit, keep the linked account.
        const {data:existing,error:lookupError}=await service.from("profiles").select("id").eq("id",id).maybeSingle();
        if(!lookupError&&!existing)await service.auth.admin.deleteUser(id);
        if(!existing)return fail(profileError.code==="23505"?"Employee ID is already in use.":"Employee profile could not be saved.",409);
      }
    const activation=p.active?await issueCode(id):null;
    return response({created:true,activation,warning:p.active&&!activation?"Employee created. Generate an activation code from the employee list.":null});
  }catch{
    return fail("Account service is temporarily unavailable. Try again.",503);
  }
});
