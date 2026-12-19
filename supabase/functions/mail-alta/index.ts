// Envío del mail de alta al despachante (Apps Script -> esta función). El script manda el mail; acá se lee y se anota en la base.
// Usa el mismo token de integración que facturas-mail (propiedad FACTURAS_TOKEN del script). El script no necesita la clave de servicio.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const uno = (x: any) => (Array.isArray(x) ? x[0] : x) ?? null;
const esId = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x);

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  // Token propio (mail_alta). Transición: mientras el script no lo tenga cargado, también vale el token viejo (facturas_mail).
  const { data: secs } = await db.from("secretos_integracion").select("valor").in("nombre", ["mail_alta", "facturas_mail"]);
  if (!body?.token || !(secs ?? []).some((s: any) => s.valor === body.token)) return json({ error: "No autorizado" }, 401);

  // Altas pedidas y no enviadas, solo de despachantes con el envío activado
  if (body.accion === "pendientes") {
    const { data, error } = await db.from("operaciones")
      .select("id,proforma_path,proforma_liviana_path,drive_folder_url,despachante:despachantes(nombre,destinatarios,copia,asunto_plantilla,cuerpo_plantilla,envio_activo),pedido:pedidos(codigo_interno,proveedor:proveedores(nombre))")
      .not("mail_alta_solicitado_en", "is", null).is("mail_alta_enviado_en", null);
    if (error) return json({ error: error.message }, 500);
    const altas = (data ?? []).map((o: any) => {
      const d = uno(o.despachante) ?? {}, p = uno(o.pedido) ?? {};
      return { id: o.id, tiene_proforma: !!(o.proforma_liviana_path || o.proforma_path), drive_folder_url: o.drive_folder_url,
        para: d.destinatarios ?? [], copia: d.copia ?? [], asunto_plantilla: d.asunto_plantilla, cuerpo_plantilla: d.cuerpo_plantilla,
        envio_activo: d.envio_activo === true, codigo_interno: p.codigo_interno ?? null, proveedor: uno(p.proveedor)?.nombre ?? "" };
    }).filter((a: any) => a.envio_activo);
    return json({ altas });
  }

  // Reserva la operación antes de mandar, para que nunca salga dos veces
  if (body.accion === "reservar") {
    if (!esId(body.id)) return json({ error: "Datos inválidos" }, 400);
    const { data, error } = await db.from("operaciones").update({ mail_alta_enviado_en: new Date().toISOString() })
      .eq("id", body.id).is("mail_alta_enviado_en", null).select("id");
    if (error) return json({ error: error.message }, 500);
    return json({ ok: (data ?? []).length > 0 });
  }

  // Si el envío falló: se libera para reintentar
  if (body.accion === "liberar") {
    if (!esId(body.id)) return json({ error: "Datos inválidos" }, 400);
    const { error } = await db.from("operaciones").update({ mail_alta_enviado_en: null }).eq("id", body.id);
    return json({ ok: !error });
  }

  // Enlace temporal (5 min) a la proforma de la operación: la función elige el archivo, el script no puede pedir otro
  if (body.accion === "proforma") {
    if (!esId(body.id)) return json({ error: "Datos inválidos" }, 400);
    const { data: o } = await db.from("operaciones").select("proforma_path,proforma_liviana_path").eq("id", body.id).maybeSingle();
    const ruta = o?.proforma_liviana_path || o?.proforma_path;
    if (!ruta) return json({ url: null });
    const { data, error } = await db.storage.from("proformas").createSignedUrl(ruta, 300);
    if (error || !data?.signedUrl) return json({ error: error?.message ?? "No pude generar el enlace" }, 500);
    return json({ url: data.signedUrl, nombre: ruta.split("/").pop(), ruta });
  }

  // Mail enviado: guarda el hilo y el evento
  if (body.accion === "enviado") {
    if (!esId(body.id)) return json({ error: "Datos inválidos" }, 400);
    await db.from("operaciones").update({ mail_alta_thread_id: String(body.thread_id ?? "") || null, mail_alta_asunto: String(body.asunto ?? "").slice(0, 300) || null }).eq("id", body.id);
    await db.from("eventos").insert({ operacion_id: body.id, evento: "mail de alta enviado",
      detalle: { para: body.para ?? [], cc: body.cc ?? [], asunto: String(body.asunto ?? "").slice(0, 300), adjunto: body.adjunto ?? null } });
    return json({ ok: true });
  }
  return json({ error: "Acción desconocida" }, 400);
});
