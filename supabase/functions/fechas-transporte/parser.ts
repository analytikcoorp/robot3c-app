// Lee las fechas de salida (ETD), arribo a puerto (ETA) y arribo a depósito fiscal (DEP) de un mail de Plus Cargo.
// Solo mira el mensaje nuevo (corta el texto citado). Los tramos terrestres se descartan, salvo el arribo a depósito (CACEC).

export type Fecha = { campo: "etd" | "eta" | "dep"; fecha: string; firme: boolean; texto: string; fuente: "itinerario" | "prosa" };

const MESES: Record<string, number> = {
  ene: 1, enero: 1, feb: 2, febrero: 2, mar: 3, marzo: 3, abr: 4, abril: 4, may: 5, mayo: 5, jun: 6, junio: 6,
  jul: 7, julio: 7, ago: 8, agosto: 8, sep: 9, sept: 9, set: 9, septiembre: 9, setiembre: 9, oct: 10, octubre: 10,
  nov: 11, noviembre: 11, dic: 12, diciembre: 12,
};
const sinAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

// "17-DICIEMBRE", "16 de Diciembre", "21/9", "19/JULIO", "23/01/2027"
const FECHA_RE = "(\\d{1,2})\\s*(?:[-/.]|\\s+de\\s+|\\s+)\\s*([a-z]{3,10}|\\d{1,2})(?:\\s*(?:[-/.]|\\s+de\\s+)\\s*(\\d{2,4}))?";
const DIA_SEM = "(?:(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\\s*,?\\s*)?";

export function cuerpoNuevo(texto: string): string {
  const t = (texto || "").replace(/\r/g, "");
  const corte = t.search(/\n\s*\*?(De|From):\*?\s|\nEl .{3,120}escribi[oó]:|\nOn .{3,120}wrote:|\n-{3,}\s*(Original|Mensaje)|Quedo pendiente ante|TC SANTANDER OFICIAL/i);
  const top = corte >= 0 ? t.slice(0, corte) : t;
  return top.split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
}

function aIso(d: number, m: number, y: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return dt.toISOString().slice(0, 10);
}

// Sin año: el más cercano a la fecha del mail (salida y arribo a depósito) o a la fecha del mail + 30 días (arribo a puerto).
function resolverFecha(dStr: string, mStr: string, yStr: string | undefined, mail: Date, campo: "etd" | "eta" | "dep"): string | null {
  const d = Number(dStr);
  const ms = sinAcento(mStr.toLowerCase());
  const m = /^\d+$/.test(ms) ? Number(ms) : MESES[ms] ?? MESES[ms.slice(0, 3)];
  if (!m) return null;
  if (yStr) { let y = Number(yStr); if (y < 100) y += 2000; return aIso(d, m, y); }
  const ref = mail.getTime() + (campo === "eta" ? 30 : 0) * 864e5;
  let mejor: string | null = null, dist = Infinity;
  for (const y of [mail.getUTCFullYear() - 1, mail.getUTCFullYear(), mail.getUTCFullYear() + 1]) {
    const iso = aIso(d, m, y); if (!iso) continue;
    const dd = Math.abs(new Date(iso + "T12:00:00Z").getTime() - ref);
    if (dd < dist) { dist = dd; mejor = iso; }
  }
  return mejor;
}

const TERRESTRE = /cacec|chile|c[oó]rdoba|dfc|fiscal|extraportuario|\bwh\b|almac[eé]n|dep[oó]sito|cruce|cami[oó]n|unidad|cargar\b|terrestre/i;

type Regla = { re: RegExp; campo: "etd" | "eta" | "dep"; firme: boolean; fuente: "itinerario" | "prosa" };

// Arribo a depósito fiscal (CACEC): "arribando a CACEC Viernes 18/12", "llegada a CACEC el 18/12", "arribo a depósito 18/12"
const REGLAS_DEP: Regla[] = [
  { re: new RegExp("(?:arribando|arribar[aá]|arribamos|llegando|llegar[aá]|llegamos|arribo|llegada|ingresando|ingresar[aá])\\s+(?:a|al|en)\\s+(?:CACEC|dep[oó]sito(?:\\s+fiscal)?)\\s*(?::|,|-)?\\s*(?:el\\s+(?:d[ií]a\\s+)?)?" + DIA_SEM + FECHA_RE, "i"), campo: "dep", firme: false, fuente: "prosa" },
];

