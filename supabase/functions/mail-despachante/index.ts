import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

// Facturas que el usuario pidió mandar al despachante desde la app (opcional, una por una).
// El Apps Script de brandingcomex@gmail.com las envía y avisa acá el resultado.
Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  const { data: sec } = await db.from("secretos_integracion").select("valor").eq("nombre", "mail_despachante").maybeSingle();
  if (!sec || !body?.token || body.token !== sec.valor) return json({ error: "No autorizado" }, 401);

  if (body.accion === "pendientes") {
    const { data } = await db.from("mails_despachante")
      .select("id,ruta,nombre,operacion_id,operacion:operaciones(op_numero,despachante:despachantes(nombre,destinatarios,copia,envio_activo),pedido:pedidos(codigo_interno,producto,proveedor:proveedores(nombre)))")
      .is("enviado_en", null).is("error", null).order("solicitado_en").limit(10);
    const out: any[] = [];
    for (const r of data ?? []) {
      const o: any = r.operacion ?? {}, d: any = o.despachante ?? null, p: any = o.pedido ?? {};
      const { data: f } = await db.storage.from("proformas").createSignedUrl(r.ruta, 3600);
      out.push({ id: r.id, nombre: r.nombre, url: f?.signedUrl ?? null, op_numero: o.op_numero ?? null,
        codigo_interno: p.codigo_interno ?? null, producto: p.producto ?? null, proveedor: p.proveedor?.nombre ?? null,
        para: d && d.envio_activo ? (d.destinatarios ?? []) : [], copia: d && d.envio_activo ? (d.copia ?? []) : [],
        despachante: d?.nombre ?? null, envio_activo: !!d?.envio_activo });
    }
    return json({ ok: true, mails: out });
  }
  if (body.accion === "listo") {
    const upd = body.error ? { error: String(body.error).slice(0, 300) } : { enviado_en: new Date().toISOString() };
    await db.from("mails_despachante").update(upd).eq("id", body.id);
    return json({ ok: true });
  }
  return json({ error: "Acción desconocida" }, 400);
});
