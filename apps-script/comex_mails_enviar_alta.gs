/**
 * Comex - Mails: ENVÍO del mail de alta al despachante.
 * Va como archivo nuevo en el MISMO proyecto de brandingcomex@gmail.com donde ya están la lectura de OP y las facturas.
 * Usa la función mail-alta de Supabase. Propiedades del script: FACTURAS_URL (la misma de facturas-mail.gs) y ALTA_TOKEN (tabla secretos_integracion, nombre 'mail_alta').
 * Ya no necesita SUPABASE_URL ni SUPABASE_SERVICE_KEY, ni funciones de otros archivos.
 *
 * Sale solo cuando se cumplen las TRES condiciones:
 *   1) la operación tiene "mail pedido" (al crearla en la app, o con el botón "Enviar mail de alta"),
 *   2) todavía no se envió,
 *   3) el envío del despachante está ACTIVADO en la app (⚙ Despachante). Apagado = no sale nada.
 * Para, CC, asunto y texto se toman de la app (⚙ Despachante).
 * No manda mails de aviso: lo enviado queda en Enviados y en el historial de la operación (app). Si algo falla, el error
 * sale en el registro de ejecución y en el aviso de error de Apps Script.
 *
 * Después de pegarlo: ejecutar  activarEnvio  una vez (crea el disparador cada 5 minutos).
 */
var NOMBRE_REMITENTE = 'Branding Comex';

/** Habla con la función mail-alta de Supabase con el token de integración. */
function llamarAlta_(cuerpo) {
  var p = PropertiesService.getScriptProperties();
  var url = (p.getProperty('FACTURAS_URL') || '').replace('facturas-mail', 'mail-alta'), token = p.getProperty('ALTA_TOKEN') || p.getProperty('FACTURAS_TOKEN');   // ALTA_TOKEN = token propio; FACTURAS_TOKEN solo durante la transición
  if (!url || !token) throw new Error('Faltan FACTURAS_URL / ALTA_TOKEN en las propiedades del script');
  cuerpo.token = token;
  var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('mail-alta ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

/** "Buenas tardes" de 12:00 a 17:59; "Buenos días" antes de las 12 y desde las 18 (hora de Argentina). Nunca "buenas noches". */
function saludo_() {
  var h = Number(Utilities.formatDate(new Date(), 'America/Argentina/Buenos_Aires', 'H'));
  return (h >= 12 && h < 18) ? 'Buenas tardes' : 'Buenos días';
}
function rellenar_(t, v) {
  return String(t || '').replace(/\{(\w+)\}/g, function (m, k) { return v[k] != null ? v[k] : m; });
}

function enviarAltas() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;                                   // ya hay una corrida en curso
  var errores = [];
  try {
    var altas = llamarAlta_({ accion: 'pendientes' }).altas || [];    // solo despachantes con el envío activado
    altas.forEach(function (o) {
      var para = o.para || [], cc = o.copia || [], ref = o.codigo_interno || o.id;
      if (!para.length) { errores.push('No se envió ' + ref + ': el despachante no tiene destinatarios.'); return; }

      // se "reserva" la operación antes de mandar, para que nunca salga dos veces
      if (!llamarAlta_({ accion: 'reservar', id: o.id }).ok) return;

      var enviado = false;
      try {
        var v = { saludo: saludo_(), proveedor: o.proveedor || '', codigo_interno: o.codigo_interno || '' };
        var asunto = rellenar_(o.asunto_plantilla, v), cuerpo = rellenar_(o.cuerpo_plantilla, v);
        if (o.drive_folder_url) cuerpo += '\n\nProforma original (con fotos): ' + o.drive_folder_url;
        var adj = [], ruta = null;
        if (o.tiene_proforma) {
          var pf = llamarAlta_({ accion: 'proforma', id: o.id });
          if (!pf.url) throw new Error('No pude obtener la proforma');
          var r = UrlFetchApp.fetch(pf.url, { muteHttpExceptions: true });
          if (r.getResponseCode() >= 300) throw new Error('No pude bajar la proforma (' + r.getResponseCode() + ')');
          adj.push(r.getBlob().setName(pf.nombre)); ruta = pf.ruta;
        } else {
          Logger.log(ref + ': se envió SIN adjunto (la operación no tiene proforma guardada).');
        }
        var msg = GmailApp.createDraft(para.join(','), asunto, cuerpo, { cc: cc.join(','), attachments: adj, name: NOMBRE_REMITENTE }).send();
        enviado = true;
        llamarAlta_({ accion: 'enviado', id: o.id, thread_id: msg.getThread().getId(), asunto: asunto, para: para, cc: cc, adjunto: ruta });
        Logger.log('Mail de alta enviado: ' + ref + ' -> ' + para.join(', ') + (cc.length ? ' (CC ' + cc.join(', ') + ')' : ''));
      } catch (e) {
        if (enviado) {
          // el mail YA salió: no se libera (saldría dos veces); solo falló anotarlo en la app
          errores.push('El mail de ' + ref + ' se envió, pero no pude anotarlo en la app: ' + e);
        } else {
          try { llamarAlta_({ accion: 'liberar', id: o.id }); } catch (e2) {}   // no salió: se libera para reintentar en la próxima corrida
          errores.push('No pude enviar el mail de ' + ref + ': ' + e + ' (se reintenta en 5 minutos).');
        }
      }
    });
  } finally { lock.releaseLock(); }
  if (errores.length) throw new Error(errores.join(' | '));
}

function probarEnvio() { enviarAltas(); Logger.log('Envío revisado'); }

function activarEnvio() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'enviarAltas') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('enviarAltas').timeBased().everyMinutes(5).create();
}
