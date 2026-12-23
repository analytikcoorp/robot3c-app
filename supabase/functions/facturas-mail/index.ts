import { createClient } from "jsr:@supabase/supabase-js@2";
import { extractText, getDocumentProxy } from "npm:unpdf@0.12.1";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const ar = (s: string) => Number(s.replace(/\./g, "").replace(",", "."));
const fmt = (n: number) => new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

function b64(s: string): Uint8Array {
  const bin = atob(s); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
async function textoPdf(base64: string): Promise<string> {
  try {
    const pdf = await getDocumentProxy(b64(base64));
    const { text } = await extractText(pdf, { mergePages: true });
    return (Array.isArray(text) ? text.join(" ") : text).replace(/\s+/g, " ");
  } catch { return ""; }
}

type Emisor = "canalverde" | "pluscargo" | "camara" | "banco" | "otro";
function emisorDe(de: string, asunto: string): Emisor {
  const d = (de || "").toLowerCase();
  if (d.includes("canalverde")) return "canalverde";
  if (d.includes("pluscargo") || /^fac\s+\d+/i.test(asunto)) return "pluscargo";
  if (d.includes("camcomext")) return "camara";
  if (d.includes("macro.com.ar")) return "banco";
  return "otro";
}

function tipoDoc(nombre: string, emisor: Emisor): string {
  const n = nombre.toLowerCase();
  if (emisor === "banco") return "comprobante_pago";
  if (/\d{2}017(ic|ida)\d/.test(n)) return "despacho";
  if (/^f[._ -]?\d{3,5}/.test(n) || emisor === "canalverde" && /^f[._ -]?\d{1,5}\b/.test(n) || emisor !== "otro" && /fac|fvta/.test(n)) return "factura";
  if (/\bic\d|despacho|oficializ/.test(n)) return "despacho";
  if (/crt/.test(n)) return "crt";
  if (/hbl|bl\b|bill/.test(n)) return "bl";
  if (/^ci\b|ci[ _-]op|commercial|invoice/.test(n)) return "factura_comercial";
  if (/seguro|poliza/.test(n)) return "seguro";
  return "otro";
}

// Busca la op: por número explícito en el asunto/nombre/texto, o por conocimiento (tracking) del texto del PDF
async function buscarOp(asunto: string, nombre: string, texto: string, emisor: Emisor) {
  const cands: string[] = [];
  const a = asunto.match(/OPERACI[OÓ]N\s+(\d{5})(?:-(\d+))?/i) || asunto.match(/\bSI\s+OP\s+(\d{5})/i) || asunto.match(/\bOP\s*(\d{5})\b/i) || nombre.match(/OP\s*(\d{5})/i);
  if (a) cands.push(a[1]);
  for (const cand of cands) {
    const { data } = await db.from("operaciones").select("id,op_numero,pedido:pedidos(producto)").ilike("op_numero", cand + "%").order("op_numero");
    if (data && data.length) return { ops: data, via: "número en el mail" };
  }
  if (emisor === "camara" || emisor === "pluscargo") {
    const ref = texto.match(/OPCBA-?\d{2}\/\d+/i);
    const conoc = texto.match(/\b(\d{3}[A-Z0-9]{8,16})\b/g) || [];
    for (const c of [ref?.[0], ...conoc]) {
      if (!c) continue;
      const { data } = await db.from("operaciones").select("id,op_numero,pedido:pedidos(producto)").or(`tracking.ilike.%${c}%,comentario.ilike.%${c}%`).limit(3);
      if (data && data.length) return { ops: data, via: "conocimiento " + c };
    }
  }
  return { ops: [], via: "" };
}

function leerFactura(emisor: Emisor, asunto: string, nombre: string, t: string) {
  let nro = ""; let grupo: string | null = null; let desc = "";
  let m: RegExpMatchArray | null;
  if (emisor === "canalverde") {
    m = nombre.match(/^f\.?(\d{1,5})/i); nro = m?.[1] ?? ""; grupo = "honorarios"; desc = "Honorarios despachante · Canal Verde f." + nro;
  } else if (emisor === "pluscargo") {
    m = asunto.match(/Fac\s+(\d+)/i); nro = m?.[1] ?? ""; grupo = "transp_int"; desc = "Transporte internacional · Pluscargo " + nro;
  } else if (emisor === "camara") {
    m = asunto.match(/FVta-C-\d{4}-0*(\d+)/i) || nombre.match(/(\d{5,8})/); nro = m?.[1] ?? ""; grupo = "deposito"; desc = "Depósito fiscal · Cámara Com. Ext. " + nro;
  }
  let ars: number | null = null, usd: number | null = null, tc: number | null = null;
  const totUsd = t.match(/(?:TOTAL|Total|Importe Total)[^\d]{0,40}(?:USD|U\$S|US\$)\s*([\d.]+,\d{2})/);
  const totArs = t.match(/(?:Importe Total|TOTAL|Total)[^\d]{0,20}\$?\s*([\d.]+,\d{2})/);
  if (emisor === "pluscargo" && totUsd) usd = ar(totUsd[1]);
  else if (totArs) ars = ar(totArs[1]);
  const c = t.match(/(?:Cotizaci[oó]n|T\.?C\.?)[^\d]{0,20}([\d.]+,\d{2,4})/i); if (c) tc = ar(c[1]);
  return { nro, grupo, desc, ars, usd, tc };
}

// Despacho de importación definitivo (IC). Los IDA4 no se leen. Devuelve null si el PDF no es la hoja principal de un despacho IC.
const TRIB: Record<string, string> = { "010": "Derechos de importación", "011": "Tasa de estadística", "061": "Tasa estad. monto máximo", "415": "IVA", "422": "IVA adicional", "424": "Impuesto a las ganancias", "500": "Arancel SIM", "900": "Ingresos brutos" };
function leerDespacho(t: string, cuerpo: string) {
  const mn = t.match(/(\d{2})\s*(\d{3})\s*(IC\d{2})\s*(\d{6})\s*([A-Z])\b/);
  if (!mn) return null;
  const numero = `${mn[1]}${mn[2]}${mn[3]}${mn[4]}${mn[5]}`;
  const mf = t.match(/\b(FOB|EXW|CIF|CFR|FCA|CPT|FAS|CIP)\s+([\d.]+,\d{2})\s+DOL\s+([\d.]+,\d{2})\s+DOL/);
  if (!mf) return null;
  const fecha = (t.match(/OFICIALIZADO\s+(\d{2})\/(\d{2})\/(\d{4})/) || t.match(/(\d{2})\/(\d{2})\/(\d{4})/));
  const iso = fecha ? `${fecha[3]}-${fecha[2]}-${fecha[1]}` : null;
  const cot = t.match(/Cotiz\s*=\s*([\d.]+,\d+)/);
  const opm = t.match(/\((\d{5})\)\s*([A-Z0-9&. ]+?)(?:\s{2,}|\s+CAMION|\s+\*|$)/);
  const imp = t.match(/([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9&. ]*?)\s*\(IVA INS/);
  const canal = (cuerpo.match(/Canal:\s*([A-Za-zÁÉÍÓÚ]+)/i)?.[1] || t.match(/\b(ROJO|VERDE|NARANJA)\b/)?.[1] || "").toLowerCase();
  const bultos = t.match(/\bCAJA\s+(\d+)\b/);
  // tributos: los importes en orden de los códigos, que suman el total que figura justo antes (con dos "0,00" en el medio)
  const codigos = [...t.matchAll(/\(\s*(\d{3})\s*\)/g)].map((x) => x[1]).filter((c, i, a) => a.indexOf(c) === i && TRIB[c]);
  const montos = [...t.matchAll(/\b\d{1,3}(?:\.\d{3})*,\d{2}\b/g)].map((x) => ar(x[0]));
  let tributos: { codigo: string; concepto: string; importe: number }[] | null = null, total: number | null = null;
  for (let i = 0; i < montos.length && codigos.length; i++) {
    let j = i + 1; while (j < montos.length && montos[j] === 0 && j - i <= 3) j++;
    const lista = montos.slice(j, j + codigos.length);
    if (lista.length === codigos.length && Math.abs(lista.reduce((a, b) => a + b, 0) - montos[i]) < 0.03 && montos[i] > 0) {
      total = montos[i]; tributos = codigos.map((c, k) => ({ codigo: c, concepto: TRIB[c], importe: lista[k] })); break;
    }
  }
  const fob = ar(mf[2]), flete = ar(mf[3]);
  return { numero, cond_venta: mf[1], fob_usd: fob, flete_usd: flete, fecha: iso, cotizacion: cot ? ar(cot[1]) : null,
    op: opm?.[1] ?? null, trader_txt: opm?.[2]?.trim() ?? null, importador: imp?.[1]?.trim() ?? null, canal: canal ? canal[0].toUpperCase() + canal.slice(1) : null,
    bultos: bultos ? Number(bultos[1]) : null, tributos, total_usd: total };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "JSON inválido" }, 400); }
  const { data: sec } = await db.from("secretos_integracion").select("valor").eq("nombre", "facturas_mail").maybeSingle();
  if (!sec || !body?.token || body.token !== sec.valor) return json({ error: "No autorizado" }, 401);
  const accion = body.accion ?? "clasificar";

  // 1) clasificar: lee los adjuntos de un mail, crea la factura o el despacho pendiente y dice en qué carpeta va cada archivo
  if (accion === "clasificar") {
    const m = body.mensaje ?? {}; const asunto: string = m.asunto ?? ""; const emisor = emisorDe(m.de ?? "", asunto);
    const archivos: any[] = []; const avisos: any[] = [];
    let ctx = await buscarOp(asunto, "", "", emisor);
    for (const a of m.adjuntos ?? []) {
      const t = await textoPdf(a.base64);
      const op = ctx.ops.length ? ctx : await buscarOp(asunto, a.nombre, t, emisor);
      const tipo = tipoDoc(a.nombre, emisor);
      const o = op.ops[0];
      const item: any = { nombre: a.nombre, tipo, operacion_id: o?.id ?? null, op_numero: o?.op_numero ?? null,
        carpeta_nombre: o ? `${String(o.pedido?.producto ?? "").trim() || "Operación"} op ${String(o.op_numero).split("-")[0]}` : null,
        ops_posibles: op.ops.map((x: any) => x.op_numero), via: op.via };
      if (tipo === "factura" && emisor !== "otro" && emisor !== "banco") {
        const f = leerFactura(emisor, asunto, a.nombre, t);
        if (f.nro) {
          const clave = `${emisor}:${f.nro}`;
          const av: string[] = [];
          if (!o) av.push("No pude identificar la operación"); else if (op.ops.length > 1) av.push("Hay más de una operación posible: " + op.ops.map((x: any) => x.op_numero).join(", "));
          if (f.ars == null && f.usd == null) av.push("No pude leer el importe");
          const { data: ya } = await db.from("facturas_pendientes").select("id").eq("clave", clave).maybeSingle();
          if (!ya) {
            const { data: ins, error } = await db.from("facturas_pendientes").insert({ clave, emisor, nro: f.nro, grupo: f.grupo, descripcion: f.desc,
              moneda: f.usd != null ? "USD" : "ARS", importe_ars: f.ars, importe_usd: f.usd, cotizacion: f.tc, operacion_id: o?.id ?? null,
              op_texto: o?.op_numero ?? null, avisos: av, gmail_msg_id: m.id, nombre_archivo: a.nombre }).select("id").maybeSingle();
            item.factura_pendiente_id = ins?.id ?? null; item.nueva = !error; if (error) item.error = error.message;
          } else { item.factura_pendiente_id = ya.id; item.nueva = false; }
        }
      }
      if (tipo === "despacho" && !/ida\d/i.test(a.nombre)) {
        const d = leerDespacho(t, String(m.cuerpo ?? ""));
        if (body.simular) { item.despacho_leido = d; if (!d) item.diag = { largo: t.length, numero: /(\d{2})\s*(\d{3})\s*(IC\d{2})\s*(\d{6})\s*([A-Z])\b/.test(t), fob: /\b(FOB|EXW|CIF|CFR|FCA|CPT|FAS|CIP)\s+[\d.]+,\d{2}\s+DOL/.test(t) }; archivos.push(item); continue; }
        if (d) {
          // la op: la que figura en el propio despacho "(14405)" o, si no, la del asunto
          let ops = op.ops;
          if (d.op) { const { data } = await db.from("operaciones").select("id,op_numero,pedido:pedidos(producto)").ilike("op_numero", d.op + "%").order("op_numero"); if (data && data.length) ops = data; }
          const od = ops[0];
          item.operacion_id = od?.id ?? item.operacion_id; item.op_numero = od?.op_numero ?? item.op_numero;
          if (od) item.carpeta_nombre = `${String(od.pedido?.producto ?? "").trim() || "Operación"} op ${String(od.op_numero).split("-")[0]}`;
          const av: string[] = [];
          if (!od) av.push("No pude identificar la operación"); else if (ops.length > 1) av.push("Hay más de una operación posible: " + ops.map((x: any) => x.op_numero).join(", "));
          if (!d.tributos) av.push("No pude leer los tributos");
          if (!d.fecha) av.push("No pude leer la fecha de oficialización");
          const { data: ya } = await db.from("despachos_pendientes").select("id").eq("clave", d.numero).maybeSingle();
          const { data: yaOp } = await db.from("despachos_operacion").select("id").eq("numero", d.numero).maybeSingle();
          if (!ya && !yaOp) {
            const { data: ins, error } = await db.from("despachos_pendientes").insert({ clave: d.numero, numero: d.numero, fecha_oficializacion: d.fecha, canal: d.canal,
              importador: d.importador, trader_txt: d.trader_txt, operacion_id: od?.id ?? null, op_texto: od?.op_numero ?? d.op, cond_venta: d.cond_venta, divisa: "USD",
              fob_usd: d.fob_usd, flete_usd: d.flete_usd, valor_aduana_usd: null, cotizacion: d.cotizacion, bultos: d.bultos, tributos: d.tributos, total_usd: d.total_usd,
              avisos: av, gmail_msg_id: m.id, nombre_archivo: a.nombre }).select("id").maybeSingle();
            item.despacho_pendiente_id = ins?.id ?? null; item.nueva = !error; if (error) item.error = error.message;
          } else { item.despacho_pendiente_id = ya?.id ?? null; item.nueva = false; }
        }
      }
      archivos.push(item);
    }
    return json({ ok: true, emisor, archivos, avisos });
  }

  // 2) registrar: el script ya subió el archivo a Drive; se anota en documentos y en la factura / despacho pendiente
  if (accion === "registrar") {
    const r = body.registro ?? {};
    if (!r.nombre || !r.drive_file_id) return json({ error: "Faltan datos" }, 400);
    const { data: ya } = await db.from("documentos").select("id").eq("drive_file_id", r.drive_file_id).maybeSingle();
    let err: string | undefined;
    if (!ya && r.operacion_id) {
      const { error } = await db.from("documentos").insert({ operacion_id: r.operacion_id, tipo: r.tipo ?? "otro", nombre: r.nombre, drive_url: r.drive_url ?? null,
        origen: "gmail", gmail_msg_id: r.gmail_msg_id ?? null, drive_file_id: r.drive_file_id, carpeta: r.carpeta ?? null, mime: r.mime ?? null });
      err = error?.message;
    }
    if (r.factura_pendiente_id) await db.from("facturas_pendientes").update({ drive_file_id: r.drive_file_id, drive_url: r.drive_url ?? null }).eq("id", r.factura_pendiente_id);
    if (r.despacho_pendiente_id) await db.from("despachos_pendientes").update({ drive_file_id: r.drive_file_id, drive_url: r.drive_url ?? null }).eq("id", r.despacho_pendiente_id);
    return json({ ok: !err, error: err });
  }

  // 3) avisar: devuelve los pushes pendientes de facturas y despachos nuevos (una sola vez cada uno)
  if (accion === "avisar") {
    const { data: p } = await db.from("facturas_pendientes").select("id,descripcion,op_texto,importe_ars,importe_usd").eq("estado", "pendiente").is("avisado_en", null);
    const avisos: any[] = [];
    for (const f of p ?? []) {
      const { data: mk } = await db.from("facturas_pendientes").update({ avisado_en: new Date().toISOString() }).eq("id", f.id).is("avisado_en", null).select("id");
      if (mk && mk.length) avisos.push({ clave: f.id, titulo: "Factura por confirmar",
        texto: `${f.descripcion}${f.op_texto ? " · op " + f.op_texto : ""}${f.importe_usd != null ? " · USD " + fmt(Number(f.importe_usd)) : f.importe_ars != null ? " · $ " + fmt(Number(f.importe_ars)) : ""}. Entrá a Comex para confirmarla.` });
    }
    const { data: dp } = await db.from("despachos_pendientes").select("id,numero,op_texto,fob_usd,canal").eq("estado", "pendiente").is("avisado_en", null);
    for (const d of dp ?? []) {
      const { data: mk } = await db.from("despachos_pendientes").update({ avisado_en: new Date().toISOString() }).eq("id", d.id).is("avisado_en", null).select("id");
      if (mk && mk.length) avisos.push({ clave: d.id, titulo: "Despacho por confirmar",
        texto: `${d.numero}${d.op_texto ? " · op " + d.op_texto : ""}${d.fob_usd != null ? " · FOB USD " + fmt(Number(d.fob_usd)) : ""}${d.canal ? " · canal " + d.canal : ""}. Entrá a Comex para confirmarlo.` });
    }
    let destinatarios: string[] = [];
    if (avisos.length) { const { data: d } = await db.rpc("destinatarios_aviso_dinero"); destinatarios = d ?? []; }
    return json({ ok: true, avisos, destinatarios });
  }

  // 4) comprobantes de envíos ya confirmados que falta guardar en la carpeta de la op
  if (accion === "comprobantes_pendientes") {
    const { data } = await db.rpc("comprobantes_para_guardar");
    const out: any[] = [];
    for (const e of data ?? []) {
      const ops = (e.ops ?? []) as string[];
      const { data: o } = ops.length ? await db.from("operaciones").select("id,op_numero,pedido:pedidos(producto)").eq("op_numero", ops[0]).maybeSingle() : { data: null };
      out.push({ ...e, operacion_id: o?.id ?? null, op_numero: o?.op_numero ?? null,
        carpeta_nombre: o ? `${String((o as any).pedido?.producto ?? "").trim() || "Operación"} op ${String(o.op_numero).split("-")[0]}` : null });
    }
    return json({ ok: true, envios: out });
  }
  if (accion === "comprobantes_listo") {
    await db.from("envios_pendientes").update({ docs_guardados_en: new Date().toISOString() }).eq("id", body.id);
    return json({ ok: true });
  }

  // 5) plazos de aduana: avisos a 10, 5 y 2 días hábiles, el día del vencimiento y al vencer (cada hito una sola vez por operación y plazo). Solo días hábiles.
  if (accion === "plazos") {
    const hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
    const { data: hab } = await db.rpc("es_dia_habil", { d: hoy });
    if (!hab) return json({ ok: true, avisos: [], destinatarios: [] });
    const { data: v } = await db.from("v_plazos_aduana").select("operacion_id,op_numero,plazo_vigente,vence,dias_restantes,multa_estimada_usd");
    const avisos: any[] = [];
    const dmy = (s: string) => s.split("-").reverse().join("/");
    for (const x of v ?? []) {
      const d = Number(x.dias_restantes);
      const hito = d < 0 ? "vencida" : d === 0 ? "d0" : d <= 2 ? "d2" : d <= 5 ? "d5" : d <= 10 ? "d10" : null;
      if (!hito) continue;
      const { error } = await db.from("plazos_avisos").insert({ operacion_id: x.operacion_id, plazo: x.plazo_vigente, hito });
      if (error) continue; // ya avisado
      const que = x.plazo_vigente === "almacenamiento" ? "Depósito de almacenamiento (IDA4)" : "Despacho a plaza";
      const cuando = d < 0 ? `venció el ${dmy(x.vence)}` : d === 0 ? `vence HOY (${dmy(x.vence)})` : `vence en ${d} día${d === 1 ? "" : "s"} hábil${d === 1 ? "" : "es"} (${dmy(x.vence)})`;
      const extra = d < 0 ? (x.plazo_vigente === "despacho" ? " Rezago y multa 1%" + (x.multa_estimada_usd != null ? " (≈ USD " + fmt(Number(x.multa_estimada_usd)) + ")" : "") + ": pedí el levantamiento del rezago." : " Hay que destinar la mercadería o pedir el levantamiento del rezago.") : "";
      avisos.push({ clave: `${x.operacion_id}:${x.plazo_vigente}:${hito}`, titulo: d < 0 ? "Plazo de aduana vencido" : "Plazo de aduana", texto: `OP ${x.op_numero} · ${que}: ${cuando}.${extra}` });
    }
    let destinatarios: string[] = [];
    if (avisos.length) { const { data: dd } = await db.rpc("destinatarios_aviso_dinero"); destinatarios = dd ?? []; }
    return json({ ok: true, avisos, destinatarios });
  }
  return json({ error: "Acción desconocida" }, 400);
});
