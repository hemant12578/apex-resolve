'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Link2, MessageSquare, Sparkles, X } from 'lucide-react';
import {
  dismissToast,
  ensureInboxStarted,
  useChatUnread,
} from '@/lib/nexconn-client';

function formatUnread(count: number): string {
  return count > 99 ? '99+' : String(count);
}

export function UnreadBadge({ channelId }: { channelId?: string | null }) {
  const { unread } = useChatUnread();
  if (!channelId) return null;
  const count = unread[channelId] ?? 0;
  if (count <= 0) return null;
  return (
    <span className="wa-unread-pill" aria-label={`${count} unread messages`}>
      {formatUnread(count)}
    </span>
  );
}

export function SectionUnreadBadge({
  section,
}: {
  section: 'dm' | 'group' | 'room' | 'all';
}) {
  const { unread } = useChatUnread();
  const prefix =
    section === 'dm' ? 'd' : section === 'group' ? 'c' : section === 'room' ? 'i' : '';
  let total = 0;
  for (const [cid, count] of Object.entries(unread)) {
    if (!prefix || cid.startsWith(prefix)) total += count;
  }
  if (total <= 0) return null;
  return (
    <span className="wa-unread-pill" aria-label={`${total} unread messages`}>
      {formatUnread(total)}
    </span>
  );
}

export function PeopleAcceptLinkBar() {
  const router = useRouter();
  const [copyNote, setCopyNote] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [linkInput, setLinkInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  async function copyMyLink() {
    setBusy(true);
    setCopyNote('');
    try {
      const res = await fetch('/api/chat/contacts?meta=1', { cache: 'no-store' });
      const data = (await res.json()) as { acceptPath?: string; error?: string };
      if (!res.ok || !data.acceptPath) {
        setCopyNote(data.error || 'Could not generate link.');
        return;
      }
      const url = new URL(data.acceptPath, window.location.origin).href;
      await navigator.clipboard.writeText(url);
      setCopyNote('Accept link copied!');
      setTimeout(() => setCopyNote(''), 3000);
    } catch {
      setCopyNote('Open Settings to copy your accept link.');
    } finally {
      setBusy(false);
    }
  }

  async function redeem(e: React.FormEvent) {
    e.preventDefault();
    const token = linkInput.trim();
    if (!token || busy) return;
    setBusy(true);
    setStatus('');
    try {
      const res = await fetch('/api/chat/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'accept_link', token }),
      });
      const data = (await res.json()) as { ok?: boolean; peerId?: string; error?: string };
      if (!res.ok || !data.ok || !data.peerId) {
        setStatus(data.error || 'Invalid or expired accept link.');
        return;
      }
      setLinkInput('');
      setPasteOpen(false);
      router.push('/communication?tab=chats&peer=' + encodeURIComponent(data.peerId));
      router.refresh();
    } catch {
      setStatus('Could not redeem link. Check connection.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wa-accept-tools">
      <div className="wa-accept-actions">
        <button type="button" className="btn wa-mini-btn" onClick={copyMyLink} disabled={busy}>
          {copyNote ? <Check size={14} /> : <Link2 size={14} />}
          <span>{copyNote || 'Copy my accept link'}</span>
        </button>
        <button
          type="button"
          className="btn wa-mini-btn"
          onClick={() => {
            setPasteOpen(!pasteOpen);
            setStatus('');
          }}
        >
          <Sparkles size={14} />
          <span>{pasteOpen ? 'Close' : 'Open accept link'}</span>
        </button>
      </div>
      {pasteOpen && (
        <form onSubmit={redeem} className="wa-accept-form">
          <input
            type="text"
            placeholder="Paste accept link or dm_ token…"
            value={linkInput}
            onChange={(e) => setLinkInput(e.target.value)}
            aria-label="Accept link or token"
          />
          <button type="submit" className="btn btn-primary wa-mini-btn" disabled={busy || !linkInput.trim()}>
            Connect
          </button>
        </form>
      )}
      {status && (
        <small className="wa-accept-error" role="alert">
          {status}
        </small>
      )}
    </div>
  );
}

export default function ChatAlerts() {
  const { toasts } = useChatUnread();

  useEffect(() => {
    void ensureInboxStarted();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void ensureInboxStarted();
      }
    }, 35000);
    return () => clearInterval(timer);
  }, []);

  if (!toasts.length) return null;

  return (
    <div className="wa-toast-stack" role="region" aria-label="New message notifications">
      {toasts.map((toast) => (
        <div key={toast.id} className="wa-toast" role="status">
          <Link
            href={toast.path}
            className="wa-toast-main"
            onClick={() => dismissToast(toast.id)}
          >
            <span className="wa-toast-icon" aria-hidden="true">
              <MessageSquare size={16} />
            </span>
            <div>
              <strong>
                {toast.title}
                <span className="wa-unread-pill">{formatUnread(toast.count)}</span>
              </strong>
              <p>{toast.body}</p>
            </div>
          </Link>
          <button
            type="button"
            className="wa-toast-close"
            onClick={() => dismissToast(toast.id)}
            aria-label="Dismiss notification"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
