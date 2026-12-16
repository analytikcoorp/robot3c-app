// Lógica de fechas-transporte, separada para poder probarla sin la base.
import { leerFechas, elegir, opDelAsunto, decidir, type Fecha } from "./parser.ts";

export const EVENTO = "fechas de transporte desde mail";
const dmy = (s: string | null) => (s ? s.split("-").reverse().join("/") : "sin fecha");
const NOMBRE = { etd: "salida", eta: "arribo a puerto", dep: "arribo a depósito" } as const;
const COLUMNA = { etd: "etd", eta: "eta", dep: "fecha_arribo" } as const;
export type Mensaje = { id: string; fecha: string; de: string; asunto: string; cuerpo: string };

export async function procesar(db: any, mensajesIn: Mensaje[], aplicar: boolean) {
  const mensajes: Mensaje[] = (mensajesIn ?? []).slice().sort((a: Mensaje, b: Mensaje) => String(a.fecha).localeCompare(String(b.fecha)));
  const estado = new Map<string, any>(); // op_numero -> fila (se va actualizando en memoria para lotes)
  const resultados: any[] = []; const avisos: any[] = [];

  for (const m of mensajes) {
    const r: any = { gmail_msg_id: m.id, fecha_mail: m.fecha, asunto: m.asunto };
    resultados.push(r);
    if (!/@pluscargocordoba\.com\.ar>?\s*$/i.test(String(m.de ?? "").trim())) { r.resultado = "ignorado: no es de Plus Cargo"; continue; }
    const fechas: Fecha[] = leerFechas(m.cuerpo ?? "", m.fecha);
    if (!fechas.length) { r.resultado = "sin fechas de salida o arribo"; continue; }
    const el = elegir(fechas);
    r.leido = { etd: el.etd ?? null, eta: el.eta ?? null, dep: el.dep ?? null, descartadas: el.descartadas };
    const opn = opDelAsunto(m.asunto);
    if (!opn) { r.resultado = "sin número de op en el asunto"; continue; }
    const { data: cand } = await db.from("operaciones").select("*").ilike("op_numero", `%${opn}%`);
    let ops = (cand ?? []).filter((o: any) => new RegExp(`(^|\\D)${opn}(\\D|$)`).test(String(o.op_numero ?? "")));
    if (!ops || !ops.length) { r.resultado = `no encontré la op ${opn} en la app`; continue; }
    if (ops.length > 1) {
      // varias ops con el mismo número (14925-01 y -02): la que ya viaja es la que tiene alguna fecha de transporte cargada
      const viajando = ops.filter((o: any) => o.etd || o.eta || o.fecha_arribo);
      if (viajando.length === 1) ops = viajando;
      else { r.resultado = `hay más de una op posible (${ops.map((o: any) => o.op_numero).join(", ")}); no cambio nada`; continue; }
    }
    const op = estado.get(ops[0].op_numero) ?? ops[0];
    r.op_numero = op.op_numero;

    const { data: previos } = await db.from("eventos").select("detalle").eq("operacion_id", op.id).eq("evento", EVENTO);
    if ((previos ?? []).some((e: any) => e.detalle?.gmail_msg_id === m.id)) { r.resultado = "ya procesado"; continue; }
    const ultimo = (previos ?? []).map((e: any) => String(e.detalle?.fecha_mail ?? "")).sort().pop();
    if (ultimo && ultimo > m.fecha) { r.resultado = "hay un mail más nuevo ya aplicado; no cambio nada"; continue; }

    const tieneFirme = "etd_firme" in op && "eta_firme" in op;
    const cambios: any[] = []; const upd: Record<string, unknown> = {};
    for (const campo of ["etd", "eta", "dep"] as const) {
      const f = el[campo]; if (!f) continue;
      const col = COLUMNA[campo];
      const antes = op[col] ?? null;
      if (campo === "dep") {
        // el arribo a depósito no tiene "firme": se carga si está vacío o si cambió y la fecha cargada todavía no pasó
        const hoy = String(m.fecha).slice(0, 10);
        const a = antes === f.fecha ? "igual" : (antes && antes < hoy ? "igual" : "cambiar");
        cambios.push({ campo, antes, despues: f.fecha, firme: false, texto: f.texto, accion: a });
        if (a === "cambiar") upd[col] = f.fecha;
        continue;
      }
      const antesFirme = tieneFirme ? Boolean(op[campo + "_firme"]) : null;
      const { accion: a } = decidir(antes, antesFirme, f);
      cambios.push({ campo, antes, antes_firme: antesFirme, despues: f.fecha, firme: f.firme, texto: f.texto, accion: a });
      if (a === "cambiar" || a === "confirmar") { upd[campo] = f.fecha; if (tieneFirme) upd[campo + "_firme"] = f.firme; }
    }
    r.cambios = cambios;
    if (!tieneFirme) r.nota = "faltan las columnas etd_firme / eta_firme: no puedo marcar si la fecha es firme";
    if (!Object.keys(upd).length) { r.resultado = "sin cambios"; } else r.resultado = aplicar ? "aplicado" : "cambiaría";

    if (aplicar) {
      if (Object.keys(upd).length) {
        const { error } = await db.from("operaciones").update(upd).eq("id", op.id);
        if (error) { r.resultado = "error: " + error.message; continue; }
      }
      await db.from("eventos").insert({ operacion_id: op.id, pedido_id: op.pedido_id ?? null, evento: EVENTO,
        detalle: { gmail_msg_id: m.id, fecha_mail: m.fecha, remitente: m.de, asunto: m.asunto, cambios } });
    }
    Object.assign(op, upd); estado.set(op.op_numero, op);
    const txt = cambios.filter((c) => c.accion === "cambiar" || c.accion === "confirmar")
      .map((c) => `${NOMBRE[c.campo as "etd" | "eta" | "dep"]} ${c.accion === "confirmar" ? "confirmada el " + dmy(c.despues) : `del ${dmy(c.antes)} al ${dmy(c.despues)}${c.firme ? "" : " (sin confirmar)"}`}`);
    if (txt.length) avisos.push({ clave: `${op.id}:${m.id}`, titulo: "Fechas de transporte", texto: `OP ${op.op_numero}: ${txt.join("; ")}. Según mail de Plus Cargo.` });
  }

  return { resultados, avisos };
}
