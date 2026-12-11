import { createClient } from "jsr:@supabase/supabase-js@2";
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const jerr = (m: string, s = 400) => new Response(JSON.stringify({ error: m }), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

// Helvetica estándar solo entiende Latin-1: lo demás se reemplaza
const limpio = (s: unknown) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-")
  .replace(/›/g, ">").replace(/→/g, "->").replace(/\s+/g, " ").replace(/[^\x20-\x7e¡-ÿ]/g, "").trim();
const n2 = (v: number) => (Math.round(v * 100) / 100).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fch = (iso: string) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "";
const TIPOS: Record<string, string> = { ingreso: "Ingreso", egreso: "Egreso", comision: "Comisión", ajuste: "Ajuste" };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return jerr("POST", 405);
  const auth = req.headers.get("Authorization") ?? "";
  const tok = auth.replace(/^Bearer\s+/i, "");
  if (!tok) return jerr("Sin sesión", 401);
  const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const db = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${tok}` } }, auth: { persistSession: false } });
  const { data: u } = await db.auth.getUser(tok);
  if (!u?.user) return jerr("Sesión inválida", 401);
  const { data: ok } = await db.rpc("permiso", { p: "dinero" });
  if (ok !== true) return jerr("No tenés permiso para ver la caja", 403);

  let b: any; try { b = await req.json(); } catch { return jerr("JSON inválido"); }
  const { cuenta_id, desde, hasta } = b ?? {};
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!cuenta_id || !re.test(desde ?? "") || !re.test(hasta ?? "") || desde > hasta) return jerr("Revisá la cuenta y las fechas del período");

  const { data: cu } = await db.from("cuentas").select("nombre,moneda").eq("id", cuenta_id).maybeSingle();
  if (!cu) return jerr("Cuenta no encontrada", 404);
  const movs: any[] = [];
  for (let d = 0; d < 20000; d += 1000) {
    const { data, error } = await db.from("caja_movimientos").select("id,fecha,tipo,detalle,importe,operacion_id,creado_en,fila").eq("cuenta_id", cuenta_id)
      .order("fecha", { ascending: true }).order("fila", { ascending: true, nullsFirst: false }).order("creado_en", { ascending: true }).range(d, d + 999);
    if (error) return jerr(error.message, 500);
    movs.push(...(data ?? [])); if (!data || data.length < 1000) break;
  }
  const opIds = [...new Set(movs.map((m) => m.operacion_id).filter(Boolean))];
  const ops: Record<string, string> = {};
  for (let i = 0; i < opIds.length; i += 100) {
    const { data } = await db.from("operaciones").select("id,op_numero,pedido:pedidos(codigo_interno)").in("id", opIds.slice(i, i + 100));
    (data ?? []).forEach((o: any) => { ops[o.id] = o.op_numero ? `OP ${o.op_numero}` : (o.pedido?.codigo_interno ?? ""); });
  }

  let ini = 0; const per: any[] = [];
  for (const m of movs) { if (m.fecha < desde) ini += Number(m.importe); else if (m.fecha <= hasta) per.push(m); }
  const tot: Record<string, number> = { ingreso: 0, egreso: 0, comision: 0, ajuste: 0 };
  per.forEach((m) => { tot[m.tipo] = (tot[m.tipo] ?? 0) + Number(m.importe); });
  const fin = ini + per.reduce((a, m) => a + Number(m.importe), 0);

  //PDF-INICIO
  const pdf = await PDFDocument.create();
  const f = await pdf.embedFont(StandardFonts.Helvetica), fb = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 34;
  const AZUL = rgb(0.13, 0.27, 0.45), GRIS = rgb(0.4, 0.45, 0.5), ROJO = rgb(0.78, 0.15, 0.18), VERDE = rgb(0.1, 0.5, 0.28), LINEA = rgb(0.82, 0.86, 0.9);
  // columnas: fecha, detalle, OP, tipo, importe, saldo (derecha)
  const X = { fecha: M, det: M + 54, op: M + 240, tipo: M + 326, imp: W - M - 70, sal: W - M };
  const wDet = X.op - X.det - 6;
  const moneda = cu.moneda ?? "USD";
  let pg = pdf.addPage([W, H]), y = H - M;
  const der = (t: string, x: number, yy: number, font = f, size = 8.5, color = rgb(0, 0, 0)) => pg.drawText(t, { x: x - font.widthOfTextAtSize(t, size), y: yy, size, font, color });
  const izq = (t: string, x: number, yy: number, font = f, size = 8.5, color = rgb(0, 0, 0)) => pg.drawText(t, { x, y: yy, size, font, color });
  const ajustar = (t: string, w: number, size = 8.5): string[] => {
    const pal = t.split(" "), ls: string[] = []; let cur = "";
    for (const p of pal) {
      const prueba = cur ? cur + " " + p : p;
      if (f.widthOfTextAtSize(prueba, size) <= w) cur = prueba;
      else { if (cur) ls.push(cur); cur = p; while (f.widthOfTextAtSize(cur, size) > w && cur.length > 1) { let k = cur.length - 1; while (k > 1 && f.widthOfTextAtSize(cur.slice(0, k), size) > w) k--; ls.push(cur.slice(0, k)); cur = cur.slice(k); } }
    }
    if (cur) ls.push(cur); return ls.length ? ls : [""];
  };
  const cabTabla = () => {
    pg.drawRectangle({ x: M, y: y - 4, width: W - 2 * M, height: 15, color: rgb(0.93, 0.95, 0.98) });
    izq("Fecha", X.fecha + 2, y, fb, 8); izq("Detalle", X.det, y, fb, 8); izq("Operación", X.op, y, fb, 8); izq("Tipo", X.tipo, y, fb, 8);
    der(`Importe ${moneda}`, X.imp, y, fb, 8); der("Saldo", X.sal - 2, y, fb, 8); y -= 17;
  };
  const nueva = () => { pg = pdf.addPage([W, H]); y = H - M; cabTabla(); };

  izq(/^caja/i.test(cu.nombre) ? limpio(cu.nombre) : "Caja · " + limpio(cu.nombre), M, y - 14, fb, 17, AZUL); y -= 32;
  izq(`Período: ${fch(desde)} al ${fch(hasta)}   ·   Moneda: ${moneda}`, M, y, f, 10, GRIS); y -= 20;
  const caja = (rot: string, val: number, x: number, color = rgb(0, 0, 0)) => { izq(rot, x, y, f, 8, GRIS); izq(n2(val), x, y - 14, fb, 12, color); };
  caja("Saldo inicial", ini, M); caja("Ingresos", tot.ingreso, M + 110, VERDE); caja("Egresos", tot.egreso, M + 215, ROJO);
  caja("Comisiones", tot.comision, M + 320, ROJO); caja("Ajustes", tot.ajuste, M + 410); caja("Saldo final", fin, M + 480, fin < 0 ? ROJO : AZUL);
  y -= 34;
  izq(`${per.length} movimientos en el período`, M, y, f, 8.5, GRIS); y -= 16;
  cabTabla();

  let sal = ini;
  if (!per.length) { izq("No hay movimientos en este período.", M + 2, y, f, 9, GRIS); y -= 14; }
  for (const m of per) {
    const v = Number(m.importe); sal += v;
    const ls = ajustar(limpio(m.detalle), wDet), alto = ls.length * 10.5 + 4;
    if (y - alto < M + 30) nueva();
    izq(fch(m.fecha), X.fecha + 2, y);
    ls.forEach((l, i) => izq(l, X.det, y - i * 10.5));
    izq(ajustar(limpio(ops[m.operacion_id] ?? ""), 82)[0], X.op, y); izq(TIPOS[m.tipo] ?? limpio(m.tipo), X.tipo, y);
    der((v > 0 ? "+" : "") + n2(v), X.imp, y, f, 8.5, v < 0 ? ROJO : VERDE); der(n2(sal), X.sal - 2, y, f, 8.5, sal < 0 ? ROJO : rgb(0, 0, 0));
    y -= alto;
    pg.drawLine({ start: { x: M, y: y + 7 }, end: { x: W - M, y: y + 7 }, thickness: 0.4, color: LINEA });
  }
  const pags = pdf.getPages(), hoy = new Date().toLocaleDateString("es-AR", { timeZone: "America/Argentina/Cordoba" });
  pags.forEach((p, i) => {
    p.drawText(`Robot 3C · Comex · generado el ${hoy}`, { x: M, y: 18, size: 7.5, font: f, color: GRIS });
    const t = `Página ${i + 1} de ${pags.length}`; p.drawText(t, { x: W - M - f.widthOfTextAtSize(t, 7.5), y: 18, size: 7.5, font: f, color: GRIS });
  });
  const bytes = await pdf.save();
  //PDF-FIN
  return new Response(bytes, { status: 200, headers: { ...CORS, "Content-Type": "application/pdf" } });
});
