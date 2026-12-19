// Sincronización de los archivos de Drive de cada operación (Apps Script de corporate@ -> esta función).
// El script lista las carpetas de Drive y manda la lista; acá se compara con la tabla documentos y se actualiza.
// Token propio (secretos_integracion, nombre 'drive_archivos'): el script ya no necesita la clave de servicio.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const esId = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x);
const esDriveId = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{10,80}$/.test(x);
const ahora = () => new Date().toISOString();

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  const { data: sec } = await db.from("secretos_integracion").select("valor").eq("nombre", "drive_archivos").maybeSingle();
  if (!sec || !body?.token || body.token !== sec.valor) return json({ error: "No autorizado" }, 401);

  // Operaciones con N° de OP, las que hace más tiempo que no se sincronizan primero
  if (body.accion === "operaciones") {
    const { data, error } = await db.from("operaciones").select("id,op_numero,drive_folder_id")
      .not("op_numero", "is", null).order("drive_sync_en", { ascending: true, nullsFirst: true });
    if (error) return json({ error: error.message }, 500);
    return json({ ops: data ?? [] });
  }

  // La operación no tiene carpeta en Drive: solo se anota que se miró
  if (body.accion === "sin_carpeta") {
    if (!esId(body.operacion_id)) return json({ error: "Datos inválidos" }, 400);
    await db.from("operaciones").update({ drive_sync_en: ahora() }).eq("id", body.operacion_id);
    return json({ ok: true });
  }

  if (body.accion === "sincronizar") {
    const opId = body.operacion_id, carpeta = body.carpeta, archivos = body.archivos;
    if (!esId(opId) || !esDriveId(carpeta?.id) || !Array.isArray(archivos) || archivos.length > 400) return json({ error: "Datos inválidos" }, 400);
    for (const a of archivos) if (!esDriveId(a?.id) || typeof a?.nombre !== "string") return json({ error: "Archivo inválido" }, 400);

    const { data: exData, error: e1 } = await db.from("documentos")
      .select("id,drive_file_id,nombre,carpeta,modificado_en").eq("operacion_id", opId).not("drive_file_id", "is", null);
    if (e1) return json({ error: e1.message }, 500);
    const ex = exData ?? [];
    const porId = new Map<string, any>(ex.map((x: any) => [x.drive_file_id, x]));
    const vistos = new Set<string>(); let nuevos: any[] = []; const cambios: { id: string; fila: any }[] = [];
    for (const a of archivos) {
      vistos.add(a.id);
      const fila = { tipo: a.carpeta || "Carpeta principal", nombre: a.nombre, drive_url: a.url ?? null, origen: "robot", carpeta: a.carpeta ?? "",
        mime: a.mime ?? null, modificado_en: a.mod ?? null, tamano: a.tam ?? null };
      const e = porId.get(a.id);
      if (!e) nuevos.push({ ...fila, operacion_id: opId, drive_file_id: a.id });
      else if (e.nombre !== a.nombre || (e.carpeta || "") !== (a.carpeta || "") || new Date(e.modificado_en).getTime() !== new Date(a.mod).getTime()) cambios.push({ id: e.id, fila });
    }
    // un archivo ya registrado (en esta u otra operación, por ejemplo una carpeta compartida por dos OP) no se vuelve a cargar
    if (nuevos.length) {
      const ya = new Set<string>();
      for (let k = 0; k < nuevos.length; k += 40) {
        const ids = nuevos.slice(k, k + 40).map((f) => f.drive_file_id);
        const { data } = await db.from("documentos").select("drive_file_id").in("drive_file_id", ids);
        (data ?? []).forEach((x: any) => ya.add(x.drive_file_id));
      }
      nuevos = nuevos.filter((f) => !ya.has(f.drive_file_id));
    }
    const borrar = ex.filter((x: any) => !vistos.has(x.drive_file_id)).map((x: any) => x.id);
    const plan = { nuevos: nuevos.length, actualizar: cambios.length, borrar: borrar.length };
    if (body.simular === true) return json({ ok: true, simulado: true, ...plan });

    for (const c of cambios) await db.from("documentos").update(c.fila).eq("id", c.id);
    if (nuevos.length) { const { error } = await db.from("documentos").insert(nuevos); if (error) return json({ error: error.message }, 500); }
    if (borrar.length) await db.from("documentos").delete().in("id", borrar);
    await db.from("operaciones").update({ drive_folder_id: carpeta.id, drive_folder_url: carpeta.url ?? null, drive_sync_en: ahora() }).eq("id", opId);
    return json({ ok: true, ...plan });
  }
  return json({ error: "Acción desconocida" }, 400);
});
