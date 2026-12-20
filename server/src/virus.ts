import net from "node:net";
import { HttpError } from "./errors.js";

/** The standard anti-virus test string (harmless). Always blocked, so the control can be demonstrated without a scanner. */
export const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const infected = () => new HttpError(422, "The file failed the virus scan and was rejected.", "FIL-002");

function clamd(buf: Buffer, host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port }); let out = ""; s.setTimeout(15000, () => { s.destroy(); reject(new Error("timeout")); });
    s.on("error", reject); s.on("data", (d) => (out += d.toString())); s.on("close", () => resolve(out.replace(/\0/g, "").trim()));
    s.write("zINSTREAM\0");
    for (let i = 0; i < buf.length; i += 65536) { const c = buf.subarray(i, i + 65536); const h = Buffer.alloc(4); h.writeUInt32BE(c.length); s.write(h); s.write(c); }
    s.write(Buffer.alloc(4)); // end of stream
  });
}
/** Call after format validation. Uses ClamAV (CLAMD_HOST / CLAMD_PORT) when configured; fails closed unless CLAMD_FAIL_OPEN=true. */
export async function assertClean(buf: Buffer) {
  if (buf.includes(EICAR)) throw infected();
  const host = process.env.CLAMD_HOST; if (!host) return;
  try { const r = await clamd(buf, host, Number(process.env.CLAMD_PORT ?? 3310)); if (/FOUND$/.test(r)) throw infected(); if (!/OK$/.test(r)) throw new Error(r || "no answer"); }
  catch (e: any) { if (e instanceof HttpError) throw e; if (process.env.CLAMD_FAIL_OPEN === "true") return; throw new HttpError(503, "The virus scanner is unavailable, so the upload was not accepted. Try again shortly.", "FIL-004"); }
}
export const scannerStatus = () => ({ builtinTestSignature: true, clamav: !!process.env.CLAMD_HOST, failOpen: process.env.CLAMD_FAIL_OPEN === "true" });
