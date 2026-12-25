// Shared-phone kiosk API: the privileged key never reaches the browser.
// Every request presents a high-entropy, revocable kiosk credential; no employee auth account.
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
const ORIGIN="https://drgnmichaeldelosreyes-boop.github.io";
const cors={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store","Content-Type":"application/json","Vary":"Origin"};
const respond=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
const fail=(error:string,status=400)=>respond({error},status);
const digest=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");
const uuid=(s:unknown):s is string=>typeof s==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(req.headers.get("origin")&&req.headers.get("origin")!==ORIGIN)return fail("Origin not allowed.",403);
  if(req.method!=="POST")return fail("Method not allowed.",405);
  try{
    if(Number(req.headers.get("content-length")||0)>104000)return fail("Request too large.",413);
    const raw=await req.text();if(raw.length>104000)return fail("Request too large.",413);
    let b:any;try{b=JSON.parse(raw);}catch{return fail("Invalid request.");}
    if(!b||typeof b!=="object"||Array.isArray(b))return fail("Invalid request.");
    if(!["ping","lookup","punch"].includes(b.action))return fail("This operation is no longer available. Refresh TimeWorks.",410);
    if(typeof b.kiosk_token!=="string"||! /^[0-9a-f]{64}$/.test(b.kiosk_token))return fail("Kiosk is not authorized.",401);
    const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!url||!key)return fail("Kiosk service unavailable.",503);
    const service=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    const token=await digest(b.kiosk_token);
    let rpc:string,params:Record<string,unknown>={p_token_hash:token};
    if(b.action==="ping")rpc="kiosk_ping";
    else{
      const code=typeof b.employee_code==="string"?b.employee_code.trim():"";
      if(!code||code.length>30)return fail("Enter a valid Employee ID.");
      params.p_employee_code=code;
      if(b.action==="lookup")rpc="kiosk_lookup";
      else{
        if(!uuid(b.employee_id)||!["in","out"].includes(b.punch)||!(b.open_shift_id===null||uuid(b.open_shift_id))||
          typeof b.photo!=="string"||b.photo.length<8||b.photo.length>100000||!b.photo.startsWith("/9j/")||! /^[A-Za-z0-9+/]+={0,2}$/.test(b.photo))
          return fail("Invalid attendance snapshot or selection.");
        rpc="kiosk_punch";
        Object.assign(params,{p_employee_id:b.employee_id,p_action:b.punch,p_open_shift_id:b.open_shift_id,p_photo_b64:b.photo});
      }
    }
    const {data,error}=await service.rpc(rpc,params);
    if(error){
      if(error.message.includes("Kiosk is not authorized"))return fail("Kiosk is not authorized. Ask a manager to set up this phone.",401);
      if(error.code==="P0001")return fail(error.message,409);
      return fail("Kiosk operation could not complete. Enter the Employee ID again before retrying.",503);
    }
    return respond({data});
  }catch{return fail("Kiosk service is temporarily unavailable.",503);}
});
