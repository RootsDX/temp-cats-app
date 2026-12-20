import { useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import AssistantChat from "../components/AssistantChat";
import { Card } from "../ui";
import { Icon } from "../components/Icons";

export default function Assistant() {
  const { toast } = useApp(); const [lib, setLib] = useState<any>(null); const [prompt, setPrompt] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => { api<any>("/assistant/library").then(setLib).catch((e) => toast(e.message, "err")); }, [toast]);
  return <>
    <div className="greet"><h1>CATS Assistant</h1><p>Ask in plain words. I know the application and can read live figures for the areas your role covers.</p></div>
    <div className="assist-grid">
      <section className="panel assist-main"><AssistantChat roomy prompt={prompt} /></section>
      <aside><Card title="What I can help with">{!lib ? <span className="spinner" /> : <div className="topics">{lib.domains.map((d: any) => <details key={d.id}><summary><Icon name="book" size={16} />{d.label}<small>{d.articles.length}</small></summary><ul>{d.articles.map((a: any) => <li key={a.id}><button type="button" className="topic-link" onClick={() => { setPrompt({ text: `Tell me about ${a.title}`, n: Date.now() }); document.querySelector(".assist-main")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>{a.title}</button></li>)}</ul></details>)}</div>}
        <p className="muted small">Select a topic to ask about it. Topics outside your role stay closed. If you need one, ask your Global Admin.</p></Card></aside>
    </div></>;
}
