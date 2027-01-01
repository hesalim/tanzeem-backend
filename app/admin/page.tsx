"use client";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import ReceptionistsModal from "./receptionists-modal";

type WhatsAppUsage = {
  whatsapp_monthly_limit: number;
  whatsapp_reminders_enabled: number|boolean;
  whatsapp_confirmations_enabled: number|boolean;
  whatsapp_reminder_sent_messages: number;
  whatsapp_confirmation_sent_messages: number;
  whatsapp_month_start: string;
  whatsapp_topup_messages: number;
  whatsapp_consumed_messages: number;
  whatsapp_sent_messages: number;
  whatsapp_delivered_messages: number;
  whatsapp_pending_messages: number;
  whatsapp_failed_messages: number;
  whatsapp_reminder_messages: number;
  whatsapp_confirmation_messages: number;
};
type Business = WhatsAppUsage & { booking_questions_enabled:number|boolean; id:number; name:string; business_type:string|null; email:string|null; phone:string|null; is_active:number|boolean; staff_count:number; max_staff:number; max_receptionists:number; receptionist_count:number; subscription_expires_at:string|null; owner_user_id:number|null; owner_name:string|null; owner_email:string|null; created_at:string };
type Staff = { id:number; first_name:string; last_name:string|null; email:string|null; phone:string|null; is_owner:number|boolean; is_active:number|boolean; user_id:number|null };

function whatsappFeatures(b: WhatsAppUsage) {
  return b.whatsapp_reminders_enabled ? (b.whatsapp_confirmations_enabled ? "Both enabled" : "Reminders only") : (b.whatsapp_confirmations_enabled ? "Confirmations only" : "Disabled");
}

function whatsappUsage(b: WhatsAppUsage) {
  const limit = Number(b.whatsapp_monthly_limit) + Number(b.whatsapp_topup_messages);
  const used = Number(b.whatsapp_consumed_messages);
  return { limit, used, remaining: Math.max(0, limit - used) };
}

