'use client';
import {useState} from 'react';
export default function ContactIdentity({handle,pin,setupPending,acceptPath}:{handle:string;pin:string|null;setupPending:boolean;acceptPath?:string}){
  const [visible,show]=useState(false),[notice,notify]=useState('');
  async function copy(value:string,label:string){
    try{await navigator.clipboard.writeText(value);notify(label+' copied.')}catch{notify('Select the value and copy it manually.')}
  }
  const linkValue=acceptPath&&typeof window!=='undefined'?new URL(acceptPath,window.location.origin).href:(acceptPath||'');
  return <section className="panel stack"><h2>Chat identity</h2><div><strong>{handle}</strong> <button className="btn" type="button" onClick={()=>copy(handle,'Username')}>Copy username</button></div>
    <p>Share your contact PIN or generate a 1-tap accept link so someone can connect and message you right away without a second PIN prompt.</p>
    {pin?<div><code>{visible?pin:'•••• •••• ••••'}</code> <button className="btn" type="button" onClick={()=>show(!visible)}>{visible?'Hide':'Show'} PIN</button> <button className="btn" type="button" onClick={()=>copy(pin,'PIN')}>Copy PIN</button></div>:<p>{setupPending?'Contact PIN setup is pending on the workspace database.':'Could not load your PIN. Refresh Settings to retry.'}</p>}
    {acceptPath&&<div><a className="token-link" href={acceptPath}>Direct chat accept link</a> <button className="btn btn-primary" type="button" onClick={()=>copy(new URL(acceptPath,location.origin).href,'Accept link')}>Copy accept link</button><small hidden>{linkValue}</small></div>}
    <small role="status">{notice}</small></section>;
}
