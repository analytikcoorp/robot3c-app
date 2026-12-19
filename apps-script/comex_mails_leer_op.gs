/**
 * Comex - Mails (cuenta brandingcomex@gmail.com)
 * Lee las respuestas del despachante (Canal Verde), saca el N° de OP del ASUNTO o del CUERPO
 * y se lo asigna a la operación en Supabase.
 * Todo mail leído y procesado queda con la etiqueta Comex-OP-leida (no se manda ningún mail de aviso).
 *
 * CONFIGURACIÓN (propiedades del script): FACTURAS_URL (la misma de facturas-mail.gs) y OP_TOKEN (token de la función leer-op, tabla secretos_integracion nombre 'leer_op').
 * Ya no hace falta SUPABASE_SERVICE_KEY: se puede borrar de las propiedades del script.
 * Después ejecutar una vez  probarLectura  y  activarLectura.
 */
var DOMINIO = 'canalverde.com.ar';
var ETIQUETA = 'Comex-OP-leida';
var DIAS_ATRAS = 14;

/** Habla con la función leer-op de Supabase con su propio token (propiedades FACTURAS_URL y OP_TOKEN). */
function llamarOp_(cuerpo) {
  var p = PropertiesService.getScriptProperties();
  var url = (p.getProperty('FACTURAS_URL') || '').replace('facturas-mail', 'leer-op'), token = p.getProperty('OP_TOKEN') || p.getProperty('FACTURAS_TOKEN');   // OP_TOKEN = token propio; FACTURAS_TOKEN solo durante la transición
  if (!url || !token) throw new Error('Faltan FACTURAS_URL / OP_TOKEN en las propiedades del script');
  cuerpo.token = token;
  var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('leer-op ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

var _etiqOp = null;
/** Marca un hilo como leído y procesado. Se puede llamar las veces que haga falta. (Nombre propio: facturas-mail.gs tiene su marcarLeido_ en el mismo proyecto.) */
function marcarOpLeida_(hilo) {
  if (!_etiqOp) _etiqOp = GmailApp.getUserLabelByName(ETIQUETA) || GmailApp.createLabel(ETIQUETA);
  hilo.addLabel(_etiqOp);
}

function norm_(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
/** Asunto sin "RE:" ni el "OP 1234 /" que agrega el despachante. */
function asuntoBase_(s) {
  s = String(s || '').replace(/^(\s*(re|rv|fw|fwd)\s*:\s*)+/i, '');
  s = s.replace(/^\s*op\s*[:#.\-]?\s*\d{3,7}\s*[\/\-–:|]?\s*/i, '');
  return norm_(s);
}
function numeroOp_(s) {
  var m = String(s || '').match(/\bOP\s*[:#.\-]?\s*(\d{4,7})\b/i);
  return m ? m[1] : null;
}

/** Texto del mail sin la parte citada (lo que viene de "De:", "El ... escribió:", líneas con ">", etc.). */
function sinCita_(t) {
  t = String(t || '').replace(/\r/g, '');
  var cortes = [/\n\s*>/, /\n\s*De:\s/i, /\n\s*From:\s/i, /\n\s*El .{5,80} escribió:/i, /\n\s*On .{5,80} wrote:/i, /\n-{2,}\s*(Mensaje|Original|Forwarded)/i, /\n_{5,}/];
  var fin = t.length;
  cortes.forEach(function (re) { var m = re.exec(t); if (m && m.index < fin) fin = m.index; });
  return t.substring(0, fin);
}
/** Busca el N° de OP escrito en el cuerpo: "OP 16601", "OP: 16601", "número de operación es 16601"... */
function numeroEnCuerpo_(cuerpo) {
  var t = sinCita_(cuerpo), m =
    t.match(/\bOP\b\s*(?:n[°ºo]\.?|nro\.?|n[úu]mero|#)?\s*[:\-–]?\s*(\d{4,7})\b/i) ||
    t.match(/(?:n[úu]mero|nro\.?|n[°º])\s*(?:de\s+)?(?:operaci[óo]n|op)\b[^\d\n]{0,25}(\d{4,7})\b/i) ||
    t.match(/(?:operaci[óo]n|referencia)\b[^\d\n]{0,25}(\d{5})\b/i);
  return m ? m[1] : null;
}

function tieneEtiqueta_(hilo) {
  return hilo.getLabels().some(function (l) { return l.getName() === ETIQUETA; });
}

/** ¿Ya hay una operación cargada con este número? (el mail ya fue procesado antes) */
function opYaCargada_(numero) {
  return llamarOp_({ accion: 'cargada', numero: numero }).existe === true;
}

/** Corre de a una: si la corrida anterior (o el ciclo de facturas) sigue trabajando, esta se saltea y la siguiente la recupera. */
function leerRespuestas() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) { Logger.log('Hay otra corrida en curso: se saltea.'); return; }
  try { leerRespuestas_(); } finally { lock.releaseLock(); }
}

function leerRespuestas_() {
  var pend = llamarOp_({ accion: 'pendientes' }).pendientes;
  // Con operaciones pendientes se miran todos los hilos (otros procesos también marcan hilos y no tienen que tapar la asignación de la OP).
  // Sin pendientes no hay nada que asignar: los hilos ya marcados se descartan en la búsqueda misma, sin abrirlos.
  var hilos = GmailApp.search('from:' + DOMINIO + ' newer_than:' + DIAS_ATRAS + 'd' + (pend.length ? '' : ' -label:' + ETIQUETA), 0, 50);
  if (!hilos.length) return;
  var porHilo = GmailApp.getMessagesForThreads(hilos);                // una sola llamada para todos los hilos

  hilos.forEach(function (h, idx) {
    var msgs = porHilo[idx], msg = null, numero = null, cuerpo = '';
    for (var i = msgs.length - 1; i >= 0 && !numero; i--) {          // el más nuevo primero
      if (msgs[i].getFrom().toLowerCase().indexOf(DOMINIO) < 0) continue;
      var cuerpoI = msgs[i].getPlainBody();
      numero = numeroOp_(msgs[i].getSubject()) || numeroEnCuerpo_(cuerpoI);
      if (numero) { msg = msgs[i]; cuerpo = cuerpoI; }
    }
    if (!numero) return;

    var asunto = msg.getSubject(), base = asuntoBase_(asunto);
    var coinciden = pend.filter(function (o) {
      var cod = o.codigo_interno;
      return (o.mail_alta_thread_id && o.mail_alta_thread_id === h.getId()) ||
             (cod && (asunto.indexOf(cod) >= 0 || cuerpo.indexOf(cod) >= 0)) ||
             (o.mail_alta_asunto && base && asuntoBase_(o.mail_alta_asunto) === base);
    });
    if (coinciden.length === 0) {
      // No hay operación pendiente para este mail: si ese número ya está cargado, el mail ya se leyó y procesó.
      if (tieneEtiqueta_(h)) return;                                  // ya marcado: no hace falta consultar de nuevo
      try { if (opYaCargada_(numero)) marcarOpLeida_(h); } catch (e) { Logger.log(e); }
      return;
    }
    if (coinciden.length > 1) {                                       // ambiguo: se asigna a mano en la app
      Logger.log('OP ' + numero + ' ("' + asunto + '") puede ser de más de una operación pendiente: asignala a mano en la app.');
      marcarOpLeida_(h); return;
    }
    var op = coinciden[0];
    try {
      var res = llamarOp_({ accion: 'asignar', operacion_id: op.id, numero: numero, thread_id: h.getId(), asunto: asunto, remitente: msg.getFrom() });
      if (res.ok) pend = pend.filter(function (o) { return o.id !== op.id; });
      else Logger.log('No pude asignar la OP ' + numero + ' (' + (res.error === 'duplicado' ? 'ya existe en otra operación' : res.error) + ').');
    } catch (e) {
      Logger.log('No pude asignar la OP ' + numero + ' (' + (/duplicate|unique/i.test(String(e)) ? 'ya existe en otra operación' : e) + ').');
    }
    marcarOpLeida_(h);
  });
}

/** Para probar a mano (mira el registro de ejecución). */
function probarLectura() { leerRespuestas(); Logger.log('Lectura terminada'); }

/** Deja la lectura corriendo sola cada 10 minutos. */
function activarLectura() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'leerRespuestas') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('leerRespuestas').timeBased().everyMinutes(10).create();
}
