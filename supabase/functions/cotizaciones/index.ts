import { createClient } from "jsr:@supabase/supabase-js@2";

// Cotización del dólar para la franja de Comex: oficial minorista (dolarapi) y Banco Nación divisa (página del BNA).
// Datos públicos, sin parámetros: se refresca como máximo cada 5 minutos.
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cab = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: cab });
const num = (s: string) => Number(s.replace(",", "."));

async function dolarapi(casa: string) {
  const r = await fetch("https://dolarapi.com/v1/dolares/" + casa, { signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  const ar = new Date(new Date(j.fechaActualizacion).getTime() - 3 * 3600e3).toISOString().slice(0, 10);
  if (!(j.venta > 0)) throw new Error(casa + " sin dato");
  return { fuente: casa, fecha: ar, compra: Number(j.compra), venta: Number(j.venta) };
}
async function bnaDivisa() {
  const r = await fetch("https://www.bna.com.ar/Personas", { signal: AbortSignal.timeout(10000), headers: { "User-Agent": "Mozilla/5.0" } });
  const t = await r.text();
  const i = t.indexOf('id="divisas"'); if (i < 0) throw new Error("BNA: no encontré la tabla de divisas");
  const bloque = t.slice(i, i + 3000);
  const f = bloque.match(/fechaCot">\s*(\d{2})\/(\d{2})\/(\d{4})/);
  const m = bloque.match(/Dolar U\.S\.A<\/td>\s*<td>\s*([\d.,]+)\s*<\/td>\s*<td>\s*([\d.,]+)\s*<\/td>/i);
  if (!f || !m) throw new Error("BNA: no pude leer el dólar divisa");
  return { fuente: "bna_divisa", fecha: `${f[3]}-${f[2]}-${f[1]}`, compra: num(m[1]), venta: num(m[2]) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cab });
  let forzar = false; try { forzar = (await req.json()).forzar === true; } catch { /* sin cuerpo */ }
  const { data: ult } = await db.from("cotizaciones").select("actualizado").order("actualizado", { ascending: false }).limit(1).maybeSingle();
  if (!forzar && ult && Date.now() - new Date(ult.actualizado).getTime() < 5 * 60e3) return json({ ok: true, cache: true });
  const res: any = { ok: true, errores: [] };
  for (const f of [() => dolarapi("oficial"), bnaDivisa, () => dolarapi("blue")]) {
    try {
      const c = await f();
      const { error } = await db.from("cotizaciones").upsert({ ...c, actualizado: new Date().toISOString() }, { onConflict: "fuente,fecha" });
      if (error) res.errores.push(c.fuente + ": " + error.message); else res[c.fuente] = c;
    } catch (e) { res.errores.push(String((e as Error).message ?? e)); }
  }
  return json(res);
});
