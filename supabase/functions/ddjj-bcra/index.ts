// DDJJ al BCRA (carpeta "Transferencias" de Drive) para los usuarios de la app, sin darles acceso al Drive.
// Acciones (POST JSON, con la sesión del usuario; exige el permiso "importes", el mismo del Dashboard BCRA):
//   { accion:'listar' }               -> archivos de la carpeta Transferencias
//   { accion:'descargar', file_id }   -> bytes del archivo (solo si está en esa carpeta)
// Habla con el Apps Script "comex_ddjj_bcra" con su propio token (secretos_integracion: 'ddjj_bcra'; URL en 'ddjj_bcra_url').
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "Content-Disposition, X-Nombre, X-Mime",
};
const jerr = (m: string, s = 400) => new Response(JSON.stringify({ error: m }), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const jok = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });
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
  const { data: ok } = await user.rpc("tiene", { p: "importes" });
  if (ok !== true) return jerr("No tenés permiso para ver las DDJJ", 403);

  let b: any; try { b = await req.json(); } catch { return jerr("JSON inválido"); }

  const svc = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: sec } = await svc.from("secretos_integracion").select("nombre,valor").in("nombre", ["ddjj_bcra", "ddjj_bcra_url"]);
  const token = sec?.find((s: any) => s.nombre === "ddjj_bcra")?.valor, dest = sec?.find((s: any) => s.nombre === "ddjj_bcra_url")?.valor;
  if (!token || !dest || !/^https:\/\/script\.google\.com\//.test(dest)) return jerr("Las DDJJ todavía no están configuradas", 503);

  const llamar = async (cuerpo: Record<string, unknown>) => {
    let r: Response;
    try { r = await fetch(dest, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token, ...cuerpo }), redirect: "follow" }); }
    catch { throw new Error("No pude conectar con Drive"); }
    let d: any; try { d = await r.json(); } catch { throw new Error("Drive no respondió bien"); }
    if (!d?.ok) throw new Error(d?.error || "Drive rechazó el pedido");
    return d;
  };

  try {
    if (b?.accion === "listar") return jok({ archivos: (await llamar({ accion: "listar" })).archivos });
    if (b?.accion === "descargar") {
      if (!esDriveId(b.file_id)) return jerr("Datos inválidos");
      const d = await llamar({ accion: "descargar", id: b.file_id });
      const bin = Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0));
      const nombre = String(d.nombre || "archivo").replace(/[\r\n"]/g, "");
      return new Response(bin, { status: 200, headers: { ...CORS, "Content-Type": d.mime || "application/octet-stream",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`, "X-Nombre": encodeURIComponent(nombre), "X-Mime": d.mime || "" } });
    }
    return jerr("Acción desconocida");
  } catch (e) { return jerr((e as Error).message || "Error", 502); }
});
