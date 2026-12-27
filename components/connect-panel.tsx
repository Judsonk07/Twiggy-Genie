'use client';

import { useState } from 'react';
import type { McpTokenView } from '@/lib/auth/tokens';
import { api, messageOf } from './ui/api';
import { ErrorNote } from './ui/notes';

const clients = (url: string, token: string): { name: string; note: string; code: string }[] => [
  { name: 'Claude Code', note: 'Run this in a terminal.', code: `claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${token}"` },
  { name: 'Cursor', note: 'Add this to ~/.cursor/mcp.json.', code: JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2) },
  { name: 'Claude Desktop', note: 'Add this to claude_desktop_config.json and restart the app. It uses the mcp-remote bridge and needs Node.js.', code: JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${TWIGGY_AUTH}', '--no-oauth'], env: { TWIGGY_AUTH: `Bearer ${token}` } } } }, null, 2) },
  { name: 'MCP Inspector', note: 'Run the command, choose Streamable HTTP, enter the address, and add the header.', code: `npx @modelcontextprotocol/inspector\n\nURL:    ${url}\nHeader: Authorization: Bearer ${token}` },
];
const date = (iso: string) => iso.slice(0, 10);

function Code({ children, label }: { children: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative mt-2">
      <pre tabIndex={0} aria-label={label} className="overflow-x-auto rounded-xl bg-ink p-4 pr-24 text-sm leading-relaxed text-white">{children}</pre>
      <button className="absolute right-2.5 top-2.5 min-h-9 rounded-lg bg-white px-3 text-sm font-semibold text-ink" onClick={() => { navigator.clipboard.writeText(children).then(() => setCopied(true), () => setCopied(false)); }}><span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span></button>
    </div>
  );
}

export function ConnectPanel({ url, initial }: { url: string; initial: McpTokenView[] }) {
  const [tokens, setTokens] = useState(initial);
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      setTokens((await api<{ tokens: McpTokenView[] }>('/api/tokens')).tokens);
    } catch (e) { setError(messageOf(e)); }
    setBusy(false);
  }

  return (
    <div className="space-y-10">
      <section>
        <h2 className="text-xl">1. Create a token</h2>
        <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { setCreated((await api<{ token: string }>('/api/tokens', 'POST', { label })).token); setLabel(''); }); }}>
          <label className="min-w-52 flex-1 font-semibold">Name it after the assistant<input className="field mt-1.5 font-normal" value={label} maxLength={40} placeholder="Claude Code" onChange={(e) => setLabel(e.target.value)} /></label>
          <button className="btn-main" disabled={busy}>Create token</button>
        </form>
        {created && <div className="mt-4" role="status"><p className="font-semibold">Copy it now. It is shown only once and works for 90 days.</p><Code label="Your new token">{created}</Code></div>}
        {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
        {tokens.length > 0 && (
          <ul className="card mt-5 divide-y divide-line">
            {tokens.map((t) => <li key={t.id} className="flex items-center gap-3 px-4 py-3"><div className="min-w-0 flex-1"><p className="truncate font-semibold">{t.label}</p><p className="text-sm text-muted">Created {date(t.created_at)} · {t.last_used_at ? `last used ${date(t.last_used_at)}` : 'not used yet'} · expires {date(t.expires_at)}</p></div>
              <button className="btn-plain !min-h-10 !px-4 text-sm" disabled={busy} aria-label={`Revoke ${t.label}`} onClick={() => void run(async () => { await api(`/api/tokens/${t.id}`, 'DELETE'); })}>Revoke</button></li>)}
          </ul>
        )}
      </section>
      <section>
        <h2 className="text-xl">2. Add Twiggy to your assistant</h2>
        <p className="mt-1 text-muted">{created ? 'Your new token is already filled in.' : 'Create a token first and it will be filled in here.'}</p>
        <div className="mt-4 space-y-7">{clients(url, created ?? 'YOUR_TOKEN').map((c) => <div key={c.name}><h3 className="text-lg">{c.name}</h3><p className="text-sm text-muted">{c.note}</p><Code label={`${c.name} setup`}>{c.code}</Code></div>)}</div>
      </section>
    </div>
  );
}