const REGLAS: Regla[] = [
  { re: new RegExp("fecha\\s+de\\s+salida\\s*:?\\s*" + FECHA_RE, "i"), campo: "etd", firme: true, fuente: "itinerario" },
  { re: new RegExp("(?:fecha\\s+de\\s+)?zarpe\\s*:?\\s*" + FECHA_RE, "i"), campo: "etd", firme: true, fuente: "itinerario" },
  { re: new RegExp("previsi[oó]n\\s+de\\s+salida\\s*:?\\s*" + FECHA_RE, "i"), campo: "etd", firme: false, fuente: "itinerario" },
  { re: new RegExp("\\bETD\\b(?:\\s+[A-Z]{3})?\\s*:?\\s*" + FECHA_RE, "i"), campo: "etd", firme: false, fuente: "itinerario" },
  { re: new RegExp("(?:fecha\\s+de\\s+)?(?:arribo|llegada)\\s+(?:confirmad[oa]\\s+)?a\\s+puerto\\s*:?\\s*" + FECHA_RE, "i"), campo: "eta", firme: false, fuente: "itinerario" },
  { re: new RegExp("previsi[oó]n\\s+de\\s+(?:arribo|llegada)(?:\\s+a\\s+puerto)?\\s*:?\\s*" + FECHA_RE, "i"), campo: "eta", firme: false, fuente: "itinerario" },
  { re: new RegExp("\\bETA\\b(?:\\s+a\\s+POD)?\\s*:?\\s*" + FECHA_RE, "i"), campo: "eta", firme: false, fuente: "itinerario" },
  { re: new RegExp("salida\\s+se\\s+ver[aá]\\s+actualizada\\s+al\\s+" + FECHA_RE, "i"), campo: "etd", firme: false, fuente: "prosa" },
  { re: new RegExp("(?:apuntamos|estimamos|prevemos)\\s+(?:a\\s+)?tomar\\s+salida(?:\\s+desde\\s+origen)?\\s+(?:el\\s+)?" + FECHA_RE, "i"), campo: "etd", firme: false, fuente: "prosa" },
  { re: new RegExp("confirm\\w*\\s+(?:la\\s+)?salida(?:\\s+del\\s+buque)?\\s+(?:el\\s+(?:d[ií]a\\s+)?)?" + FECHA_RE, "i"), campo: "etd", firme: true, fuente: "prosa" },
  { re: new RegExp("confirm\\w*\\s+(?:de\\s+)?(?:el\\s+)?arribo\\s+del\\s+buque[^.\\n]{0,40}?(?:el\\s+d[ií]a\\s+)?(?:de\\s+ayer\\s+|de\\s+hoy\\s+)?" + FECHA_RE, "i"), campo: "eta", firme: true, fuente: "prosa" },
];

export function leerFechas(texto: string, fechaMail: string): Fecha[] {
  const mail = new Date(fechaMail);
  const cuerpo = cuerpoNuevo(texto);
  // juntar líneas cortadas ("actualizada\nal 16 de Diciembre") pero mantener cada renglón del itinerario aparte
  const plano = cuerpo.replace(/\*/g, "").replace(/[ \t]+/g, " ").replace(/\n(?![A-ZÁÉÍÓÚ ]{3,}(?: A POD)?\s*:)/g, " ");
  const frases = plano.split(/(?<=[.!?])\s+|\n/);
  const out: Fecha[] = [];
  const agregar = (r: Regla, m: RegExpMatchArray) => {
    const iso = resolverFecha(m[1], m[2], m[3], mail, r.campo);
    if (!iso) return;
    if (!out.some((x) => x.campo === r.campo && x.fecha === iso && x.firme === r.firme)) out.push({ campo: r.campo, fecha: iso, firme: r.firme, texto: m[0].trim().slice(0, 120), fuente: r.fuente });
  };
  for (const f of frases) {
    // el arribo a depósito (CACEC) es terrestre pero es justo lo que se quiere leer: va antes del descarte
    for (const r of REGLAS_DEP) { const m = f.match(r.re); if (m) agregar(r, m); }
    if (TERRESTRE.test(f)) continue;
    for (const r of REGLAS) { const m = f.match(r.re); if (m) agregar(r, m); }
  }
  return out;
}

// Una fecha por campo: firme antes que tentativa; dentro de la misma firmeza, la del itinerario antes que la prosa.
export function elegir(fechas: Fecha[]): { etd?: Fecha; eta?: Fecha; dep?: Fecha; descartadas: Fecha[] } {
  const res: { etd?: Fecha; eta?: Fecha; dep?: Fecha; descartadas: Fecha[] } = { descartadas: [] };
  for (const campo of ["etd", "eta", "dep"] as const) {
    const c = fechas.filter((x) => x.campo === campo).sort((a, b) => Number(b.firme) - Number(a.firme) || (a.fuente === "itinerario" ? -1 : 1) - (b.fuente === "itinerario" ? -1 : 1));
    if (c.length) { res[campo] = c[0]; res.descartadas.push(...c.slice(1)); }
  }
  return res;
}

export function opDelAsunto(asunto: string): string | null {
  const m = (asunto || "").match(/\bop\.?\s*(\d{5})\b/i);
  return m ? m[1] : null;
}

// Decide qué hacer con un campo. Nunca pisa una fecha firme con una tentativa.
export function decidir(actual: string | null, actualFirme: boolean | null, nueva: Fecha): { accion: "cambiar" | "confirmar" | "igual" | "no_pisa_firme"; } {
  if (actual === nueva.fecha) return { accion: nueva.firme && !actualFirme ? "confirmar" : "igual" };
  if (actualFirme && !nueva.firme) return { accion: "no_pisa_firme" };
  return { accion: "cambiar" };
}
