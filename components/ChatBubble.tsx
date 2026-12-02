'use client';
import {useState} from 'react';
import {CheckCheck,Copy,Download,FileText,Film,Maximize2,Reply,ShieldCheck,X} from 'lucide-react';
import type {ReactNode} from 'react';

const clock=new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});

type ParsedMedia={kind:'image'|'video'|'file';name:string;url:string};

function parseMedia(raw:string):ParsedMedia|null{
  if(!raw.startsWith('[Media:')||!raw.endsWith(']'))return null;
  const inner=raw.slice(7,-1);
  const first=inner.indexOf('|');
  const second=first===-1?-1:inner.indexOf('|',first+1);
  if(first===-1||second===-1)return null;
  const kind=inner.slice(0,first);
  const name=inner.slice(first+1,second)||'attachment';
  const url=inner.slice(second+1).trim();
  if(!url||(kind!=='image'&&kind!=='video'&&kind!=='file'))return null;
  if(!/^https?:\/\//i.test(url))return null;
  return {kind,name,url};
}

async function triggerDownload(url:string,filename:string){
  try{
    const res=await fetch(url);
    if(!res.ok)throw new Error('HTTP '+res.status);
    const blob=await res.blob();
    const objectUrl=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=objectUrl;
    link.download=filename||'download';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(objectUrl),2000);
    return true;
  }catch{
    const fallback=document.createElement('a');
    fallback.href=url;
    fallback.download=filename||'download';
    fallback.target='_blank';
    fallback.rel='noopener noreferrer';
    document.body.appendChild(fallback);
    fallback.click();
    fallback.remove();
    return false;
  }
}

export default function ChatBubble({id,own,sender,text,time,quote,event,detail,onReply,children}:{
  id?:string;own:boolean;sender?:string;text:string;time:Date;quote?:string;event?:boolean;
  detail?:string;onReply?:()=>void;children?:ReactNode
}){
  const [copyStatus,setCopyStatus]=useState('');
  const [downloading,setDownloading]=useState(false);
  const [lightbox,setLightbox]=useState(false);
  const media=parseMedia(text);

  async function handleDownload(){
    if(!media||downloading)return;
    setDownloading(true);
    await triggerDownload(media.url,media.name);
    setCopyStatus('Saved');
    setDownloading(false);
  }

  return <article id={id} data-own={own} className={event?'chat-event':'chat-message'}>
    {sender&&<strong className="bubble-author">{event&&<ShieldCheck size={14}/>} {sender}</strong>}
    {quote&&<blockquote>{quote}</blockquote>}
    {media?media.kind==='image'?<div className="bubble-media">
      <button type="button" className="bubble-image-btn" onClick={()=>setLightbox(true)} aria-label={'Preview '+media.name}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={media.url} alt={media.name} loading="lazy"/>
      </button>
      <div className="bubble-media-bar">
        <span>{media.name}</span>
        <button type="button" className="bubble-download-btn" onClick={handleDownload} disabled={downloading} title="Download image" aria-label={'Download '+media.name}>
          <Download size={14}/><span>{downloading?'Saving…':'Download'}</span>
        </button>
        <button type="button" className="bubble-download-btn" onClick={()=>setLightbox(true)} title="View full size" aria-label="View full size">
          <Maximize2 size={13}/>
        </button>
      </div>
    </div>:<div className="bubble-file-card">
      {media.kind==='video'?<Film size={18}/>:<FileText size={18}/>}
      <span>{media.name}</span>
      <button type="button" className="bubble-download-btn" onClick={handleDownload} disabled={downloading} aria-label={'Download '+media.name}>
        <Download size={14}/><span>{downloading?'Saving…':'Download'}</span>
      </button>
    </div>:<p>{text}</p>}
    {detail&&<p>{detail}</p>}
    <footer className="bubble-tools"><time dateTime={time.toISOString()}>{clock.format(time)}</time>
      {own&&<span className="bubble-ticks" aria-label="Sent"><CheckCheck size={14}/></span>}
      {media?<button type="button" title="Download attachment" aria-label="Download attachment" onClick={handleDownload}><Download size={15}/></button>:<button type="button" title="Copy message" aria-label="Copy message" onClick={async()=>{try{await navigator.clipboard.writeText(text);setCopyStatus('Copied');}catch{setCopyStatus('Copy unavailable');}}}><Copy size={15}/></button>}
      {copyStatus&&<small role="status">{copyStatus}</small>}
      {onReply&&<button type="button" title="Reply" aria-label="Reply" onClick={onReply}><Reply size={15}/></button>}
    </footer>{children}
    {lightbox&&media&&media.kind==='image'&&<div className="wa-lightbox" role="dialog" aria-modal="true" aria-label={media.name} onClick={()=>setLightbox(false)}>
      <div className="wa-lightbox-card" onClick={e=>e.stopPropagation()}>
        <div className="wa-lightbox-bar">
          <strong>{media.name}</strong>
          <div>
            <button type="button" className="btn btn-primary" onClick={handleDownload} disabled={downloading}><Download size={15}/> {downloading?'Downloading…':'Download image'}</button>
            <button type="button" className="btn" onClick={()=>setLightbox(false)} aria-label="Close preview"><X size={16}/></button>
          </div>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={media.url} alt={media.name}/>
      </div>
    </div>}
  </article>;
}
