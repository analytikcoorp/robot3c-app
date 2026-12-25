/**
 * Robot 3C · Comex — envía a la base los comprobantes del Banco Macro (swift + liquidación).
 * Se instala UNA vez en brandingcomex@gmail.com. No carga nada en Caja: deja cada envío
 * en "Envíos por confirmar" para que lo apruebes en la app.
 *
 * Propiedades del script (NO van en el código):
 *   BANCO_TOKEN   token de la función comprobantes-banco
 *   Comex_Avisos  REST API Key de OneSignal (secreta)
 */
var URL_FUNCION = 'https://grxseblrkyrholsrqxbq.supabase.co/functions/v1/comprobantes-banco';
var ETIQ_BANCO = 'comex-procesado';
var ETIQ_LEIDO_BANCO = 'Comex-OP-leida';   // todo mail leído y procesado la lleva

// Aviso al celular (el mismo OneSignal que usa Robot 3C). El App ID es público; la clave secreta va en la propiedad Comex_Avisos.
// Si falta la clave, el script anda igual pero no avisa.
var ONESIGNAL_APP_ID = '5eb2eb02-cd19-4236-84cd-52306f0ee74e';
var URL_APP = 'https://analytikcoorp.github.io/robot3c-app/';
var BUSQUEDA = '(from:swiftmt103@macro.com.ar OR from:macroformtomail@macro.com.ar) has:attachment -label:' + ETIQ_BANCO + ' newer_than:14d';

function procesarComprobantes() {
  var lock = LockService.getScriptLock();                       // si la corrida anterior sigue (PDF grandes), esta se saltea
  if (!lock.tryLock(5000)) { Logger.log('Hay otra corrida en curso: se saltea.'); return; }
  var errores = [];
  try {
    var token = PropertiesService.getScriptProperties().getProperty('BANCO_TOKEN');
    if (!token) throw new Error('Falta la propiedad BANCO_TOKEN');
    var t0 = Date.now();
    var etq = GmailApp.getUserLabelByName(ETIQ_BANCO) || GmailApp.createLabel(ETIQ_BANCO);
    var leida = GmailApp.getUserLabelByName(ETIQ_LEIDO_BANCO) || GmailApp.createLabel(ETIQ_LEIDO_BANCO);
    var hilos = GmailApp.search(BUSQUEDA, 0, 20);
    if (!hilos.length) { avisosSolos_(token); return; }   // sin mails nuevos igual se consulta: avisa despachos con pagos a la vista por imputar
    var porHilo = GmailApp.getMessagesForThreads(hilos);        // una sola llamada para todos los hilos

    for (var k = 0; k < hilos.length; k++) {
      if (Date.now() - t0 > 270000) { Logger.log('Se corta a los 4,5 minutos: el resto sigue en la próxima corrida.'); break; }
      var h = hilos[k], mensajes = [];
      porHilo[k].forEach(function (m) {
        var adj = m.getAttachments().filter(function (a) { return /pdf/i.test(a.getContentType()) || /\.pdf$/i.test(a.getName()); })
          .map(function (a) { return { nombre: a.getName(), base64: Utilities.base64Encode(a.getBytes()) }; });
        if (adj.length) mensajes.push({ id: m.getId(), asunto: m.getSubject(), adjuntos: adj });
      });
      if (!mensajes.length) { h.addLabel(etq); h.addLabel(leida); continue; }
      var r = UrlFetchApp.fetch(URL_FUNCION, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        payload: JSON.stringify({ token: token, mensajes: mensajes }) });
      var ok = false;
      try {
        var d = JSON.parse(r.getContentText());
        ok = r.getResponseCode() === 200 && d.ok && !d.resultados.some(function (x) { return x.tipo === 'error' || x.error; });
        if (ok && d.avisos && d.avisos.length) avisarBanco_(d.avisos, d.destinatarios || []);
      } catch (e) { ok = false; }
      if (ok) { h.addLabel(etq); h.addLabel(leida); }
      else {
        Logger.log('No se pudo procesar "' + h.getFirstMessageSubject() + '": ' + r.getContentText().slice(0, 300));
        errores.push('"' + h.getFirstMessageSubject() + '" (' + r.getResponseCode() + ')');
      }
    }
  } finally { lock.releaseLock(); }
  // los que fallan se reintentan solos en 5 minutos; se avisa para que no pase inadvertido
  if (errores.length) throw new Error('No se pudieron procesar comprobantes del banco: ' + errores.join(' | '));
}

/** Manda la notificación push a quienes ven dinero. Un fallo acá no frena el procesamiento. */
// Llamada sin mails: la función devuelve solo los avisos de despachos con pagos a la vista sin imputar
function avisosSolos_(token) {
  var r = UrlFetchApp.fetch(URL_FUNCION, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ token: token, mensajes: [] }) });
  var d = JSON.parse(r.getContentText());
  if (r.getResponseCode() === 200 && d.ok && d.avisos && d.avisos.length) avisarBanco_(d.avisos, d.destinatarios || []);
}

function avisarBanco_(avisos, destinatarios) {
  var key = PropertiesService.getScriptProperties().getProperty('Comex_Avisos');
  if (!ONESIGNAL_APP_ID || !key || !destinatarios.length) {
    Logger.log('Hay ' + avisos.length + ' envío(s) por confirmar pero el aviso al celular no está configurado.');
    return;
  }
  avisos.forEach(function (a) {
    try {
      var r = UrlFetchApp.fetch('https://api.onesignal.com/notifications', { method: 'post', contentType: 'application/json',
        headers: { Authorization: 'Key ' + key }, muteHttpExceptions: true,
        payload: JSON.stringify({ app_id: ONESIGNAL_APP_ID, target_channel: 'push',
          include_aliases: { external_id: destinatarios }, headings: { en: a.titulo, es: a.titulo },
          contents: { en: a.texto, es: a.texto }, url: URL_APP }) });
      if (r.getResponseCode() >= 300) Logger.log('OneSignal ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 300));
    } catch (e) { Logger.log('No se pudo avisar: ' + e); }
  });
}

/** Ejecutar una sola vez para probar el aviso al celular (no toca la base). */
function probarAviso() {
  avisarBanco_([{ titulo: 'Envío por confirmar (prueba)', texto: 'USD 1.000,00 a PROVEEDOR DE PRUEBA. Entrá a Comex › Caja.' }],
               ['analytikcoorp@gmail.com']);
}

/** Ejecutar una sola vez: crea el disparador que revisa el mail cada 5 minutos. */
function instalar() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'procesarComprobantes') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('procesarComprobantes').timeBased().everyMinutes(5).create();
  procesarComprobantes();
}