export default function AdminDashboardPage() {
  const router = useRouter();
  const [businesses,setBusinesses] = useState<Business[]>([]);
  const [stats,setStats] = useState({total:0,active:0,inactive:0,newLast30Days:0,staff:0,activeUsers:0});
  const [selected,setSelected] = useState<Business|null>(null);
  const [staff,setStaff] = useState<Staff[]>([]);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [query,setQuery] = useState("");
  const [showCreate,setShowCreate] = useState(false);
  const [showStaff,setShowStaff] = useState(false);
  const [receptionistBusiness,setReceptionistBusiness] = useState<Business|null>(null);
  const [editingBusiness,setEditingBusiness] = useState<Business|null>(null);
  const [topupRequestId,setTopupRequestId] = useState("");
  const [editingStaff,setEditingStaff] = useState<Staff|null>(null);
  const [saving,setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const responses = await Promise.all([
        fetch("/api/admin/businesses",{credentials:"include"}),
        fetch("/api/admin/overview",{credentials:"include"})
      ]);
      if (responses.some(r => r.status===401 || r.status===403)) { router.replace("/admin/login"); return; }
      if (responses.some(r => !r.ok)) throw new Error("Could not load the admin workspace");
      const data = await Promise.all(responses.map(r=>r.json()));
      setBusinesses(data[0]);
      setStats({...data[1].businesses,staff:data[1].staff,activeUsers:data[1].activeUsers});
    } catch(e) { setError(e instanceof Error?e.message:"Something went wrong"); }
    finally { setLoading(false); }
  },[router]);

  useEffect(()=>{void load();},[load]);

  async function openStaff(b:Business) {
    setSelected(b); setShowStaff(true);
    const response = await fetch("/api/admin/businesses/"+b.id+"/staff",{credentials:"include"});
    if(response.status===401 || response.status===403){router.replace("/admin/login");return;}
    if(!response.ok){setError("Could not load this business team");return;}
    setStaff(await response.json());
  }

  async function editBusiness(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!editingBusiness)return;
    const form=new FormData(event.currentTarget);
    const topup=Number(form.get("whatsappTopup")||0);
    if(topup>0&&!window.confirm(`Add ${topup} WhatsApp messages to ${editingBusiness.name} for the current UTC month?`))return;
    setSaving(true);setError("");
    const payload={
      name:String(form.get("name")||"").trim(),
      phone:String(form.get("phone")||"").trim(),
      email:String(form.get("email")||"").trim(),
      maxStaff:Number(form.get("maxStaff")),
      maxReceptionists:Number(form.get("maxReceptionists")),
      whatsappMonthlyLimit:Number(form.get("whatsappMonthlyLimit")),
      whatsappRemindersEnabled:form.get("whatsappRemindersEnabled")==="true",
      whatsappConfirmationsEnabled:form.get("whatsappConfirmationsEnabled")==="true",
      whatsappTopup:topup,
      whatsappTopupRequestId:topupRequestId,
      bookingQuestionsEnabled:form.get("bookingQuestionsEnabled")==="true",
      expiresAt:String(form.get("expiresAt")||"") || null,
    };
    try {
      const response=await fetch("/api/admin/businesses/"+editingBusiness.id,{method:"PATCH",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const data=await response.json();
      if(!response.ok)throw new Error(data.message||"Business update failed");
      setEditingBusiness(null);
      await load();
    } catch(error) {
      setError(error instanceof Error?error.message:"Business update failed");
    } finally {setSaving(false);}
  }

  async function resetPassword(userId:number,label:string) {
    if(!window.confirm("Generate a new temporary password for "+label+"? Their current sessions will be signed out."))return;
    setError("");
    const response=await fetch("/api/admin/users/"+userId+"/reset-password",{method:"POST",credentials:"include"});
    const data=await response.json();
    if(!response.ok){setError(data.message||"Password reset failed");return;}
    window.alert("Temporary password for "+label+":\n\n"+data.temporaryPassword+"\n\nCopy it now and share it securely. It will not be shown again.");
  }

  async function toggleBusiness(b:Business) {
    const active=!Boolean(b.is_active);
    if(!window.confirm((active?"Reactivate ":"Suspend ")+b.name+"?"))return;
    const r=await fetch("/api/admin/businesses/"+b.id,{method:"PATCH",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({isActive:active})});
    if(!r.ok){const d=await r.json();setError(d.message||"Update failed");return;}
    await load();
  }

  async function editStaff(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!editingStaff)return;
    setSaving(true);setError("");
    const form=new FormData(event.currentTarget);
    const payload={
      firstName:String(form.get("firstName")||"").trim(),
      lastName:String(form.get("lastName")||"").trim(),
      phone:String(form.get("phone")||"").trim(),
      email:String(form.get("email")||"").trim(),
    };
    try {
      const response=await fetch("/api/admin/staff/"+editingStaff.id,{method:"PATCH",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const data=await response.json();
      if(!response.ok)throw new Error(data.message||"Staff update failed");
      setEditingStaff(null);
      if(selected)await openStaff(selected);
    } catch(error) {
      setError(error instanceof Error?error.message:"Staff update failed");
    } finally {setSaving(false);}
  }

  async function toggleStaff(member:Staff) {
    if(!selected)return;
    const active=!Boolean(member.is_active);
    if(!window.confirm((active?"Reactivate ":"Deactivate ")+member.first_name+"?"))return;
    const r=await fetch("/api/admin/staff/"+member.id,{method:"PATCH",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({isActive:active})});
    if(!r.ok){const d=await r.json();setError(d.message||"Update failed");return;}
    await openStaff(selected); await load();
  }

  async function createBusiness(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setSaving(true);setError("");
    const form=new FormData(event.currentTarget);
    const payload={...Object.fromEntries(form.entries()),whatsappRemindersEnabled:form.get("whatsappRemindersEnabled")==="true",whatsappConfirmationsEnabled:form.get("whatsappConfirmationsEnabled")==="true"};
    try{
      const r=await fetch("/api/admin/businesses",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const d=await r.json();if(!r.ok)throw new Error(d.message||"Could not create business");
      setShowCreate(false);await load();window.alert("Business and owner account created. Share credentials securely.");
    }catch(e){setError(e instanceof Error?e.message:"Could not create business");}
    finally{setSaving(false);}
  }

  async function createStaff(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(!selected)return;setSaving(true);setError("");
    const payload=Object.fromEntries(new FormData(event.currentTarget).entries());
    try{
      const r=await fetch("/api/admin/businesses/"+selected.id+"/staff",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const d=await r.json();if(!r.ok)throw new Error(d.message||"Could not add staff member");
      event.currentTarget.reset();await openStaff(selected);await load();
    }catch(e){setError(e instanceof Error?e.message:"Could not add staff member");}
    finally{setSaving(false);}
  }

  async function logout(){await fetch("/api/admin/auth/logout",{method:"POST",credentials:"include"});router.replace("/admin/login");}
  const filtered=businesses.filter(b=>[b.name,b.business_type,b.owner_name,b.owner_email].some(v=>v?.toLowerCase().includes(query.toLowerCase())));

  return <main className="admin-shell">
    <aside className="admin-sidebar">
      <a className="admin-logo" href="/admin"><span className="brand-mark">t.</span><span>tanzeem<small>PLATFORM ADMIN</small></span></a>
      <div className="sidebar-label">WORKSPACE</div>
      <a className="sidebar-link active" href="/admin">▦　Overview</a>
      <a className="sidebar-link" href="#businesses">▣　Businesses <b>{stats.total}</b></a>
      <div className="sidebar-bottom"><div className="admin-avatar">T</div><div><strong>Tanzeem Admin</strong><small>Platform owner</small></div><button onClick={logout}>↗</button></div>
    </aside>
    <section className="admin-main">
      <header className="admin-topbar"><div><span className="topbar-kicker">TANZEEM / CONTROL CENTER</span><strong>Platform overview</strong></div><div className="topbar-actions"><span className="secure-pill">● Secure session</span><button className="quiet-button" onClick={logout}>Sign out ↗</button></div></header>
      <div className="admin-content">
        <div className="page-heading"><div><div className="eyebrow">YOUR BUSINESS, IN ORDER</div><h1>Good to see you.</h1><p>Manage your client businesses and the people who use Tanzeem.</p></div><button className="primary-button compact" onClick={()=>setShowCreate(true)}>＋ Add business</button></div>
        {error&&<div className="notice-error">{error}</div>}
        <div className="stats-grid">
          <article className="stat-card"><span>Total businesses</span><strong>{stats.total}</strong><small>All client accounts</small></article>
          <article className="stat-card"><span>Active businesses</span><strong>{stats.active}</strong><small>Currently enabled</small></article>
          <article className="stat-card"><span>Team members</span><strong>{stats.staff}</strong><small>Active non-owner staff</small></article>
          <article className="stat-card"><span>New this month</span><strong>{stats.newLast30Days}</strong><small>Last 30 days</small></article>
        </div>
        <section className="panel" id="businesses">
          <div className="panel-heading"><div><h2>Businesses</h2><p>Your client organizations and their access.</p></div><input className="search-input" placeholder="Search businesses or owners" value={query} onChange={e=>setQuery(e.target.value)}/></div>
          {loading?<div className="empty-state">Loading your businesses…</div>:filtered.length===0?<div className="empty-state"><strong>No businesses found</strong><p>{query?"Try another search.":"Add your first client business to get started."}</p></div>:<div className="table-scroll"><table className="business-table"><thead><tr><th>BUSINESS</th><th>OWNER</th><th>TEAM</th><th>WHATSAPP</th><th>ACCESS UNTIL</th><th>STATUS</th><th>CREATED</th><th></th></tr></thead><tbody>
            {filtered.map(b=><tr key={b.id}><td><div className="business-cell"><span className="business-avatar">{b.name.slice(0,1).toUpperCase()}</span><div><strong>{b.name}</strong><small>{b.business_type||"Business"} · #{b.id}</small></div></div></td><td><strong>{b.owner_name||"Owner not linked"}</strong><small>{b.owner_email||b.email||"No email"}</small></td><td><strong>{b.staff_count} / {b.max_staff}</strong><small>active staff / allowed</small><small>Receptionists: {b.receptionist_count} / {b.max_receptionists}</small></td><td><strong>{whatsappUsage(b).used} / {whatsappUsage(b).limit}</strong><small>{whatsappFeatures(b)}</small><small>{whatsappUsage(b).remaining} remaining · {Number(b.whatsapp_delivered_messages)} delivered</small></td><td>{b.subscription_expires_at?new Date(b.subscription_expires_at).toLocaleDateString():"No expiry set"}</td><td><span className={b.is_active?"status-pill active-status":"status-pill inactive-status"}>{b.is_active?"Active":"Suspended"}</span></td><td>{b.created_at?new Date(b.created_at).toLocaleDateString():"—"}</td><td><div className="row-actions"><button className="action-button action-edit" onClick={()=>{setError("");setTopupRequestId(crypto.randomUUID());setEditingBusiness(b);}}><span aria-hidden="true">✎</span> Edit</button>{b.owner_user_id&&<button className="action-button action-reset" onClick={()=>void resetPassword(b.owner_user_id!,"business owner")}><span aria-hidden="true">⌑</span> Reset password</button>}<button className="action-button action-manage" onClick={()=>void openStaff(b)}><span aria-hidden="true">♧</span> Manage team</button><button className="action-button action-manage" onClick={()=>setReceptionistBusiness(b)}>Receptionists</button><button className="action-button action-danger" onClick={()=>void toggleBusiness(b)}>{b.is_active?"Suspend":"Reactivate"}</button></div></td></tr>)}
          </tbody></table></div>}
        </section>
        <div className="admin-note"><strong>Subscription management is a separate phase.</strong> This first admin workspace manages business records and staff access. We will connect subscription plans, billing history and payment activation after this foundation is reviewed.</div>
      </div>
    </section>
    {showCreate&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShowCreate(false);}}><section className="modal-card"><div className="modal-heading"><div><div className="eyebrow">NEW CLIENT</div><h2>Create a business</h2><p>Set up the organization and its owner login.</p></div><button onClick={()=>setShowCreate(false)}>×</button></div>
      <form className="modal-form" onSubmit={createBusiness}>
        {error&&<div role="alert" className="notice-error">{error}</div>}
        <div className="form-section-title">BUSINESS DETAILS</div>
        <label>Business name<input name="name" required placeholder="e.g. Studio Belle"/></label>
        <label>Business type<select name="businessType" required defaultValue=""><option value="" disabled>Select a type</option><option>Beauty salon</option><option>Hair salon</option><option>Barbershop</option><option>Beauty lounge</option><option>Spa & wellness</option><option>Other</option></select></label>
        <div className="form-grid"><label>Business phone<input name="businessPhone"/></label><label>Business email<input name="businessEmail" type="email"/></label></div>
        <label>Address<input name="address"/></label>
        <label>Maximum additional active staff (owner excluded)<input name="maxStaff" type="number" min="0" max="500" defaultValue="5" required/><small>Only active non-owner employees count toward this allowance.</small></label>
        <label>Receptionist account allowance<input name="maxReceptionists" type="number" min="0" max="100" defaultValue="0" required/><small>Separate scheduling-only accounts, not bookable staff.</small></label>
        <div className="form-section-title">WHATSAPP SETTINGS</div>
        <label className="check-label"><input name="whatsappConfirmationsEnabled" type="checkbox" value="true"/>Booking confirmations</label>
        <small>Sent after a new appointment is confirmed.</small>
        <label className="check-label"><input name="whatsappRemindersEnabled" type="checkbox" value="true"/>Appointment reminders</label>
        <small>Sent one calendar day before the appointment.</small>
        <label>Monthly WhatsApp message allowance<input name="whatsappMonthlyLimit" type="number" min="0" max="1000000" step="1" defaultValue="0" required/><small>Shared by reminders and confirmations. Both also require customer consent and an approved template. Zero disables sending until you add credits. Resets each UTC calendar month.</small></label>
        <label style={{display:"flex",flexDirection:"row",alignItems:"center",gap:8}}><input style={{width:"auto"}} name="bookingQuestionsEnabled" type="checkbox" value="true"/>Enable custom booking questions</label>
        <label>Access expiration date<input name="expiresAt" type="date" required/><small>You can extend this manually when the business renews.</small></label>
        <div className="form-section-title">OWNER ACCOUNT</div>
        <div className="form-grid"><label>First name<input name="ownerFirstName" required/></label><label>Last name<input name="ownerLastName"/></label></div>
        <label>Owner email<input name="ownerEmail" type="email" required/></label>
        <label>Owner phone<input name="ownerPhone"/></label>
        <label>Temporary password<input name="initialPassword" type="password" minLength={10} required/><small>Use a unique temporary password and share it securely.</small></label>
        <label className="check-label"><input name="isTeamBusiness" type="checkbox" value="true"/> This business has a team</label>
        <div className="modal-actions"><button type="button" className="quiet-button" onClick={()=>setShowCreate(false)}>Cancel</button><button className="primary-button" disabled={saving}>{saving?"Creating…":"Create business & owner"}</button></div>
      </form>
    </section></div>}
    {showStaff&&selected&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShowStaff(false);}}><section className="modal-card wide-modal"><div className="modal-heading"><div><div className="eyebrow">BUSINESS / #{selected.id}</div><h2>{selected.name} team</h2><p>View and manage the people linked to this business.</p></div><button onClick={()=>setShowStaff(false)}>×</button></div>
      <div className="staff-list">{staff.map(m=><div className="staff-row" key={m.id}><span className="staff-avatar">{m.first_name.slice(0,1).toUpperCase()}</span><div className="staff-info"><strong>{m.first_name} {m.last_name||""} {m.is_owner?<em>OWNER</em>:null}</strong><small>{m.email||m.phone||"No contact details"}{m.user_id?" · Login enabled":" · No login"}</small></div><span className={m.is_active?"status-pill active-status":"status-pill inactive-status"}>{m.is_active?"Active":"Inactive"}</span>{!m.is_owner&&<div className="staff-actions"><button className="action-button action-edit" onClick={()=>setEditingStaff(m)}>✎ Edit</button>{m.user_id&&<button className="action-button action-reset" onClick={()=>void resetPassword(m.user_id!,"staff member")}>⌑ Reset password</button>}<button className="action-button action-danger" onClick={()=>void toggleStaff(m)}>{m.is_active?"Deactivate":"Reactivate"}</button></div> }</div>)}</div>
      <form className="modal-form staff-create" onSubmit={createStaff}><div className="form-section-title">ADD TEAM MEMBER</div><div className="form-grid"><label>First name<input name="firstName" required/></label><label>Last name<input name="lastName"/></label></div><div className="form-grid"><label>Email<input name="email" type="email"/></label><label>Phone<input name="phone"/></label></div><label>Initial password (optional)<input name="password" type="password" minLength={10}/><small>Leave blank to create a staff record without login access. If provided, email and a 10-character password are required.</small></label><div className="modal-actions"><button className="primary-button" disabled={saving}>{saving?"Adding…":"Add team member"}</button></div></form>
    </section></div>}
    {editingBusiness&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!saving)setEditingBusiness(null);}}><section className="modal-card"><div className="modal-heading"><div><div className="eyebrow">BUSINESS / #{editingBusiness.id}</div><h2>Edit business</h2><p>Update business details, employee allowance and WhatsApp credits.</p></div><button type="button" onClick={()=>setEditingBusiness(null)} disabled={saving}>×</button></div>
      <form className="modal-form" onSubmit={editBusiness}>
        {error&&<div role="alert" className="notice-error">{error}</div>}
        <label>Business name<input name="name" defaultValue={editingBusiness.name} required/></label>
        <div className="form-grid"><label>Business phone<input name="phone" defaultValue={editingBusiness.phone||""}/></label><label>Business email<input name="email" type="email" defaultValue={editingBusiness.email||""}/></label></div>
        <label>Maximum additional active staff<input name="maxStaff" type="number" min="0" max="500" defaultValue={editingBusiness.max_staff} required/><small>The owner is excluded. The allowance cannot be lower than the current active employee count ({editingBusiness.staff_count}).</small></label>
        <label>Receptionist account allowance<input name="maxReceptionists" type="number" min={editingBusiness.receptionist_count} max="100" defaultValue={editingBusiness.max_receptionists} required/><small>Deactivate receptionists first if you need to reduce the allowance.</small></label>
        <div className="form-section-title">WHATSAPP MESSAGES · {editingBusiness.whatsapp_month_start.slice(0,7)} (UTC)</div>
        <div className="admin-note" style={{marginTop:0}}>
          <strong>{whatsappUsage(editingBusiness).used} / {whatsappUsage(editingBusiness).limit} used or reserved</strong>
          <div>{whatsappUsage(editingBusiness).remaining} available · {Number(editingBusiness.whatsapp_topup_messages)} extra this month</div>
          <div>Sent: {Number(editingBusiness.whatsapp_sent_messages)} · Delivered: {Number(editingBusiness.whatsapp_delivered_messages)} · Pending: {Number(editingBusiness.whatsapp_pending_messages)} · Failed: {Number(editingBusiness.whatsapp_failed_messages)}</div>
          <div>Sent reminders: {Number(editingBusiness.whatsapp_reminder_sent_messages)} · Sent confirmations: {Number(editingBusiness.whatsapp_confirmation_sent_messages)}</div>
          <div>Reserved or used by reminders: {Number(editingBusiness.whatsapp_reminder_messages)} · Confirmations: {Number(editingBusiness.whatsapp_confirmation_messages)}</div>
        </div>
        <label className="check-label"><input name="whatsappConfirmationsEnabled" type="checkbox" value="true" defaultChecked={Boolean(editingBusiness.whatsapp_confirmations_enabled)}/>Booking confirmations</label>
        <small>Sent after a new appointment is confirmed.</small>
        <label className="check-label"><input name="whatsappRemindersEnabled" type="checkbox" value="true" defaultChecked={Boolean(editingBusiness.whatsapp_reminders_enabled)}/>Appointment reminders</label>
        <small>Turning a feature off invalidates unsent jobs of that type. Turning it back on does not resend old messages. Messages already claimed may still be delivered.</small>
        <label>Monthly WhatsApp message allowance<input name="whatsappMonthlyLimit" type="number" min="0" max="1000000" step="1" defaultValue={editingBusiness.whatsapp_monthly_limit} required/><small>This is the ongoing monthly allowance shared by reminders and confirmations. Claimed messages reserve credits.</small></label>
        <label>Add extra messages this month<input name="whatsappTopup" type="number" min="0" max="1000000" step="1" defaultValue="0" required/><small>Extra messages are available immediately after saving and expire at the next UTC month. This does not change the recurring allowance.</small></label>
        <label style={{display:"flex",flexDirection:"row",alignItems:"center",gap:8}}><input style={{width:"auto"}} name="bookingQuestionsEnabled" type="checkbox" value="true" defaultChecked={Boolean(editingBusiness.booking_questions_enabled)}/>Enable custom booking questions</label>
        <small>Owners can manage forms in the app. Turning this off keeps past answers.</small>
        <label>Access expiration date<input name="expiresAt" type="date" defaultValue={editingBusiness.subscription_expires_at?new Date(editingBusiness.subscription_expires_at).toISOString().slice(0,10):""}/><small>Leave blank for no automatic expiry. Set a new date when you renew the business.</small></label>
        <div className="modal-actions"><button type="button" className="quiet-button" onClick={()=>setEditingBusiness(null)} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving?"Saving…":"Save business changes"}</button></div>
      </form>
    </section></div>}
    {editingStaff&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!saving)setEditingStaff(null);}}><section className="modal-card"><div className="modal-heading"><div><div className="eyebrow">TEAM MEMBER / #{editingStaff.id}</div><h2>Edit staff member</h2><p>Update this employee's contact information.</p></div><button type="button" onClick={()=>setEditingStaff(null)} disabled={saving}>×</button></div>
      <form className="modal-form" onSubmit={editStaff}>
        <div className="form-grid"><label>First name<input name="firstName" defaultValue={editingStaff.first_name} required/></label><label>Last name<input name="lastName" defaultValue={editingStaff.last_name||""}/></label></div>
        <div className="form-grid"><label>Phone<input name="phone" defaultValue={editingStaff.phone||""}/></label><label>Email<input name="email" type="email" defaultValue={editingStaff.email||""}/></label></div>
        <div className="modal-actions"><button type="button" className="quiet-button" onClick={()=>setEditingStaff(null)} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving?"Saving…":"Save staff changes"}</button></div>
      </form>
    </section></div>}
    {receptionistBusiness&&<ReceptionistsModal business={receptionistBusiness} onClose={()=>setReceptionistBusiness(null)} onChanged={()=>void load()}/>}
  </main>;
}

