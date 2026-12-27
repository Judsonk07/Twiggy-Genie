import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { ErrorBody } from '@/lib/domain/errors';

export type ToolReply<T = Record<string, unknown>> = { ok: true; data: T } | { ok: false; code: string; error: ErrorBody['error'] };
export type Call = <T = Record<string, unknown>>(name: string, args?: Record<string, unknown>) => Promise<ToolReply<T>>;

export async function evalToken(base: string, body: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json() as { token?: string };
  if (res.status !== 200 || !json.token) throw new Error(`POST /api/eval/token returned ${res.status}: ${JSON.stringify(json)}`);
  return json.token;
}

export function reply<T>(result: unknown): ToolReply<T> {
  const r = result as { isError?: boolean; structuredContent?: T; content?: { type: string; text?: string }[] };
  if (!r.isError && r.structuredContent) return { ok: true, data: r.structuredContent };
  const text = r.content?.find((c) => c.type === 'text')?.text ?? '';
  const parsed = JSON.parse(text) as ErrorBody;
  return { ok: false, code: parsed.error.code, error: parsed.error };
}

/** Connects with the official v2 client. */
export async function connect(base: string, token: string): Promise<{ call: Call; client: Client; close: () => Promise<void> }> {
  const client = new Client({ name: 'twiggy-script', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call: Call = async <T>(name: string, args: Record<string, unknown> = {}) => reply<T>(await client.callTool({ name, arguments: args }));
  return { call, client, close: () => client.close() };
}

export const connectAs = async (base: string, profile: Record<string, unknown>) => connect(base, await evalToken(base, profile));
