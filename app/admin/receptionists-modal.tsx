"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

type Account = {id:number; first_name:string; last_name:string|null; email:string; phone:string|null; is_active:number|boolean};
type Accounts = {limit:number; active:number; remaining:number; accounts:Account[]};
type Credentials = {email:string; temporaryPassword:string};

export default function ReceptionistsModal({business,onClose,onChanged}:{business:{id:number;name:string};onClose:()=>void;onChanged:()=>void}) {
  const url="/api/admin/businesses/"+business.id+"/receptionists";
  const [data,setData]=useState<Accounts|null>(null);
  const [error,setError]=useState("");
  const [saving,setSaving]=useState(false);
  const [credentials,setCredentials]=useState<Credentials|null>(null);
  const load=useCallback(async()=>{
    try {
      const response=await fetch(url,{credentials:"include",cache:"no-store"});
      const body=await response.json();
      if(!response.ok) throw new Error(body.message||"Could not load receptionists");
      setData(body);
    }catch(e){setError(e instanceof Error?e.message:"Could not load receptionists");}
  },[url]);
  useEffect(()=>{void load();},[load]);
  async function mutate(path:string,method:string,body:object) {
    setSaving(true);setError("");
    try {
      const response=await fetch(path,{method,credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      const result=await response.json();
      if(!response.ok) throw new Error(result.message||"Request failed");
      if(result.temporaryPassword) setCredentials({email:result.email,temporaryPassword:result.temporaryPassword});
      await load();onChanged();return true;
    }catch(e){setError(e instanceof Error?e.message:"Request failed");return false;}
    finally{setSaving(false);}
  }
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget;
    if(await mutate(url,"POST",Object.fromEntries(new FormData(form)))) form.reset();
  }
  async function change(account:Account,action:"ACTIVATE"|"DEACTIVATE"|"RESET_PASSWORD"){
    const description=action==="RESET_PASSWORD"?"Reset the password and revoke existing sessions":action==="DEACTIVATE"?"Deactivate and revoke access":"Reactivate";
    if(window.confirm(description+" for "+account.email+"?")) await mutate(url+"/"+account.id,"PATCH",{action});
  }
  const blocked=saving||credentials!==null;
  return <div className="modal-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="receptionist-title" className="modal-card wide-modal">
    <div className="modal-heading"><div><h2 id="receptionist-title">{business.name} receptionists</h2><p>Scheduling accounts with no finance or business administration access.</p></div>
      <button aria-label="Close" disabled={blocked} onClick={onClose}>×</button></div>
    {error&&<div role="alert" className="notice-error">{error}</div>}
    {credentials&&<div className="admin-note" role="status"><strong>Temporary login — share securely</strong><p>{credentials.email}</p><p><code>{credentials.temporaryPassword}</code></p><p>This password will not be shown again.</p><div className="row-actions"><button className="action-button action-edit" onClick={()=>void navigator.clipboard.writeText(credentials.email+"\n"+credentials.temporaryPassword).catch(()=>setError("Copy the credentials manually."))}>Copy credentials</button><button className="action-button" onClick={()=>setCredentials(null)}>Done</button></div></div>}
    {data?<><p><strong>{data.active} / {data.limit}</strong> active · {data.remaining} available</p>
    <div className="staff-list">{data.accounts.length===0?<p>No receptionist accounts yet.</p>:data.accounts.map(a=><div className="staff-row" key={a.id}>
      <span className="staff-avatar">{a.first_name.slice(0,1).toUpperCase()}</span><div className="staff-info"><strong>{a.first_name} {a.last_name}</strong><small>{a.email}</small></div>
      <span className={a.is_active?"status-pill active-status":"status-pill inactive-status"}>{a.is_active?"Active":"Inactive"}</span>
      <div className="staff-actions">{a.is_active&&<button className="action-button action-reset" disabled={blocked} onClick={()=>void change(a,"RESET_PASSWORD")}>Reset password</button>}
      <button className="action-button action-danger" disabled={blocked||(!a.is_active&&data.remaining===0)} onClick={()=>void change(a,a.is_active?"DEACTIVATE":"ACTIVATE")}>{a.is_active?"Deactivate":"Reactivate"}</button></div>
    </div>)}</div>
    <form className="modal-form staff-create" onSubmit={create}><div className="form-section-title">ADD RECEPTIONIST</div>
      <div className="form-grid"><label>First name<input name="firstName" maxLength={100} required disabled={blocked}/></label><label>Last name<input name="lastName" maxLength={100} disabled={blocked}/></label></div>
      <div className="form-grid"><label>Login email<input name="email" type="email" maxLength={150} required disabled={blocked}/></label><label>Phone<input name="phone" maxLength={30} disabled={blocked}/></label></div>
      {data.remaining===0&&<small>Increase the account allowance in Edit business or deactivate an existing receptionist.</small>}
      <div className="modal-actions"><button className="primary-button" disabled={blocked||data.remaining===0}>{saving?"Saving…":"Create receptionist"}</button></div>
    </form></>:<button className="quiet-button" onClick={()=>void load()}>Reload accounts</button>}
  </section></div>;
}
