"use client";

import Link from "next/link";
import {useEffect,useRef,useState} from "react";
import {orderHelp,saveOrderHelp} from "@/lib/api";

import {draftChanged,prepareInquiry} from "@/lib/inquiryDraft.mjs";

const statuses=["open","in_progress","resolved","closed"];
const categories=["delivery","payment","product","cancellation","return","other"];
const button="rounded-lg border border-current px-4 py-2 text-sm font-semibold disabled:opacity-50";
const input="sw-input w-full min-w-0";
const label=value=>value.replaceAll("_"," ");
const failure=err=>err.response?.data?.message || "Refresh and check the conversation before trying again.";

function MessageForm({token,order,item,refresh}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [kind,setKind]=useState(item?.status==="closed"?"note":"reply");
  const lock=useRef(false);
  const request=useRef(null);
  const [base,setBase]=useState(null);
  const stale=draftChanged(base,item?.version);
  const reset=form=>{
    form.reset();
    request.current=null;
    setBase(null);
    setError("");
  };
  async function submit(event) {
    event.preventDefault();
    if(lock.current) return;
    const form=event.currentTarget;
    const fields=Object.fromEntries(new FormData(form));
    const next=prepareInquiry(request.current,order,item,kind,fields,base);
    if(!next) return;
    request.current=next;
    if(item) setBase(next.body.version);
    lock.current=true;
    setBusy(true);
    setError("");
    try {
      await saveOrderHelp(token,order,item?._id,next.body);
      reset(form);
      refresh(true);
    } catch(err) {
      setError(failure(err));
      if(err.response?.status===409) refresh(false);
    } finally {lock.current=false;setBusy(false);}
  }
  return <form onSubmit={submit} onChangeCapture={()=>{
    if(item && base===null) setBase(item.version);
  }}>
    <fieldset disabled={busy||stale} className="grid min-w-0 gap-3 pt-3">
      {item?<label>Admin action
        <select className={input} value={kind} onChange={e=>setKind(e.target.value)}>
          <option value="reply" disabled={item.status==="closed"}>Reply to customer</option>
          <option value="note">Private admin note</option>
          <option value="status">Update status</option>
        </select></label>:<>
        <label>Issue category<select className={input} name="category">{categories.map(x=><option key={x}>{x}</option>)}</select></label>
        <label>Subject<input required name="subject" maxLength={120} className={input}/></label>
      </>}
      {item && kind==="status"?<label>New status<select key={base??item.version} defaultValue={item.status} className={input} name="status">
        {statuses.map(s=><option value={s} key={s}>{label(s)}</option>)}</select></label>:
        <label key={kind}>{!item?"Message":kind==="note"?"Private note · only administrators can see this":"Customer-visible reply"}
          <textarea name={item?"text":"message"} required rows={3} maxLength={2000} className={input}/>
        </label>}
      <button className={button+" justify-self-start"} disabled={item?.status==="closed" && kind==="reply"}>
        {busy?"Saving…":!item?"Send inquiry":kind==="note"?"Save private note":kind==="reply"?"Send reply":"Save status"}
      </button>
    </fieldset>
    {stale?<div role="alert" className="mt-2">
      This inquiry changed. Check the latest messages and status before starting another action.
      <button type="button" disabled={busy} className="block underline" onClick={e=>{
        reset(e.currentTarget.form);
        setKind(item.status==="closed"?"note":"reply");
      }}>Discard draft and review</button>
    </div>:error && <p role="alert">{error}</p>}
  </form>;
}

