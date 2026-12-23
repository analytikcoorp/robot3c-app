// Entrega los archivos de Drive a los usuarios de la app (ver / descargar), sin que tengan acceso al Drive.
// 1) Valida la sesión del usuario y que pueda leer el registro (documentos / despachos_pendientes / facturas_pendientes) por RLS.
// 2) Le pide el archivo al Apps Script "comex_drive_descarga" (web app que corre con la cuenta corporate@), con su token propio
//    (secretos_integracion, nombre 'drive_descarga'; la URL del web app está en la fila 'drive_descarga_url').
// 3) Devuelve los bytes. La app nunca recibe un enlace de Drive.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "Content-Disposition, X-Nombre, X-Mime",
};
const jerr = (m: string, s = 400) => new Response(JSON.stringify({ error: m }), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const TABLAS = new Set(["documentos", "despachos_pendientes", "facturas_pendientes"]);
const esId = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x);
const esDriveId = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{10,80}$/.test(x);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return jerr("POST", 405);
  const tok = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!tok) return jerr("Sin sesión", 401);
  const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const user = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${tok}` } }, auth: { persistSession: false } });
  const { data: u } = await user.auth.getUser(tok);
  if (!u?.user) return jerr("Sesión inválida", 401);

  let b: any; try { b = await req.json(); } catch { return jerr("JSON inválido"); }
  if (!TABLAS.has(b?.tabla) || !esId(b?.id)) return jerr("Datos inválidos");

  // el usuario solo llega a los registros que la app ya le muestra (RLS)
  const { data: reg } = await user.from(b.tabla).select("drive_file_id,drive_url").eq("id", b.id).maybeSingle();
  let fid = reg?.drive_file_id ?? null;
  if (!fid && reg?.drive_url) fid = String(reg.drive_url).match(/\/d\/([A-Za-z0-9_-]{10,80})/)?.[1] ?? String(reg.drive_url).match(/[?&]id=([A-Za-z0-9_-]{10,80})/)?.[1] ?? null;
  if (!reg || !esDriveId(fid)) return jerr("Archivo no encontrado", 404);

  const svc = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: sec } = await svc.from("secretos_integracion").select("nombre,valor").in("nombre", ["drive_descarga", "drive_descarga_url"]);
  const token = sec?.find((s: any) => s.nombre === "drive_descarga")?.valor, dest = sec?.find((s: any) => s.nombre === "drive_descarga_url")?.valor;
  if (!token || !dest || !/^https:\/\/script\.google\.com\//.test(dest)) return jerr("La descarga de archivos todavía no está configurada", 503);

  let r: Response;
  try {
    r = await fetch(dest, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token, id: fid }), redirect: "follow" });
  } catch { return jerr("No pude conectar con Drive", 502); }
  let d: any; try { d = await r.json(); } catch { return jerr("Drive no respondió bien", 502); }
  if (!d?.ok) return jerr(d?.error || "No se pudo traer el archivo", 502);

  const bin = Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0));
  const nombre = String(d.nombre || "archivo").replace(/[\r\n"]/g, "");
  return new Response(bin, { status: 200, headers: { ...CORS, "Content-Type": d.mime || "application/octet-stream",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`, "X-Nombre": encodeURIComponent(nombre), "X-Mime": d.mime || "" } });
});
