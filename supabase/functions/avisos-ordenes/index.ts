// Avisos de órdenes de pedido nuevas (Apps Script -> esta función). Token propio: avisos_ordenes.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const fmt = (n: number) => Number(n || 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  const { data: sec } = await db.from("secretos_integracion").select("valor").eq("nombre", "avisos_ordenes").maybeSingle();
  if (!sec || !body?.token || body.token !== sec.valor) return json({ error: "No autorizado" }, 401);

  // Órdenes pendientes que todavía no se avisaron + a quién avisar
  if (body.accion === "pendientes") {
    const { data, error } = await db.rpc("ordenes_por_avisar");
    if (error) return json({ error: error.message }, 500);
    const avisos = (data?.ordenes ?? []).map((o: any) => ({
      id: o.id, clave: o.numero,
      titulo: "Orden de pedido para aprobar",
      texto: `${o.numero} · ${o.importador || "Sin importadora"} · ${o.proveedor || "Sin proveedor"}${o.importe ? " · USD " + fmt(o.importe) : ""}`,
    }));
    return json({ avisos, destinatarios: data?.destinatarios ?? [] });
  }

  // Marca como avisadas las órdenes cuyo aviso ya salió
  if (body.accion === "marcar") {
    const ids = Array.isArray(body.ids) ? body.ids.filter((x: unknown) => typeof x === "string") : [];
    if (!ids.length) return json({ ok: true, marcadas: 0 });
    const { data, error } = await db.from("ordenes_pedido").update({ avisado_en: new Date().toISOString() }).in("id", ids).is("avisado_en", null).select("id");
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, marcadas: (data ?? []).length });
  }
  return json({ error: "Acción desconocida" }, 400);
});
