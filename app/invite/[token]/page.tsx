import {Form,Button,type Query,Feedback} from '@/components/WorkspaceUI';
import {db,configured} from '@/lib/db';
import {verifyAcceptToken} from '@/lib/contact-access';
import Link from 'next/link';
export default async function Invitation({params,searchParams}:{params:Promise<{token:string}>,searchParams:Promise<Query>}){
 const {token}=await params,decoded=decodeURIComponent(token);
 const client=configured()?await db():null,user=client?(await client.auth.getUser()).data.user:null;
 if(decoded.startsWith('dm_')){
  const verified=verifyAcceptToken(decoded);
  return <main className="page"><section className="panel stack"><h1>Direct chat accept link</h1><Feedback q={await searchParams}/>
   {!verified?<><p role="alert">This direct chat accept link is invalid or has expired.</p><Link className="btn" href="/communication?tab=people">Find people</Link></>
   :user?<Form op="accept" fields={{token:decoded}}><p>Connect with <strong>{verified.name}</strong> and open a direct conversation as {user.email}. Neither side needs to enter a PIN again.</p><Button>Accept &amp; start chatting</Button></Form>
   :<><p>Sign in, then reopen this accept link to start chatting with <strong>{verified.name}</strong>.</p><Link className="btn btn-primary" href="/login">Sign in</Link></>}
  </section></main>;
 }
 return <main className="page"><section className="panel stack"><h1>Workspace invitation</h1><Feedback q={await searchParams}/>{user?<Form op="accept" fields={{token:decoded}}><p>Accept this invitation as {user.email}.</p><Button>Accept invitation</Button></Form>:<><p>Sign in, then reopen your invitation link to accept.</p><Link className="btn" href="/login">Sign in</Link></>}</section></main>
}
