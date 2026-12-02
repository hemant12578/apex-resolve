import {NextResponse} from 'next/server';
import {contactList} from '@/lib/contact-list';
import {db, session} from '@/lib/db';
import {createAcceptToken, verifyAcceptToken} from '@/lib/contact-access';
import {acceptDirectByUsers} from '@/lib/nexconn';

export async function GET(req: Request){
  const url = new URL(req.url);
  if (url.searchParams.get('meta') === '1') {
    const {client, user} = await session();
    const [{data: pin, error: pinError}, {data: profile}] = await Promise.all([
      client.rpc('my_contact_pin'),
      client.from('profiles').select('display_name').eq('id', user.id).maybeSingle(),
    ]);
    const displayName = profile?.display_name || user.user_metadata?.display_name || 'Member';
    const acceptToken = createAcceptToken(user.id, displayName);
    return NextResponse.json({
      pin: pin || null,
      setupPending: pinError?.code === 'PGRST202',
      acceptToken,
      acceptPath: '/invite/' + encodeURIComponent(acceptToken),
    }, {headers: {'Cache-Control': 'private, no-store'}});
  }
  return Response.json(await contactList(),{headers:{'Cache-Control':'private, no-store'}});
}

export async function POST(req: Request) {
  try {
    const client = await db();
    const {data: {user}} = await client.auth.getUser();
    if (!user) return NextResponse.json({error: 'Sign in required.'}, {status: 401});
    const body = await req.json() as {operation?: string; token?: string};
    if (body.operation === 'accept_link') {
      const verified = verifyAcceptToken(String(body.token || ''));
      if (!verified) return NextResponse.json({error: 'Accept link is invalid or expired.'}, {status: 400});
      const accepted = await acceptDirectByUsers(user.id, verified.owner);
      return NextResponse.json({ok: true, ...accepted}, {headers: {'Cache-Control': 'private, no-store'}});
    }
    return NextResponse.json({error: 'Unsupported operation.'}, {status: 400});
  } catch (e) {
    return NextResponse.json({error: e instanceof Error ? e.message : 'Request failed.'}, {status: 400});
  }
}
