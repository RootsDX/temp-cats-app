import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { Icon } from "./Icons";

interface Msg { who: "me" | "bot"; text: string; links?: { to: string; label: string }[]; topics?: string[]; blocked?: boolean; source?: string }
/** The conversation itself, shared by the floating panel and the full page. History is kept for the browser session only. */
export default function AssistantChat({ roomy, onNavigate, prompt }: { roomy?: boolean; onNavigate?: () => void; prompt?: { text: string; n: number } | null }) {
  const { me, toast } = useApp(); const key = `cats.assistant.${me!.id}`;
  const [msgs, setMsgs] = useState<Msg[]>(() => { try { return JSON.parse(sessionStorage.getItem(key) ?? "[]"); } catch { return []; } });
  const [text, setText] = useState(""); const [busy, setBusy] = useState(false); const [lib, setLib] = useState<any>(null); const end = useRef<HTMLDivElement>(null);
  useEffect(() => { api<any>("/assistant/library").then(setLib).catch((e) => toast(e.message, "err")); }, [toast]);
  useEffect(() => { try { sessionStorage.setItem(key, JSON.stringify(msgs.slice(-40))); } catch { /* ignore */ } end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, busy, key]);
  const ask = async (q: string) => {
    q = q.trim(); if (!q || busy) return; setText(""); setMsgs((m) => [...m, { who: "me", text: q }]); setBusy(true);
    try { const r = await api<any>("/assistant/chat", { method: "POST", body: { message: q } }); setMsgs((m) => [...m, { who: "bot", text: r.text, links: r.links, topics: r.topics, blocked: r.blocked, source: r.source }]); }
    catch (e: any) { setMsgs((m) => [...m, { who: "bot", text: e.message, blocked: true }]); } finally { setBusy(false); }
  };
  const lastN = useRef(0); const askRef = useRef(ask); askRef.current = ask;
  useEffect(() => { if (prompt && prompt.n !== lastN.current) { lastN.current = prompt.n; void askRef.current(prompt.text); } }, [prompt]);
  const first = me!.name.split(" ")[0];
  return <div className={`chat ${roomy ? "roomy" : ""}`}>
    <div className="chat-scroll" role="log" aria-live="polite">
      {msgs.length === 0 && <div className="chat-hello"><span className="orb"><Icon name="sparkle" size={26} /></span><h3>Hello {first}, how can I help?</h3>
        <p>Ask how to do something in CATS, or ask about live figures in your area. I only answer about what your role covers{lib?.roles?.length ? ` (${[...new Set<string>(lib.roles)].join(", ")})` : ""}.</p>
        <div className="chips">{(lib?.suggestions ?? []).map((s: string) => <button key={s} className="chip" onClick={() => void ask(s)}>{s}</button>)}</div></div>}
      {msgs.map((m, i) => <div key={i} className={`bubble ${m.who} ${m.blocked ? "blocked" : ""}`}><p>{m.text}</p>
        {!!m.links?.length && <div className="blinks">{m.links.map((l) => <Link key={l.to} to={l.to} onClick={onNavigate}><Icon name="link" size={14} />{l.label}</Link>)}</div>}
        {!!m.topics?.length && <div className="chips sm"><small>Related:</small>{m.topics.map((t) => <button key={t} className="chip" onClick={() => void ask(t)}>{t}</button>)}</div>}
        {m.who === "bot" && m.source === "data" && <small className="src">Live figures from your data, limited to your scope.</small>}</div>)}
      {busy && <div className="bubble bot typing" aria-label="Assistant is typing"><i /><i /><i /></div>}
      <div ref={end} />
    </div>
    <form className="chat-in" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about assets, approvals, maintenance…" maxLength={500} aria-label="Ask the CATS Assistant" autoFocus={roomy} />
      <button className="btn primary" disabled={busy || !text.trim()} aria-label="Send"><Icon name="send" size={18} /></button>
    </form>
    {msgs.length > 0 && <button className="linkbtn clear" onClick={() => setMsgs([])}>Clear conversation</button>}
  </div>;
}
