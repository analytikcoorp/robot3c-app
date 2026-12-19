// Lectura de OP desde los mails del despachante (Apps Script -> esta función).
// Reemplaza el acceso directo del script a la base con la clave de servicio: el script solo conoce el token de integración (el mismo FACTURAS_TOKEN).
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const esNumeroOp = (n: unknown): n is string => typeof n === "string" && /^\d{4,7}$/.test(n);

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  // Token propio (leer_op). Transición: mientras el script no lo tenga cargado, también vale el token viejo (facturas_mail).
  const { data: secs } = await db.from("secretos_integracion").select("valor").in("nombre", ["leer_op", "facturas_mail"]);
  if (!body?.token || !(secs ?? []).some((s: any) => s.valor === body.token)) return json({ error: "No autorizado" }, 401);

  // Operaciones que todavía no tienen N° de OP
  if (body.accion === "pendientes") {
    const { data, error } = await db.from("operaciones")
      .select("id,mail_alta_thread_id,mail_alta_asunto,pedido:pedidos(codigo_interno)").is("op_numero", null);
    if (error) return json({ error: error.message }, 500);
    return json({ pendientes: (data ?? []).map((o: any) => {
      const p = Array.isArray(o.pedido) ? o.pedido[0] : o.pedido;
      return { id: o.id, mail_alta_thread_id: o.mail_alta_thread_id, mail_alta_asunto: o.mail_alta_asunto, codigo_interno: p?.codigo_interno ?? null };
    }) });
  }

  // ¿Ya hay una operación con ese N° de OP? (número exacto)
  if (body.accion === "cargada") {
    if (!esNumeroOp(body.numero)) return json({ error: "Número inválido" }, 400);
    const { data, error } = await db.from("operaciones").select("id").eq("op_numero", body.numero).limit(1);
    if (error) return json({ error: error.message }, 500);
    return json({ existe: (data ?? []).length > 0 });
  }

  // Asigna el N° de OP a una operación que todavía no lo tiene, y deja el evento
  if (body.accion === "asignar") {
    if (!esNumeroOp(body.numero) || typeof body.operacion_id !== "string") return json({ error: "Datos inválidos" }, 400);
    const { data, error } = await db.from("operaciones")
      .update({ op_numero: body.numero, mail_alta_thread_id: String(body.thread_id ?? "") || null, op_leida_de_mail_en: new Date().toISOString() })
      .eq("id", body.operacion_id).is("op_numero", null).select("id");
    if (error) return json({ ok: false, error: error.code === "23505" ? "duplicado" : error.message });
    if (!data || !data.length) return json({ ok: false, error: "ya asignada" });
    await db.from("eventos").insert({ operacion_id: body.operacion_id, evento: "OP asignada desde mail",
      detalle: { op: body.numero, asunto: String(body.asunto ?? "").slice(0, 300), remitente: String(body.remitente ?? "").slice(0, 200) } });
    return json({ ok: true });
  }
  return json({ error: "Acción desconocida" }, 400);
});
