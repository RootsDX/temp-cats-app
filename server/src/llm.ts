import crypto from "node:crypto";
import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { readSetting, writeSetting } from "./settings.js";
import { audit } from "./audit.js";
import { bad, forbidden } from "./errors.js";

/**
 * Optional language-model power for the CATS Assistant. A Global Admin adds the company's own key.
 * The key is encrypted at rest, never returned by the API, and the model only ever sees the question,
 * the person's role and the CATS help articles that role may read. Live figures stay with the rule engine.
 */
export type Provider = "anthropic" | "openai" | "openai_compatible";
export interface LlmConfig { provider: Provider; model: string; baseUrl?: string; keyEnc: string; last4: string; updatedAt?: string }
const PROVIDERS: Provider[] = ["anthropic", "openai", "openai_compatible"];
const DEFAULT_MODEL: Record<Provider, string> = { anthropic: "claude-sonnet-5-5", openai: "gpt-4o-mini", openai_compatible: "" };

const isAdmin = (u: AuthUser) => u.assignments.some((a) => a.role === "global_admin");
const secret = () => crypto.createHash("sha256").update("cats-llm:" + (process.env.LLM_KEY_SECRET ?? process.env.JWT_SECRET ?? "dev-only-secret-change-me")).digest();
export function seal(text: string) { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv("aes-256-gcm", secret(), iv); const enc = Buffer.concat([c.update(text, "utf8"), c.final()]); return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join("."); }
export function unseal(s: string) { const [iv, tag, enc] = s.split(".").map((x) => Buffer.from(x, "base64")); const d = crypto.createDecipheriv("aes-256-gcm", secret(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(enc), d.final()]).toString("utf8"); }

/** A custom endpoint must be public https, so the server cannot be pointed at internal addresses. */
export function checkBaseUrl(raw: string) {
  let u: URL; try { u = new URL(raw); } catch { throw bad("The endpoint is not a valid web address."); }
  const h = u.hostname.toLowerCase();
  if (u.protocol !== "https:" && process.env.NODE_ENV !== "test") throw bad("The endpoint must start with https://.");
  if (process.env.NODE_ENV !== "test" && (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h === "::1" || h.startsWith("[")))
    throw bad("The endpoint must be a public address, not an internal one.");
  return u.toString().replace(/\/+$/, "");
}

const mask = (c: LlmConfig | null | undefined) => c ? { configured: true, provider: c.provider, model: c.model, baseUrl: c.baseUrl ?? null, keyHint: `…${c.last4}`, updatedAt: c.updatedAt ?? null } : { configured: false, provider: null, model: null, baseUrl: null, keyHint: null, updatedAt: null };
const load = async (q: Queryable, clientId: string | null | undefined) => clientId ? (await readSetting<LlmConfig>(q, "assistant_llm", clientId)).value ?? null : null;

