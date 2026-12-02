import {NextResponse} from 'next/server';
import {db, storageAdmin} from '@/lib/db';
import {
  checkPinAttempt,
  clearPinFailures,
  createAcceptToken,
  recordPinFailure,
  verifyAcceptToken,
} from '@/lib/contact-access';
import {acceptDirectByUsers, syncDirectPairByIds} from '@/lib/nexconn';

const respond = (body: object, status = 200) =>
  NextResponse.json(body, {status, headers: {'Cache-Control': 'private, no-store'}});

export async function GET() {
  try {
    const client = await db();
    const {data: {user}} = await client.auth.getUser();
    if (!user) return respond({error: 'Sign in to manage contacts.'}, 401);

    const [{data: pin, error: pinError}, {data: profile}] = await Promise.all([
      client.rpc('my_contact_pin'),
      storageAdmin().from('profiles').select('display_name').eq('id', user.id).maybeSingle(),
    ]);
    const displayName = profile?.display_name || user.user_metadata?.display_name || 'Member';
    const acceptToken = createAcceptToken(user.id, displayName);
    const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || 'https://apex-resolve-one.vercel.app').replace(/\/$/, '');

    return respond({
      pin: pin || null,
      setupPending: pinError?.code === 'PGRST202',
      acceptToken,
      acceptPath: `/invite/${encodeURIComponent(acceptToken)}`,
      acceptUrl: `${baseUrl}/invite/${encodeURIComponent(acceptToken)}`,
    });
  } catch (e) {
    return respond({error: e instanceof Error ? e.message : 'Could not load contact details.'}, 500);
  }
}

export async function POST(req: Request) {
  try {
    const client = await db();
    const {data: {user}} = await client.auth.getUser();
    if (!user) return respond({error: 'Sign in to manage contacts.'}, 401);

    const body = await req.json() as {peer?: string; operation?: string; pin?: string; token?: string};
    const peer = String(body.peer || '').trim();
    const operation = String(body.operation || '').trim();
    const pin = String(body.pin || '').trim();

    if (operation === 'accept_link') {
      const verified = verifyAcceptToken(String(body.token || ''));
      if (!verified) {
        return respond({ok: false, error: 'That accept link is invalid or expired.'}, 200);
      }
      try {
        const accepted = await acceptDirectByUsers(user.id, verified.owner);
        return respond({ok: true, result: 'accepted', ...accepted});
      } catch (e) {
        return respond({ok: false, error: e instanceof Error ? e.message : 'Could not accept chat link.'}, 200);
      }
    }

    if (!peer || !operation) return respond({error: 'Missing peer or operation.'}, 400);

    if (operation === 'pin') {
      const guard = checkPinAttempt(user.id, peer);
      if (!guard.allowed) {
        const mins = Math.max(1, Math.ceil(guard.retryAfterSeconds / 60));
        return respond({
          ok: false,
          invalidPin: true,
          rateLimited: true,
          error: `Too many wrong PIN attempts. Wait about ${mins} min or send a chat request.`,
        }, 200);
      }
    }

    const {data, error} = await client.rpc('contact_action', {
      peer,
      operation,
      supplied_pin: pin,
    });

    if (error) {
      return respond({error: error.message || 'Operation failed.'}, 400);
    }

    if (data === 'invalid') {
      const nextGuard = recordPinFailure(user.id, peer);
      const hint = nextGuard.allowed
        ? `That PIN did not match (${nextGuard.remaining} ${nextGuard.remaining === 1 ? 'try' : 'tries'} left).`
        : 'Too many wrong PIN attempts. Wait a few minutes or send a chat request.';
      return respond({
        ok: false,
        invalidPin: true,
        rateLimited: !nextGuard.allowed,
        remaining: nextGuard.remaining,
        error: hint,
      }, 200);
    }

    if (operation === 'pin') {
      clearPinFailures(user.id, peer);
    }

    if (data === 'accepted') {
      const pairFilter = `and(sender.eq.${user.id},recipient.eq.${peer}),and(sender.eq.${peer},recipient.eq.${user.id})`;
      const {data: contactRow} = await storageAdmin()
        .from('contact_requests')
        .select('id')
        .or(pairFilter)
        .maybeSingle();
      if (contactRow?.id) {
        await syncDirectPairByIds(user.id, peer, contactRow.id).catch(() => {});
      }
    }

    return respond({ok: true, result: data});
  } catch (e) {
    return respond({error: e instanceof Error ? e.message : 'Contact operation failed.'}, 500);
  }
}
