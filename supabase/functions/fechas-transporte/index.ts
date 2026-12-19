// fechas-transporte: lee los mails de Plus Cargo y actualiza la salida (etd), el arribo a puerto (eta) y el arribo a depósito fiscal (fecha_arribo) de cada op.
// accion "simular": devuelve qué cambiaría, sin escribir nada. accion "aplicar": cambia la op y lo registra en eventos.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { procesar } from "./logica.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  const { data: sec } = await db.from("secretos_integracion").select("valor").eq("nombre", "fechas_transporte").maybeSingle();
  if (!sec || !body?.token || body.token !== sec.valor) return json({ error: "No autorizado" }, 401);
  const accion = body.accion ?? "simular";
  if (accion !== "simular" && accion !== "aplicar") return json({ error: "Acción desconocida" }, 400);
  const aplicar = accion === "aplicar";
  const { resultados, avisos } = await procesar(db, body.mensajes ?? [], aplicar);
  let destinatarios: string[] = [];
  if (aplicar && avisos.length) { const { data: d } = await db.rpc("destinatarios_aviso_dinero"); destinatarios = d ?? []; }
  return json({ ok: true, accion, resultados, avisos: aplicar ? avisos : [], avisos_que_mandaria: aplicar ? undefined : avisos, destinatarios });
});