export default function OrderInquiries({token,order="",admin=false}) {
  const [page,setPage]=useState(1);
  const [filter,setFilter]=useState({});
  const [version,setVersion]=useState(0);
  const [result,setResult]=useState(null);
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const key=JSON.stringify([order,page,filter]);
  const current=result?.key===key?result:null;
  useEffect(()=>{
    let closed=false,controller;
    const read=async()=>{
      if(closed || !token || document.hidden) return;
      controller?.abort();
      const pending=new AbortController();
      controller=pending;
      try {
        const data=await orderHelp(token,order,{page,...filter},pending.signal);
        if(!pending.signal.aborted && !closed){
          setResult({...data,key});
          setError("");
        }
      } catch(err) {
        if(!closed && !pending.signal.aborted){
          setError(failure(err));
          if([401,403,404].includes(err.response?.status)) setResult(null);
        }
      }
    };
    void read();
    const timer=setInterval(read,45000);
    window.addEventListener("focus",read);
    document.addEventListener("visibilitychange",read);
    return ()=>{ closed=true; controller?.abort(); clearInterval(timer);
      window.removeEventListener("focus",read);document.removeEventListener("visibilitychange",read); };
  },[key,token,filter,page,order,version]);
  const refresh=ok=>{
    setMessage(ok?"Saved.":"");
    if(ok && !admin) setPage(1);
    setVersion(v=>v+1);
  };
  return <section aria-label="Order inquiries" className="my-6 min-w-0 space-y-4 rounded-2xl border border-brand-gold/40 bg-white/60 p-4 text-sm leading-relaxed text-brand-coffee print:hidden sm:p-6">
    <h2 className="text-xl font-semibold">{admin?"Order Inquiries":"Problem with this order? Need help?"}</h2>
    {!admin && <details><summary className="cursor-pointer font-semibold underline">Contact order support</summary>
      <p className="mt-2">For help with this order, send a message here. Never include passwords, OTPs or payment details.</p>
      <MessageForm token={token} order={order} refresh={refresh}/>
    </details>}
    {!order && admin && <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{
      e.preventDefault();setPage(1);setFilter(Object.fromEntries(new FormData(e.currentTarget)));
    }}>
      <label className="min-w-0 flex-1">Order number or subject<input className={input} name="q" type="search" maxLength={80}/></label>
      <label>Status<select className={input} name="status"><option value="">All</option>
        {statuses.map(s=><option value={s} key={s}>{label(s)}</option>)}</select></label>
      <button className={button}>Search</button>
    </form>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p role="status">{message} {current?(current.items.length?"Conversations":"No inquiries found."):!error?"Loading inquiries…":""}</p>
      <button type="button" className="underline" onClick={()=>refresh(false)}>Refresh inquiries</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {current?.items.map(item=><article className="space-y-2 border-t border-brand-gold/30 pt-4 [overflow-wrap:anywhere]" key={item._id}>
      {admin && !order && <Link className="underline" href={"/operations-center/orders/"+item.order}>{item.orderNumber}</Link>}
      <p className="text-xs capitalize">{item.category} · <strong>{label(item.status)}</strong> · {new Date(item.createdAt).toLocaleString()}</p>
      <h3 className="font-semibold">{item.subject}</h3>
      <p className="whitespace-pre-wrap">{item.message}</p>
      {item.replies.map((r,i)=><p key={i} className="whitespace-pre-wrap border-l-2 border-brand-gold pl-3"><strong>Support · {new Date(r.at).toLocaleString()}</strong><br/>{r.text}</p>)}
      {admin && <>
        {item.notes?.map((n,i)=><p className="whitespace-pre-wrap rounded-lg border border-dashed p-3" key={i}><strong>Private note · {new Date(n.at).toLocaleString()}</strong><br/>{n.text}</p>)}
        <details><summary className="cursor-pointer underline">Manage inquiry</summary>
          <MessageForm token={token} order={item.order} item={item} refresh={refresh}/>
        </details>
      </>}
    </article>)}
    {(page>1||current?.more) && <div className="flex flex-wrap items-center gap-4">
      <button className={button} disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button>
      Page {page}
      <button className={button} disabled={!current?.more} onClick={()=>setPage(page+1)}>Next</button>
    </div>}
  </section>;
}
