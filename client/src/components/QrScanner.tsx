import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import jsQR from "jsqr";

/**
 * A pop-up camera scanner. It asks for the camera, tells the person to centre the QR code in the frame and
 * returns the text it reads. Uses the browser's BarcodeDetector where there is one and jsQR everywhere else,
 * so it also works on iPhones and desktop browsers. A photo of the code can be chosen instead.
 */
export default function QrScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null); const canvas = useRef<HTMLCanvasElement>(null); const file = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"asking" | "scanning" | "error">("asking"); const [msg, setMsg] = useState(""); const [facing, setFacing] = useState<"environment" | "user">("environment"); const done = useRef(false);
  useEffect(() => {
    let stop = false, stream: MediaStream | undefined, raf = 0; done.current = false; setState("asking"); setMsg("");
    const finish = (t: string) => { if (done.current || !t) return; done.current = true; try { navigator.vibrate?.(60); } catch { /* ignore */ } onResult(t); };
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setState("error"); setMsg(window.isSecureContext ? "This browser cannot open the camera." : "The camera needs a secure (https) connection."); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (stop) return stream.getTracks().forEach((t) => t.stop());
        const v = video.current!; v.srcObject = stream; await v.play(); setState("scanning");
        const det = "BarcodeDetector" in window ? new (window as any).BarcodeDetector({ formats: ["qr_code"] }) : null; const c = canvas.current!; const g = c.getContext("2d", { willReadFrequently: true })!;
        const tick = async () => {
          if (stop || done.current) return;
          if (v.readyState >= 2 && v.videoWidth) {
            try {
              if (det) { const r = await det.detect(v); if (r[0]?.rawValue) return finish(r[0].rawValue); }
              else { const w = Math.min(640, v.videoWidth), h = Math.round(w * v.videoHeight / v.videoWidth); c.width = w; c.height = h; g.drawImage(v, 0, 0, w, h); const code = jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" }); if (code?.data) return finish(code.data); }
            } catch { /* frame not ready */ }
          }
          raf = window.setTimeout(() => requestAnimationFrame(tick), det ? 0 : 90) as unknown as number;
        };
        void tick();
      } catch (e: any) {
        setState("error"); setMsg(e?.name === "NotAllowedError" || e?.name === "SecurityError" ? "Camera access was blocked. Allow the camera for this site in your browser settings, then try again, or choose a photo of the code." : e?.name === "NotFoundError" ? "No camera was found on this device. Choose a photo of the code instead." : "The camera could not be started. Choose a photo of the code instead.");
      }
    })();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", key);
    return () => { stop = true; clearTimeout(raf); stream?.getTracks().forEach((t) => t.stop()); window.removeEventListener("keydown", key); };
  }, [facing]); // eslint-disable-line
  const fromPhoto = (f?: File) => {
    if (!f) return; const img = new Image(); img.onload = () => {
      const c = canvas.current!; const s = Math.min(1, 1200 / Math.max(img.width, img.height)); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); const g = c.getContext("2d")!; g.drawImage(img, 0, 0, c.width, c.height);
      const code = jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height); URL.revokeObjectURL(img.src); if (code?.data) onResult(code.data); else { setState("error"); setMsg("No QR code was found in that photo. Try a closer, sharper picture."); }
    }; img.src = URL.createObjectURL(f);
  };
  return createPortal(
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="Scan a QR code" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal qrmodal">
        <header className="row" style={{ justifyContent: "space-between", alignItems: "center" }}><h3 style={{ margin: 0 }}>Scan a QR code</h3><button className="btn ghost" onClick={onClose} aria-label="Close scanner">✕</button></header>
        <div className="qrview">
          <video ref={video} muted playsInline autoPlay />
          <div className="qrframe" aria-hidden="true"><i /><i /><i /><i /><span /></div>
          {state === "asking" && <div className="qrnote">Allow camera access when your browser asks.</div>}
        </div>
        <p className="qrhint" role="status">{state === "error" ? msg : "Position the camera over the QR code and hold it steady inside the frame. It opens by itself when it is read."}</p>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button className="btn" onClick={() => setFacing(facing === "environment" ? "user" : "environment")}>Switch camera</button>
          <input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { fromPhoto(e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn" onClick={() => file.current?.click()}>Choose a photo</button>
          <button className="btn" onClick={onClose}>Type the number instead</button>
        </div>
        <canvas ref={canvas} hidden />
      </div>
    </div>,
    document.body);
}
