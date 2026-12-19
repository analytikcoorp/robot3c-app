import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

// Archivos que se cargaron desde la app (facturas, proformas) y faltan subir a la carpeta de la op en Drive.
// Token propio (secretos_integracion, nombre 'archivos_app'; propiedad ARCHIVOS_TOKEN del script).
Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  const { data: sec } = await db.from("secretos_integracion").select("valor").eq("nombre", "archivos_app").maybeSingle();
  if (!sec || !body?.token || body.token !== sec.valor) return json({ error: "No autorizado" }, 401);
  const accion = body.accion ?? "pendientes";

  if (accion === "pendientes") {
    const { data } = await db.from("archivos_a_drive")
      .select("id,operacion_id,ruta,nombre,tipo,mime,operaciones!inner(op_numero,pedido:pedidos(producto))")
      .is("subido_en", null).not("operaciones.op_numero", "is", null).order("creado_en").limit(20);
    const out: any[] = [];
    for (const x of data ?? []) {
      const o: any = (x as any).operaciones;
      const { data: s } = await db.storage.from("proformas").createSignedUrl(x.ruta, 600);
      if (!s?.signedUrl) continue;
      out.push({ id: x.id, operacion_id: x.operacion_id, nombre: x.nombre, tipo: x.tipo, mime: x.mime, url: s.signedUrl,
        op_numero: o?.op_numero ?? null,
        carpeta_nombre: `${String(o?.pedido?.producto ?? "").trim() || "Operación"} op ${String(o?.op_numero ?? "").split("-")[0]}` });
    }
    return json({ ok: true, archivos: out });
  }

  if (accion === "listo") {
    const r = body.registro ?? {};
    if (!r.id || !r.drive_file_id) return json({ error: "Faltan datos" }, 400);
    const { data: a } = await db.from("archivos_a_drive").select("operacion_id,nombre,tipo,mime").eq("id", r.id).maybeSingle();
    if (!a) return json({ error: "No existe" }, 404);
    await db.from("archivos_a_drive").update({ subido_en: new Date().toISOString(), drive_file_id: r.drive_file_id, drive_url: r.drive_url ?? null }).eq("id", r.id);
    const { data: ya } = await db.from("documentos").select("id").eq("drive_file_id", r.drive_file_id).maybeSingle();
    if (!ya) await db.from("documentos").insert({ operacion_id: a.operacion_id, tipo: a.tipo, nombre: a.nombre, drive_url: r.drive_url ?? null,
      origen: "manual", drive_file_id: r.drive_file_id, carpeta: r.carpeta ?? null, mime: a.mime ?? null });
    return json({ ok: true });
  }
  return json({ error: "Acción desconocida" }, 400);
});
