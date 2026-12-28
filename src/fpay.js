import {createHash, createHmac} from "node:crypto";
import {fail} from "./db.js";

export const fpayOrigin = "https://ecommerce.fpay.az";
export const paymentKeyPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function fpayAvailable() {
  return process.env.FPAY_ENABLED === "true" && Boolean(process.env.FPAY_USERNAME &&
    process.env.FPAY_AUTH_KEY && process.env.FPAY_MERCHANT_NAME);
}
export async function fpayRequest(path, payload) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now()/1000));
  const digest = createHash("sha256").update(body).digest("hex");
  const signature = createHmac("sha256",process.env.FPAY_AUTH_KEY)
    .update([timestamp,"POST",path,digest].join(".")).digest("hex");
  let response, result;
  try {
    response = await fetch(fpayOrigin+path,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"Content-Type":"application/json",Accept:"application/json",
        "X-Api-Key":process.env.FPAY_USERNAME,"X-Timestamp":timestamp,"X-Signature":signature},
      body,
    });
    result = await response.json();
  } catch {
    fail(502,"Fizza Pay ilə əlaqə qurulmadı. Yenidən cəhd edin.");
  }
  if (!response.ok || result?.status !== "OK" || !result.data) {
    console.error("FPAY",path,response.status,String(result?.meta?.requestTrackId || "").replace(/[^a-zA-Z0-9_-]/g,"").slice(0,80));
    fail(502,"Fizza Pay sorğunu təsdiqləmədi.");
  }
  return result.data;
}
