import { useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Empty, Field } from "../ui";

export default function AdminCurrency() { return <><h2>Exchange rates</h2><ExchangeRates /></>; }
function ExchangeRates() {
  const { toast } = useApp(); const [r, setR] = useState<Record<string, string> | null>(null); const [at, setAt] = useState<string | null>(null); const [code, setCode] = useState("");
  const load = () => api<any>("/fx").then((d) => { setR(Object.fromEntries(Object.entries(d.rates).map(([k, v]) => [k, String(v)]))); setAt(d.updatedAt); }).catch(() => {});
  useEffect(() => { void load(); }, []);
  if (!r) return null;
  const save = async () => { try { await api("/admin/fx", { method: "PUT", body: { rates: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])) } }); toast("Exchange rates saved. People see them after they reload."); await load(); } catch (e: any) { toast(e.message, "err"); } };
  return <Card title="Exchange rates" actions={<button className="btn primary" onClick={save}>Save rates</button>}>
    <p className="muted">People can switch the currency they see from the top bar. Amounts are converted for display only; what was entered is never changed. Rates are units of each currency per 1 US dollar. Check them against your bank or the central bank rate.{at ? ` Last saved ${new Date(at).toLocaleString()}.` : " These are starting rates, not yet confirmed."}</p>
    <div className="fxgrid">{Object.keys(r).sort().map((k) => <Field key={k} label={`1 USD in ${k}`}><input type="number" min="0" step="any" disabled={k === "USD"} value={r[k]} onChange={(e) => setR({ ...r, [k]: e.target.value })} /></Field>)}</div>
    <div className="row"><input aria-label="New currency code" placeholder="Add code, e.g. CAD" maxLength={3} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /><button className="btn" disabled={code.length !== 3} onClick={() => { setR({ ...r, [code]: "1" }); setCode(""); }}>Add currency</button></div></Card>;
}
