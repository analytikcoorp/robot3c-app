/**
 * Comex - Mails (cuenta brandingcomex@gmail.com)
 * Lee las respuestas del despachante (Canal Verde), saca el N° de OP del ASUNTO o del CUERPO
 * y se lo asigna a la operación en Supabase.
 * Todo mail leído y procesado queda con la etiqueta Comex-OP-leida (no se manda ningún mail de aviso).
 *
 * CONFIGURACIÓN (una sola vez) — Configuración del proyecto > Propiedades del script:
 *   SUPABASE_URL          = https://grxseblrkyrholsrqxbq.supabase.co
 *   SUPABASE_SERVICE_KEY  = (la clave secreta de Supabase)
 * Después ejecutar una vez  probarLectura  y  activarLectura.
 */
var DOMINIO = 'canalverde.com.ar';
var ETIQUETA = 'Comex-OP-leida';
var DIAS_ATRAS = 14;

function api_(ruta, metodo, cuerpo) {
  var p = PropertiesService.getScriptProperties();
  var url = p.getProperty('SUPABASE_URL'), key = p.getProperty('SUPABASE_SERVICE_KEY');
  if (!url || !key) throw new Error('Faltan SUPABASE_URL / SUPABASE_SERVICE_KEY en las propiedades del script');
  var r = UrlFetchApp.fetch(url + '/rest/v1/' + ruta, {
    method: metodo || 'get', muteHttpExceptions: true, contentType: 'application/json',
    headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=representation' },
    payload: cuerpo ? JSON.stringify(cuerpo) : undefined
  });
  var txt = r.getContentText(), cod = r.getResponseCode();
  var d = txt ? JSON.parse(txt) : null;
  if (cod >= 300) throw new Error((d && d.message) || ('Supabase ' + cod));
  return d;
}

/** Marca un hilo como leído y procesado. Se puede llamar las veces que haga falta. */
function marcarLeido_(hilo) {
  var etiq = GmailApp.getUserLabelByName(ETIQUETA) || GmailApp.createLabel(ETIQUETA);
  hilo.addLabel(etiq);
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
  return api_('operaciones?op_numero=ilike.*' + encodeURIComponent(numero) + '*&select=id&limit=1').length > 0;
}

function leerRespuestas() {
  var pend = api_('operaciones?op_numero=is.null&select=id,mail_alta_thread_id,mail_alta_asunto,pedido:pedidos(codigo_interno)');
  // Sin excluir por etiqueta: otros procesos (facturas, despachos) también marcan hilos y no tienen que tapar la asignación de la OP.
  var hilos = GmailApp.search('from:' + DOMINIO + ' newer_than:' + DIAS_ATRAS + 'd', 0, 50);

  hilos.forEach(function (h) {
    var msgs = h.getMessages(), msg = null, numero = null;
    for (var i = msgs.length - 1; i >= 0 && !numero; i--) {          // el más nuevo primero
      if (msgs[i].getFrom().toLowerCase().indexOf(DOMINIO) < 0) continue;
      numero = numeroOp_(msgs[i].getSubject()) || numeroEnCuerpo_(msgs[i].getPlainBody());
      if (numero) msg = msgs[i];
    }
    if (!numero) return;

    var asunto = msg.getSubject(), base = asuntoBase_(asunto), cuerpo = msg.getPlainBody();
    var coinciden = pend.filter(function (o) {
      var cod = o.pedido && o.pedido.codigo_interno;
      return (o.mail_alta_thread_id && o.mail_alta_thread_id === h.getId()) ||
             (cod && (asunto.indexOf(cod) >= 0 || cuerpo.indexOf(cod) >= 0)) ||
             (o.mail_alta_asunto && base && asuntoBase_(o.mail_alta_asunto) === base);
    });
    if (coinciden.length === 0) {
      // No hay operación pendiente para este mail: si ese número ya está cargado, el mail ya se leyó y procesó.
      if (tieneEtiqueta_(h)) return;                                  // ya marcado: no hace falta consultar de nuevo
      try { if (opYaCargada_(numero)) marcarLeido_(h); } catch (e) { Logger.log(e); }
      return;
    }
    if (coinciden.length > 1) {                                       // ambiguo: se asigna a mano en la app
      Logger.log('OP ' + numero + ' ("' + asunto + '") puede ser de más de una operación pendiente: asignala a mano en la app.');
      marcarLeido_(h); return;
    }
    var op = coinciden[0];
    try {
      api_('operaciones?id=eq.' + op.id + '&op_numero=is.null', 'patch',
           { op_numero: numero, mail_alta_thread_id: h.getId(), op_leida_de_mail_en: new Date().toISOString() });
      api_('eventos', 'post', { operacion_id: op.id, evento: 'OP asignada desde mail',
           detalle: { op: numero, asunto: asunto, remitente: msg.getFrom() } });
      pend = pend.filter(function (o) { return o.id !== op.id; });
    } catch (e) {
      Logger.log('No pude asignar la OP ' + numero + ' (' + (/duplicate|unique/i.test(String(e)) ? 'ya existe en otra operación' : e) + ').');
    }
    marcarLeido_(h);
  });
}

/** Para probar a mano (mira el registro de ejecución). */
function probarLectura() { leerRespuestas(); Logger.log('Lectura terminada'); }

/** Deja la lectura corriendo sola cada 10 minutos. */
function activarLectura() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'leerRespuestas') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('leerRespuestas').timeBased().everyMinutes(10).create();
}
