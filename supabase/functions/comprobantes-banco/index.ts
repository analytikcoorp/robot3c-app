import { createClient } from "jsr:@supabase/supabase-js@2";
import { extractText, getDocumentProxy } from "npm:unpdf@0.12.1";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const num = (s: string) => Number(s.replace(/,/g, ""));
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

function b64(s: string): Uint8Array {
  const bin = atob(s); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

export function leerSwift(t: string) {
  const ref = t.match(/REFERENCIA BANCO:\s*(TRB\d{10})/);
  const imp = t.match(/DIVISA:\s*([A-Z]{3}),\s*IMPORTE:\s*([\d.]+),\s*FECHA:\s*(\d{4}-\d{2}-\d{2})/);
  if (!ref || !imp) return null;
  const ord = t.match(/ORDENANTE:\s*Nombre:\s*(.+?)\s*Nombre de la calle/);
  const ben = t.match(/BENEFICIARIO:\s*Nombre:\s*(.+?)\s*Nombre de la calle/);
  const con = t.match(/Informaci[oó]n de remitente:\s*(.+?)\s*ACK DEL/);
  const uetr = t.match(/UETR\s*:\s*([0-9a-f-]{36})/i);
  return { clave: ref[1], divisa: imp[1], importe_usd: Number(imp[2]), fecha: imp[3], ordenante: ord?.[1]?.trim() ?? null,
    beneficiario: ben?.[1]?.trim() ?? null, concepto: con?.[1]?.trim() ?? null, uetr: uetr?.[1] ?? null };
}

export function leerLiquidacion(t: string) {
  const nro = t.match(/Liquidaci[oó]n\s*(\d{6,8})/);
  const ref = t.match(/Ref\. Op\.\s*(TRB-?\d{4}-?\d{6})/);
  const liq = t.match(/Liq\.Vta\.Div\.Ml\s*([\d,]+\.\d+)\s*DB\s*([\d,]+\.\d+)\s*USD\s*([\d,]+\.\d+)/);
  const tot = t.match(/Total a COBRAR al Cliente en PESOS\s*([\d,]+\.\d{2})/);
  if (!nro || !ref || !liq || !tot) return null;
  const fe = t.match(/Fecha Emisi[oó]n\s*(\d{2})\/(\d{2})\/(\d{4})/);
  const resto = t.slice((liq.index ?? 0) + liq[0].length);
  let com = 0, tcCom: number | null = null;
  for (const m of resto.matchAll(/([\d,]+\.\d{2})\s*(?:M[ií]nima\s*)?DB\s*([\d,]+\.\d{2})\s*USD\s*([\d,]+\.\d+)/g)) { com += num(m[1]); tcCom = num(m[3]); }
  const iva = t.match(/IVA DB FISCAL\s*[\d,]+\.\d{2}\s*[\d.]+%\s*DB\s*([\d,]+\.\d{2})/);
  const per = t.match(/IVA PERCEPCION\s*RG\.?\s*\d+\s*[\d,]+\.\d{2}\s*[\d.]+%\s*DB\s*([\d,]+\.\d{2})/);
  return { clave: ref[1].replace(/-/g, ""), liquidacion_nro: nro[1], fecha_liq: fe ? `${fe[3]}-${fe[2]}-${fe[1]}` : null,
    importe_usd_liq: num(liq[1]), importe_ars: num(liq[2]), tipo_cambio: num(liq[3]), comision_usd: Math.round(com * 100) / 100,
    tipo_cambio_comision: tcCom, iva_ars: iva ? num(iva[1]) : null, percepcion_ars: per ? num(per[1]) : null, total_debitado_ars: num(tot[1]) };
}

const fmtUsd = (n: number) => new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  const { data: sec } = await db.from("secretos_integracion").select("valor").eq("nombre", "comprobantes_banco").maybeSingle();
  if (!sec || !body?.token || body.token !== sec.valor) return json({ error: "No autorizado" }, 401);
  const out: any[] = []; const tocados = new Set<string>();
  for (const m of body.mensajes ?? []) {
    for (const a of m.adjuntos ?? []) {
      try {
        const pdf = await getDocumentProxy(b64(a.base64));
        const { text } = await extractText(pdf, { mergePages: true });
        const t = (Array.isArray(text) ? text.join(" ") : text).replace(/\s+/g, " ");
        const sw = t.includes("REFERENCIA BANCO") ? leerSwift(t) : null;
        if (sw) {
          const { error } = await db.from("envios_pendientes").upsert({ clave: sw.clave, fecha: sw.fecha, importe_usd: sw.importe_usd, ordenante: sw.ordenante,
            beneficiario: sw.beneficiario, concepto: sw.concepto, uetr: sw.uetr, swift_mail_id: m.id }, { onConflict: "clave" });
          out.push({ mail: m.id, tipo: "swift", clave: sw.clave, importe_usd: sw.importe_usd, beneficiario: sw.beneficiario, error: error?.message }); tocados.add(sw.clave); continue;
        }
        const lq = t.includes("Ref. Op.") ? leerLiquidacion(t) : null;
        if (lq) {
          const { error } = await db.from("envios_pendientes").upsert({ clave: lq.clave, liquidacion_nro: lq.liquidacion_nro, fecha_liq: lq.fecha_liq,
            tipo_cambio: lq.tipo_cambio, importe_ars: lq.importe_ars, comision_usd: lq.comision_usd, tipo_cambio_comision: lq.tipo_cambio_comision,
            iva_ars: lq.iva_ars, percepcion_ars: lq.percepcion_ars, total_debitado_ars: lq.total_debitado_ars, liq_mail_id: m.id }, { onConflict: "clave" });
          out.push({ mail: m.id, tipo: "liquidacion", clave: lq.clave, nro: lq.liquidacion_nro, comision_usd: lq.comision_usd, total: lq.total_debitado_ars, error: error?.message }); tocados.add(lq.clave); continue;
        }
        out.push({ mail: m.id, tipo: "ignorado", archivo: a.nombre });
      } catch (e) { out.push({ mail: m.id, tipo: "error", archivo: a.nombre, error: String(e) }); }
    }
  }
  const avisos: any[] = [];
  for (const clave of tocados) {
    const { data: r } = await db.from("envios_pendientes").select("id,estado,importe_usd,beneficiario,avisado_en").eq("clave", clave).maybeSingle();
    if (r && r.estado === "listo") {
      await db.rpc("sugerir_envio_pendiente", { p_id: r.id });
      if (!r.avisado_en) {
        const { data: marcado } = await db.from("envios_pendientes").update({ avisado_en: new Date().toISOString() }).eq("id", r.id).is("avisado_en", null).select("id");
        if (marcado && marcado.length) avisos.push({ clave, titulo: "Envío por confirmar",
          texto: `USD ${fmtUsd(Number(r.importe_usd))}${r.beneficiario ? " a " + r.beneficiario : ""}. Entrá a Comex › Caja para confirmarlo.` });
      }
    }
  }
  let destinatarios: string[] = [];
  // Despachos nuevos de una contraparte con pagos a la vista sin imputar: se avisa una sola vez por despacho.
  // Corre en cada llamada (el script llama cada 5 minutos, haya o no mails).
  try {
    const { data: dv } = await db.rpc("bcra_despachos_por_avisar");
    for (const d of dv?.despachos ?? []) {
      avisos.push({ clave: "desp-" + d.id, titulo: "Pago a la vista para imputar",
        texto: `Despacho ${d.numero ?? ""} de ${d.proveedor ?? d.contraparte}: hay ${d.n} pago(s) a la vista sin imputar por USD ${fmtUsd(Number(d.importe))}. Entrá a Comex › Autorizaciones.` });
    }
    if (avisos.length) destinatarios = dv?.destinatarios ?? [];
  } catch (e) { out.push({ tipo: "error", archivo: "aviso-despachos", error: String(e) }); }
  if (avisos.length && !destinatarios.length) { const { data: d } = await db.rpc("destinatarios_aviso_dinero"); destinatarios = d ?? []; }
  return json({ ok: true, resultados: out, avisos, destinatarios });
});
