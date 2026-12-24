// Archivos de los requerimientos de Aduana (Drive) para los usuarios de la app, sin darles acceso al Drive.
// Acciones (POST JSON, con la sesión del usuario):
//   { accion:'listar', requerimiento_id }              -> archivos de la carpeta del requerimiento y de cada despacho
//   { accion:'descargar', requerimiento_id, file_id }  -> bytes del archivo (solo si pertenece a ese requerimiento)
//   { accion:'subir', requerimiento_id, nombre, mime, b64 } -> guarda una respuesta en la carpeta del requerimiento (exige poder editar)
// Habla con el Apps Script "comex_requerimientos" usando su propio token (secretos_integracion: 'requerimientos_archivos'; URL en 'requerimientos_archivos_url').
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers": "Content-Disposition, X-Nombre, X-Mime",
};
const jerr = (m: string, s = 400) => new Response(JSON.stringify({ error: m }), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const jok = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });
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
  if (!esId(b?.requerimiento_id)) return jerr("Datos inválidos");

  // el usuario solo llega a lo que la app ya le muestra (RLS)
  const { data: rq } = await user.from("requerimientos").select("id,carpeta_id").eq("id", b.requerimiento_id).maybeSingle();
  if (!rq) return jerr("Requerimiento no encontrado", 404);
  const { data: ds } = await user.from("requerimiento_despachos").select("id,despacho_numero,carpeta_id").eq("requerimiento_id", rq.id);
  const carpetas: { id: string; despacho: string | null }[] = [];
  if (esDriveId(rq.carpeta_id)) carpetas.push({ id: rq.carpeta_id, despacho: null });
  (ds ?? []).forEach((d: any) => { if (esDriveId(d.carpeta_id)) carpetas.push({ id: d.carpeta_id, despacho: d.despacho_numero }); });

  const svc = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: sec } = await svc.from("secretos_integracion").select("nombre,valor").in("nombre", ["requerimientos_archivos", "requerimientos_archivos_url"]);
  const token = sec?.find((s: any) => s.nombre === "requerimientos_archivos")?.valor, dest = sec?.find((s: any) => s.nombre === "requerimientos_archivos_url")?.valor;
  if (!token || !dest || !/^https:\/\/script\.google\.com\//.test(dest)) return jerr("Los archivos de requerimientos todavía no están configurados", 503);

  const llamar = async (cuerpo: Record<string, unknown>) => {
    let r: Response;
    try { r = await fetch(dest, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token, ...cuerpo }), redirect: "follow" }); }
    catch { throw new Error("No pude conectar con Drive"); }
    let d: any; try { d = await r.json(); } catch { throw new Error("Drive no respondió bien"); }
    if (!d?.ok) throw new Error(d?.error || "Drive rechazó el pedido");
    return d;
  };
  const listar = async () => {
    const res = await Promise.all(carpetas.map((c) => llamar({ accion: "listar", carpeta: c.id }).then((d) => (d.archivos as any[]).map((a) => ({ ...a, despacho: c.despacho }))).catch(() => [])));
    return res.flat();
  };

  try {
    if (b.accion === "listar") return jok({ archivos: await listar() });

    if (b.accion === "descargar") {
      if (!esDriveId(b.file_id)) return jerr("Datos inválidos");
      if (!(await listar()).some((a: any) => a.id === b.file_id)) return jerr("El archivo no es de este requerimiento", 404);
      const d = await llamar({ accion: "descargar", id: b.file_id });
      const bin = Uint8Array.from(atob(d.b64), (c) => c.charCodeAt(0));
      const nombre = String(d.nombre || "archivo").replace(/[\r\n"]/g, "");
      return new Response(bin, { status: 200, headers: { ...CORS, "Content-Type": d.mime || "application/octet-stream",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`, "X-Nombre": encodeURIComponent(nombre), "X-Mime": d.mime || "" } });
    }

    if (b.accion === "subir") {
      if (!esDriveId(rq.carpeta_id)) return jerr("El requerimiento no tiene carpeta", 400);
      if (typeof b.b64 !== "string" || b.b64.length < 4) return jerr("Archivo vacío");
      // solo quien puede editar requerimientos (RLS de update)
      const { data: w } = await user.from("requerimientos").update({ actualizado_en: new Date().toISOString() }).eq("id", rq.id).select("id");
      if (!w?.length) return jerr("No tenés permiso para subir archivos", 403);
      const d = await llamar({ accion: "subir", carpeta: rq.carpeta_id, nombre: String(b.nombre || "respuesta"), mime: String(b.mime || ""), b64: b.b64 });
      return jok({ id: d.id, nombre: d.nombre });
    }
    return jerr("Acción desconocida");
  } catch (e) { return jerr((e as Error).message || "Error", 502); }
});
