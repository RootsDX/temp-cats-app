import { useState } from "react";
import { useLocation } from "react-router-dom";
import { useApp } from "../ctx";
import { infoFor } from "../nav";
import Modal from "./Modal";
import { Icon } from "./Icons";

const SECTOR_TIP: Record<string, string> = {
  oil_gas: "In oil and gas this is where statutory inspections, relief-valve tests, hazardous-area certificates and operating permits stay visible and provable.",
  manufacturing: "In manufacturing this is where machine servicing, pressure-equipment inspections, gauge calibration, tooling life and plant licences stay visible and audit-ready.",
  fmcg: "In FMCG this is where calibration, food-safety certificates, cold-chain and line equipment records stay visible and audit-ready.",
};
/** The (i) button on every page: opens a short explanation of the screen. */
export default function InfoButton() {
  const { pathname } = useLocation(); const { me } = useApp(); const [open, setOpen] = useState(false); const i = infoFor(pathname); const sector = me?.portal?.sector;
  const showSector = !!sector && !["/admin", "/system", "/security", "/me", "/assistant"].some((p) => pathname.startsWith(p));
  return <>
    <button className="infobtn icon" onClick={() => setOpen(true)} aria-label={`About ${i.title}`} title={`About ${i.title}`}><Icon name="info" size={18} /></button>
    {open && <Modal title={i.title} onClose={() => setOpen(false)} footer={<button className="btn primary" onClick={() => setOpen(false)}>Got it</button>}>
      <p className="lead">{i.purpose}</p>
      <h4>What you can do here</h4><ul className="ticks">{i.can.map((c) => <li key={c}>{c}</li>)}</ul>
      <h4>Who uses it</h4><p>{i.who}</p>
      {i.tip && <div className="tipbox"><Icon name="sparkle" size={18} /><span>{i.tip}</span></div>}
      {showSector && <div className="tipbox sector"><Icon name="building" size={18} /><span>{SECTOR_TIP[sector!]}</span></div>}
    </Modal>}
  </>;
}