export async function getLlm(q: Queryable, u: AuthUser) { if (!u.clientId || !isAdmin(u)) throw forbidden("Only a Global Admin can see the language-model settings."); return { ...mask(await load(q, u.clientId)), providers: PROVIDERS, defaults: DEFAULT_MODEL }; }
export async function saveLlm(q: Queryable, u: AuthUser, body: any) {
  if (!u.clientId || !isAdmin(u)) throw forbidden("Only a Global Admin can change the language-model settings.");
  const provider = body?.provider as Provider; if (!PROVIDERS.includes(provider)) throw bad("Choose a provider.");
  const model = String(body?.model ?? "").trim() || DEFAULT_MODEL[provider]; if (!model) throw bad("Enter the model name.");
  const old = await load(q, u.clientId); const key = String(body?.apiKey ?? "").trim();
  if (!key && !old) throw bad("Paste the API key.");
  if (key && (key.length < 12 || /\s/.test(key))) throw bad("That does not look like an API key.");
  const baseUrl = provider === "openai_compatible" ? checkBaseUrl(String(body?.baseUrl ?? "")) : undefined;
  const cfg: LlmConfig = { provider, model, baseUrl, keyEnc: key ? seal(key) : old!.keyEnc, last4: key ? key.slice(-4) : old!.last4, updatedAt: new Date().toISOString() };
  await writeSetting(q, "assistant_llm", u.clientId, cfg, u.id);
  await audit(q, u, { objectType: "setting", objectId: "assistant_llm", action: "assistant.llm.save", unitId: null, reason: null, before: old ? { provider: old.provider, model: old.model } : null, after: { provider, model } } as any);
  return mask(cfg);
}
export async function removeLlm(q: Queryable, u: AuthUser) {
  if (!u.clientId || !isAdmin(u)) throw forbidden("Only a Global Admin can change the language-model settings.");
  await q.query(`DELETE FROM app_settings WHERE key=$1`, [`assistant_llm@${u.clientId}`]);
  await audit(q, u, { objectType: "setting", objectId: "assistant_llm", action: "assistant.llm.remove", unitId: null, reason: null, before: null, after: null } as any);
  return mask(null);
}

async function call(cfg: LlmConfig, system: string, user: string): Promise<string> {
  const key = unseal(cfg.keyEnc); const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
  try {
    if (cfg.provider === "anthropic") {
      const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: ctl.signal, headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: cfg.model, max_tokens: 500, system, messages: [{ role: "user", content: user }] }) });
      const j: any = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j?.error?.message ?? `The provider answered ${r.status}.`);
      return String(j?.content?.map((c: any) => c.text ?? "").join("") ?? "").trim();
    }
    const base = cfg.provider === "openai" ? "https://api.openai.com/v1" : cfg.baseUrl!;
    const r = await fetch(`${base}/chat/completions`, { method: "POST", signal: ctl.signal, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: cfg.model, max_tokens: 500, messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
    const j: any = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j?.error?.message ?? `The provider answered ${r.status}.`);
    return String(j?.choices?.[0]?.message?.content ?? "").trim();
  } finally { clearTimeout(t); }
}

export async function testLlm(q: Queryable, u: AuthUser) {
  if (!u.clientId || !isAdmin(u)) throw forbidden("Only a Global Admin can test the language-model settings.");
  const cfg = await load(q, u.clientId); if (!cfg) throw bad("Save a key first.");
  try { const out = await call(cfg, "Reply with the single word OK.", "Say OK."); return { ok: true, reply: out.slice(0, 40) }; }
  catch (e: any) { return { ok: false, error: String(e?.message ?? e).slice(0, 200) }; }
}

/** Used by the assistant when the rule engine has no confident answer. Returns null when no key is set or the call fails. */
export async function askLlm(q: Queryable, u: AuthUser, question: string, ctx: { role: string; sector?: string; articles: { title: string; body: string }[] }): Promise<string | null> {
  const cfg = await load(q, u.clientId); if (!cfg) return null;
  const system = ["You are the CATS Assistant inside the Critical Asset Tracking System.", "Answer only questions about using CATS. Use only the help articles supplied; if they do not cover the question, say so briefly and suggest asking an administrator.",
    "Never invent figures, counts, asset names or settings. Do not give legal advice. Keep answers under 120 words, in plain language, with numbered steps for how-to questions.", `The person's role is ${ctx.role}.${ctx.sector ? ` The company sector is ${ctx.sector}.` : ""}`].join(" ");
  const user = `Help articles:\n${ctx.articles.map((a, i) => `[${i + 1}] ${a.title}: ${a.body}`).join("\n")}\n\nQuestion: ${question.slice(0, 500)}`;
  try { const out = await call(cfg, system, user); return out || null; } catch { return null; }
}
export const llmStatus = async (q: Queryable, u: AuthUser) => { const c = await load(q, u.clientId); return c ? { configured: true, provider: c.provider, model: c.model } : { configured: false }; };
