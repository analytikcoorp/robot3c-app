/**
 * Facturas y documentos del mail -> Drive de cada op + app (Comex).
 * Va en el Apps Script de brandingcomex@gmail.com (proyecto "Brandingcomex"), como archivo nuevo.
 *
 * Propiedades del script (Configuración del proyecto > Propiedades del script). NO van en el código:
 *   FACTURAS_TOKEN   token de la función facturas-mail (tabla secretos_integracion, nombre 'facturas_mail')
 *   ARCHIVOS_TOKEN   token de archivos-drive (secretos_integracion, nombre 'archivos_app')
 *   FECHAS_TOKEN     token de fechas-transporte (secretos_integracion, nombre 'fechas_transporte')
 *   DESP_TOKEN       token de mail-despachante (secretos_integracion, nombre 'mail_despachante')
 *   AVISOS_TOKEN     token de avisos-ordenes (secretos_integracion, nombre 'avisos_ordenes')
 *   ONESIGNAL_APP_ID y ONESIGNAL_REST_KEY (los mismos de avisarPlazos): para el aviso al celular de las órdenes de pedido nuevas
 *   Regla: cada función tiene su propio token; un token nuevo para cada integración nueva.
 *   FACTURAS_URL     https://grxseblrkyrholsrqxbq.supabase.co/functions/v1/facturas-mail
 *   UNIDAD_ID        0AJ0uNIIhM-mUUk9PVA   (unidad compartida Importaciones)
 *   QUERY_FACTURAS   (opcional) búsqueda de Gmail, ver abajo
 *   RETIRO_PRUEBA_A  (opcional, para probar) si existe, los mails de retiro salen SOLO a esa dirección y con [PRUEBA] en el asunto; borrarla para enviar al despachante
 *
 * Requisito: brandingcomex@gmail.com tiene que ser miembro de la unidad compartida Importaciones.
 * Después correr una vez instalarTriggerFacturas() y autorizar. Corre cada 15 minutos.
 */
var ETIQ_OK = 'facturas-guardadas';
var ETIQ_DOCS = 'Documentos guardados';   // el hilo tiene documentos descargados y guardados en Drive
var ETIQ_LEIDO = 'Comex-OP-leida';   // todo mail leído y procesado la lleva (la misma que usa la lectura de OP)
var _etiq = {};   // etiquetas ya buscadas en esta corrida (evita consultar a Gmail por la misma etiqueta una y otra vez)
function etiqueta_(nombre) { return _etiq[nombre] || (_etiq[nombre] = GmailApp.getUserLabelByName(nombre) || GmailApp.createLabel(nombre)); }
function marcarLeido_(h) { h.addLabel(etiqueta_(ETIQ_LEIDO)); }

// Listas de ids guardadas en las propiedades del script. Apps Script admite 9 KB por valor: van separadas por coma y con tope.
function leerLista_(clave) {
  var v = PropertiesService.getScriptProperties().getProperty(clave) || '';
  if (v.charAt(0) === '[') { try { return JSON.parse(v); } catch (e) { return []; } }
  return v.split(',').filter(String);
}
function guardarLista_(clave, lista, tope) { PropertiesService.getScriptProperties().setProperty(clave, lista.slice(-tope).join(',')); }

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
// Cada función de Supabase tiene su propio token (FACTURAS_TOKEN es solo el de facturas-mail). Si falta la propiedad, falla con un mensaje claro.
function tok_(propia) { var t = prop_(propia); if (!t) throw new Error('Falta la propiedad ' + propia + ' en las propiedades del script'); return t; }

function llamar_(cuerpo) {
  cuerpo.token = prop_('FACTURAS_TOKEN');
  var r = UrlFetchApp.fetch(prop_('FACTURAS_URL'), { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('facturas-mail ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

// Índice nº de op -> carpeta, recorriendo la unidad (hasta 4 niveles). Se guarda 10 min en caché.
function indiceOps_(forzar) {
  var cache = CacheService.getScriptCache(), c = forzar ? null : cache.get('indiceOps');
  if (c) return JSON.parse(c);
  var idx = {}, t0 = Date.now();
  (function rec(f, nivel) {
    var it = f.getFolders();
    while (it.hasNext() && Date.now() - t0 < 240000) {
      var h = it.next();
      (h.getName().match(/\bop\s*(\d{5})/i) || []).length && (idx[h.getName().match(/\bop\s*(\d{5})/i)[1]] = h.getId());
      var todos = h.getName().match(/\b(\d{5})\b/g) || [];
      if (/\bop\b/i.test(h.getName())) todos.forEach(function (n) { if (!idx[n]) idx[n] = h.getId(); });
      if (nivel < 4) rec(h, nivel + 1);
    }
  })(DriveApp.getFolderById(prop_('UNIDAD_ID')), 1);
  try { cache.put('indiceOps', JSON.stringify(idx), 600); } catch (e) {}
  return idx;
}

function carpetaOp_(item) {
  var n = (String(item.op_numero || '').match(/\d{5}/) || [''])[0], idx = indiceOps_(false);
  if (!idx[n]) idx = indiceOps_(true);
  if (idx[n]) return { f: DriveApp.getFolderById(idx[n]), creada: false };
  var padre = DriveApp.getFolderById(prop_('UNIDAD_ID'));
  var sc = padre.getFoldersByName('Sin clasificar');
  var destino = sc.hasNext() ? sc.next() : padre.createFolder('Sin clasificar');
  var nueva = destino.createFolder(String(item.carpeta_nombre || '').replace(/\s*op .*$/i, '') + ' op ' + n);
  CacheService.getScriptCache().remove('indiceOps');
  return { f: nueva, creada: true };
}

// Una sola vez: mueve a la carpeta real los archivos que quedaron en carpetas creadas por error y borra las vacías.
function repararCarpetasCreadas() {
  var padre = DriveApp.getFolderById(prop_('UNIDAD_ID')), sc = padre.getFoldersByName('Sin clasificar');
  if (!sc.hasNext()) return;
  var idx = indiceOps_(true), it = sc.next().getFolders();
  while (it.hasNext()) {
    var f = it.next(), n = (f.getName().match(/op\s*(\d{5})/i) || [])[1];
    if (!n || !idx[n] || idx[n] === f.getId()) continue;
    var destino = DriveApp.getFolderById(idx[n]), fs = f.getFiles();
    while (fs.hasNext()) { var a = fs.next(); a.moveTo(destino); }
    if (!f.getFiles().hasNext() && !f.getFolders().hasNext()) f.setTrashed(true);
    Logger.log('Movida ' + f.getName() + ' -> ' + destino.getName());
  }
}

function subir_(carpeta, blob, nombre) {
  // Evita duplicados: si la carpeta ya tiene un archivo con ese nombre (sin distinguir mayúsculas: "I.PDF" = "I.pdf") se usa ese y no se sube otro.
  var buscado = String(nombre).toLowerCase().replace(/\s+/g, ' ').trim(), it = carpeta.getFiles();
  while (it.hasNext()) { var x = it.next(); if (x.getName().toLowerCase().replace(/\s+/g, ' ').trim() === buscado) return x; }
  return carpeta.createFile(blob.setName(nombre));
}

function procesarFacturas() {
  var t0 = Date.now();
  var etiq = etiqueta_(ETIQ_OK), etiqDocs = etiqueta_(ETIQ_DOCS);
  // Sin excluir por etiqueta: en una cadena de mails llega una respuesta nueva con PDF y el hilo ya estaba marcado.
  // Qué mensajes ya se vieron se anota por id de mensaje (no por hilo).
  var q = (prop_('QUERY_FACTURAS') || '(from:canalverde.com.ar OR from:camcomext.com.ar OR subject:"TEXMOOD" subject:Fac) has:attachment newer_than:7d').replace(/\s*-label:\S+/g, '');
  var hilos = GmailApp.search(q, 0, 40), avisosLocales = [];
  var primera = prop_('MSG_PROCESADOS') === null;
  var hechos = leerLista_('MSG_PROCESADOS');
  if (primera) {   // primera corrida: lo que ya estaba guardado (hilos con facturas-guardadas) no se vuelve a procesar, y queda como leído
    GmailApp.search('label:' + ETIQ_OK + ' newer_than:14d', 0, 100).forEach(function (h) {
      marcarLeido_(h);
      h.getMessages().forEach(function (m) { hechos.push(m.getId()); });
    });
    hechos.reverse();                                          // los más nuevos al final, que es lo que se conserva
    guardarLista_('MSG_PROCESADOS', hechos, 450);
  }
  var visto = {}; hechos.forEach(function (id) { visto[id] = 1; });
  var sinOpAvisados = leerLista_('SIN_OP_AVISADOS'), sinOpNuevos = [];
  var porHilo = GmailApp.getMessagesForThreads(hilos);         // una sola llamada para todos los hilos

  for (var k = 0; k < hilos.length; k++) {
    if (Date.now() - t0 > 270000) { Logger.log('Se corta a los 4,5 minutos: el resto sigue en la próxima corrida.'); break; }
    var h = hilos[k], ok = true, guardo = false, nuevo = false;
    porHilo[k].forEach(function (m) {
      var id = m.getId();
      if (visto[id]) return;                                   // este mensaje ya se vio antes
      nuevo = true;
      var adj = m.getAttachments({ includeInlineImages: false, includeAttachments: true }).filter(function (a) { return /pdf$/i.test(a.getContentType()) || /\.pdf$/i.test(a.getName()); });
      var okMsg = true;
      if (adj.length) {
        try {
          var res = llamar_({ accion: 'clasificar', mensaje: { id: id, asunto: m.getSubject(), de: m.getFrom(), cuerpo: m.getPlainBody().slice(0, 1500), adjuntos: adj.map(function (a) { return { nombre: a.getName(), base64: Utilities.base64Encode(a.getBytes()) }; }) } });
          res.archivos.forEach(function (it, i) {
            if (!it.operacion_id) {                            // se avisa una sola vez por mensaje, no en cada corrida
              if (sinOpAvisados.indexOf(id) < 0 && sinOpNuevos.indexOf(id) < 0) { avisosLocales.push('Sin op identificada: ' + it.nombre); sinOpNuevos.push(id); }
              okMsg = false; return;
            }
            var c = carpetaOp_(it), f = subir_(c.f, adj[i].copyBlob(), it.nombre);
            if (c.creada) avisosLocales.push('Carpeta creada en "Sin clasificar": ' + c.f.getName());
            llamar_({ accion: 'registrar', registro: { nombre: it.nombre, tipo: it.tipo, operacion_id: it.operacion_id, drive_file_id: f.getId(), drive_url: f.getUrl(), carpeta: c.f.getName(), mime: 'application/pdf', gmail_msg_id: id, factura_pendiente_id: it.factura_pendiente_id || null, despacho_pendiente_id: it.despacho_pendiente_id || null } });
            guardo = true;
          });
        } catch (e) { okMsg = false; Logger.log(e); }
      }
      if (okMsg) { visto[id] = 1; hechos.push(id); } else ok = false;
    });
    if (!nuevo) continue;                                      // nada nuevo en este hilo: no se toca ni se etiqueta de nuevo
    if (guardo) h.addLabel(etiqDocs);                          // al menos un documento de este hilo quedó guardado
    if (ok) { h.addLabel(etiq); marcarLeido_(h); }
    guardarLista_('MSG_PROCESADOS', hechos, 450);              // se anota ya: si la corrida se corta, no se repite lo hecho
  }
  if (sinOpNuevos.length) guardarLista_('SIN_OP_AVISADOS', sinOpAvisados.concat(sinOpNuevos), 100);
  var av = llamar_({ accion: 'avisar' });
  if (av.avisos.length) enviarPush_(av.avisos, av.destinatarios);
  if (avisosLocales.length) enviarPush_([{ clave: 'fm' + Date.now(), titulo: 'Documentos para revisar', texto: avisosLocales.slice(0, 4).join(' · ') }], av.destinatarios.length ? av.destinatarios : []);
}

// Comprobantes del banco (SWIFT + liquidación) de los envíos que ya confirmaste en la app -> carpeta de la op
function guardarComprobantes() {
  var r = llamar_({ accion: 'comprobantes_pendientes' });
  r.envios.forEach(function (e) {
    if (!e.operacion_id) return;
    var c = carpetaOp_(e), todo = true;
    [e.swift_mail_id, e.liq_mail_id].forEach(function (id) {
      if (!id) return;
      var m = GmailApp.getMessageById(id);
      m.getAttachments().forEach(function (a) {
        if (!/pdf$/i.test(a.getContentType()) && !/\.pdf$/i.test(a.getName())) return;
        var nombre = e.clave + ' - ' + a.getName(), f = subir_(c.f, a.copyBlob(), nombre);
        llamar_({ accion: 'registrar', registro: { nombre: nombre, tipo: 'comprobante_pago', operacion_id: e.operacion_id, drive_file_id: f.getId(), drive_url: f.getUrl(), carpeta: c.f.getName(), mime: 'application/pdf', gmail_msg_id: id } });
      });
      m.getThread().addLabel(etiqueta_(ETIQ_DOCS)); marcarLeido_(m.getThread());
    });
    if (todo) llamar_({ accion: 'comprobantes_listo', id: e.id });
  });
}

// Archivos cargados desde la app (facturas, proformas) -> carpeta de la op en Drive. Espera a que la op tenga N° de OP.
function guardarArchivosApp() {
  var url = prop_('FACTURAS_URL').replace('facturas-mail', 'archivos-drive');
  function llamarA(cuerpo) {
    cuerpo.token = tok_('ARCHIVOS_TOKEN');
    var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('archivos-drive ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
    return JSON.parse(r.getContentText());
  }
  llamarA({ accion: 'pendientes' }).archivos.forEach(function (a) {
    try {
      var blob = UrlFetchApp.fetch(a.url).getBlob(), c = carpetaOp_(a), f = subir_(c.f, blob, a.nombre);
      llamarA({ accion: 'listo', registro: { id: a.id, drive_file_id: f.getId(), drive_url: f.getUrl(), carpeta: c.f.getName() } });
    } catch (e) { Logger.log(e); }
  });
}

// Fechas de transporte: lee los mails nuevos de Plus Cargo (salida y arribo a puerto) y actualiza ETD/ETA de la op.
// El servidor no pisa una fecha firme con una tentativa, no repite un mail ya procesado y lo deja anotado en la op.
// Si un mail avisa cambio de buque o de salida pero sin fecha escrita (viene en una imagen), manda un aviso para revisarlo a mano.
function fechasTransporte() {
  var url = prop_('FACTURAS_URL').replace('facturas-mail', 'fechas-transporte');
  var hilos = GmailApp.search('from:pluscargocordoba.com.ar newer_than:3d', 0, 20), mensajes = [];
  GmailApp.getMessagesForThreads(hilos).forEach(function (ms) { ms.forEach(function (m) {
    if (/@pluscargocordoba\.com\.ar>?\s*$/i.test(m.getFrom().trim()))
      mensajes.push({ id: m.getId(), fecha: m.getDate().toISOString(), de: m.getFrom(), asunto: m.getSubject(), cuerpo: m.getPlainBody().slice(0, 6000) });
  }); });
  if (!mensajes.length) return;
  var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ token: tok_('FECHAS_TOKEN'), accion: 'aplicar', mensajes: mensajes }) });
  var d; try { d = JSON.parse(r.getContentText()); } catch (e) { Logger.log(r.getContentText()); return; }
  if (!d.ok) { Logger.log(r.getContentText()); return; }
  if (d.avisos && d.avisos.length) enviarPush_(d.avisos, d.destinatarios);
  hilos.forEach(marcarLeido_);   // los mails de Plus Cargo ya leídos y aplicados
  // cambio de buque o de salida sin fecha en el texto: avisar una sola vez por mail
  var vistos = (prop_('FECHAS_AVISADOS') || '').split(',').filter(String), nuevos = [];
  (d.resultados || []).forEach(function (x, i) {
    var m = mensajes[i];
    if (x.resultado === 'sin fechas de salida o arribo' && /buque|zarpe|salida/i.test(m.cuerpo.split(/\n\s*\*?(De|From):/i)[0]) && vistos.indexOf(m.id) < 0) {
      var op = (m.asunto.match(/\bop\.?\s*(\d{5})\b/i) || [])[1];
      if (op) { nuevos.push(m.id); }
      if (op) enviarPush_([{ clave: 'ft' + m.id, titulo: 'Plus Cargo: revisar fechas', texto: 'OP ' + op + ': avisan cambio de buque o salida sin fecha escrita. Mirá la imagen del mail y cargá la fecha.' }], d.destinatarios);
    }
  });
  if (nuevos.length) PropertiesService.getScriptProperties().setProperty('FECHAS_AVISADOS', vistos.concat(nuevos).slice(-200).join(','));
}

function ciclo() {
  var lock = LockService.getScriptLock();                      // si la corrida anterior sigue, esta se saltea (evita registros duplicados)
  if (!lock.tryLock(5000)) { Logger.log('El ciclo anterior sigue corriendo: se saltea.'); return; }
  var errores = [];
  try {
    // Cada paso va aparte: si uno falla, los demás igual corren. Los errores se avisan al final (mail de error de Apps Script).
    [procesarFacturas, guardarComprobantes, guardarArchivosApp].forEach(function (fn) { try { fn(); } catch (e) { errores.push(fn.name + ': ' + e); } });
    try { enviarFacturasDespachante(); } catch (e) { Logger.log('enviarFacturasDespachante: ' + e); }
    try { fechasTransporte(); } catch (e) { Logger.log('fechasTransporte: ' + e); }
    try { avisarOrdenes(); } catch (e) { errores.push('avisarOrdenes: ' + e); }
  } finally { lock.releaseLock(); }
  if (errores.length) throw new Error(errores.join(' | '));
}

// Plazos de aduana: avisos a 10, 5 y 2 días hábiles, el día del vencimiento y al vencer. El servidor decide qué avisar y no repite; solo corre en días hábiles.
function avisarPlazos() {
  var r = llamar_({ accion: 'plazos' });
  if (r && r.avisos && r.avisos.length) enviarPush_(r.avisos, r.destinatarios);
}
// Órdenes de pedido nuevas: aviso al celular de quien aprueba. El servidor dice qué órdenes faltan avisar; solo se marcan si el aviso salió bien.
function avisarOrdenes() {
  var url = prop_('FACTURAS_URL').replace('facturas-mail', 'avisos-ordenes');
  var pedir = function (cuerpo) {
    cuerpo.token = tok_('AVISOS_TOKEN');
    var r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('avisos-ordenes ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
    return JSON.parse(r.getContentText());
  };
  var r = pedir({ accion: 'pendientes' });
  if (!r.avisos || !r.avisos.length) return;
  var appId = prop_('ONESIGNAL_APP_ID'), key = prop_('ONESIGNAL_REST_KEY');
  if (!appId || !key) throw new Error('Faltan ONESIGNAL_APP_ID y ONESIGNAL_REST_KEY en las propiedades del script');
  if (!r.destinatarios || !r.destinatarios.length) throw new Error('No hay a quién avisar: nadie tiene el permiso de aprobar órdenes');
  var hechas = [];
  r.avisos.forEach(function (a) {
    var x = UrlFetchApp.fetch('https://api.onesignal.com/notifications', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Key ' + key },
      payload: JSON.stringify({ app_id: appId, target_channel: 'push', include_aliases: { external_id: r.destinatarios }, headings: { en: a.titulo, es: a.titulo }, contents: { en: a.texto, es: a.texto } }), muteHttpExceptions: true });
    if (x.getResponseCode() === 200) hechas.push(a.id); else Logger.log('OneSignal ' + x.getResponseCode() + ' para ' + a.clave + ': ' + x.getContentText().slice(0, 200));
  });
  if (hechas.length) pedir({ accion: 'marcar', ids: hechas });
  if (hechas.length < r.avisos.length) throw new Error('No salió el aviso de ' + (r.avisos.length - hechas.length) + ' orden(es); se reintenta en el próximo ciclo');
}
function instalarTriggerPlazos() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'avisarPlazos') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('avisarPlazos').timeBased().everyDays(1).atHour(9).create();
}

function instalarTriggerFacturas() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'ciclo') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('ciclo').timeBased().everyMinutes(15).create();
}

/** PUSH: reutilizá acá la misma función de envío que ya usa comprobantes-banco.gs (OneSignal).
 *  avisos = [{clave, titulo, texto}], destinatarios = [emails]. La clave de OneSignal queda en las propiedades del script. */
function enviarPush_(avisos, destinatarios) {
  var appId = prop_('ONESIGNAL_APP_ID'), key = prop_('ONESIGNAL_REST_KEY');
  if (!appId || !key || !destinatarios || !destinatarios.length) return;
  avisos.forEach(function (a) {
    UrlFetchApp.fetch('https://api.onesignal.com/notifications', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Key ' + key },
      payload: JSON.stringify({ app_id: appId, target_channel: 'push', include_aliases: { external_id: destinatarios }, headings: { en: a.titulo, es: a.titulo }, contents: { en: a.texto, es: a.texto } }), muteHttpExceptions: true });
  });
}


// REPROCESAR UN MAIL puntual (sirve cuando un despacho/factura no se cargó). Hace lo mismo que procesarFacturas pero solo con ese mensaje,
// ignora la etiqueta "facturas-guardadas" y deja en el registro (Ver > Registros de ejecución) qué pasó con cada PDF.
// Para el despacho de la op 15930: reprocesarMensaje('1a275f786f9046dc')
function reprocesarMensaje(idMensaje) {
  var m = GmailApp.getMessageById(idMensaje || '1a275f786f9046dc');
  Logger.log('Mail: ' + m.getSubject() + ' | de ' + m.getFrom() + ' | ' + m.getDate());
  var adj = m.getAttachments({ includeInlineImages: false, includeAttachments: true }).filter(function (a) { return /pdf$/i.test(a.getContentType()) || /\.pdf$/i.test(a.getName()); });
  Logger.log('PDF adjuntos: ' + adj.map(function (a) { return a.getName(); }).join(' | '));
  if (!adj.length) return;
  var res = llamar_({ accion: 'clasificar', mensaje: { id: m.getId(), asunto: m.getSubject(), de: m.getFrom(), cuerpo: m.getPlainBody().slice(0, 1500), adjuntos: adj.map(function (a) { return { nombre: a.getName(), base64: Utilities.base64Encode(a.getBytes()) }; }) } });
  Logger.log('Respuesta clasificar: ' + JSON.stringify(res.archivos.map(function (it) { return { nombre: it.nombre, tipo: it.tipo, op: it.op_numero, despacho_pendiente_id: it.despacho_pendiente_id, nueva: it.nueva, error: it.error }; })));
  res.archivos.forEach(function (it, i) {
    if (!it.operacion_id) { Logger.log('Sin op identificada: ' + it.nombre); return; }
    var c = carpetaOp_(it), f = subir_(c.f, adj[i].copyBlob(), it.nombre);
    llamar_({ accion: 'registrar', registro: { nombre: it.nombre, tipo: it.tipo, operacion_id: it.operacion_id, drive_file_id: f.getId(), drive_url: f.getUrl(), carpeta: c.f.getName(), mime: 'application/pdf', gmail_msg_id: m.getId(), factura_pendiente_id: it.factura_pendiente_id || null, despacho_pendiente_id: it.despacho_pendiente_id || null } });
    Logger.log('Registrado: ' + it.nombre + ' en ' + c.f.getName());
  });
  var av = llamar_({ accion: 'avisar' });
  if (av.avisos.length) enviarPush_(av.avisos, av.destinatarios);
  m.getThread().addLabel(etiqueta_(ETIQ_OK));
  marcarLeido_(m.getThread());
  m.getThread().addLabel(etiqueta_(ETIQ_DOCS));
  Logger.log('Listo. Avisos enviados: ' + av.avisos.length);
}

// PRUEBA (no escribe nada): lee los PDF de un mail de despacho y muestra en el registro lo que entendió.
// Para probar con el despacho 157G de la op 14405 dejá el id tal cual y ejecutá probarDespacho.
function probarDespacho(idMensaje) {
  var m = GmailApp.getMessageById(idMensaje || '1a21935e13abdf4e');
  var adj = m.getAttachments({ includeInlineImages: false, includeAttachments: true }).filter(function (a) { return /\.pdf$/i.test(a.getName()); });
  var res = llamar_({ accion: 'clasificar', simular: true, mensaje: { id: m.getId(), asunto: m.getSubject(), de: m.getFrom(), cuerpo: m.getPlainBody().slice(0, 1500),
    adjuntos: adj.map(function (a) { return { nombre: a.getName(), base64: Utilities.base64Encode(a.getBytes()) }; }) } });
  Logger.log(JSON.stringify(res.archivos, null, 1));
}


// FACTURA AL DESPACHANTE (opcional): la app la deja en cola cuando el usuario elige "Enviar al despachante" después de actualizar una operación con una factura.
// Usa la función mail-despachante con su propio token (propiedad DESP_TOKEN). URL: propiedad MAIL_DESP_URL
//   https://grxseblrkyrholsrqxbq.supabase.co/functions/v1/mail-despachante
function llamarDesp_(cuerpo) {
  cuerpo.token = tok_('DESP_TOKEN');
  var r = UrlFetchApp.fetch(prop_('MAIL_DESP_URL'), { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('mail-despachante ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
function saludoDesp_() {
  var h = Number(Utilities.formatDate(new Date(), 'America/Argentina/Buenos_Aires', 'H'));
  return (h >= 12 && h < 18) ? 'Buenas tardes' : 'Buenos días';   // nunca "buenas noches"
}
function enviarFacturasDespachante() {
  if (!prop_('MAIL_DESP_URL')) return;
  var r = llamarDesp_({ accion: 'pendientes', tipos: ['factura', 'retiro'] });
  (r.mails || []).forEach(function (m) {
    try {
      if (!m.para || !m.para.length || !m.url) { llamarDesp_({ accion: 'listo', id: m.id, error: !m.url ? 'No se encontró el archivo' : 'La operación no tiene despachante con envío activo' }); return; }
      var blob = UrlFetchApp.fetch(m.url).getBlob().setName(m.nombre);
      var ref = (m.op_numero ? 'OP ' + m.op_numero : (m.codigo_interno || 'operación')) + (m.proveedor ? ' - ' + m.proveedor : '');
      var opciones = { attachments: [blob], name: 'Branding Comex' };
      if (m.copia && m.copia.length) opciones.cc = m.copia.join(',');
      if (m.tipo === 'retiro') {
        // PRUEBA: si existe la propiedad RETIRO_PRUEBA_A, el mail sale solo a esa dirección (sin copia) y con [PRUEBA] en el asunto.
        var prueba = prop_('RETIRO_PRUEBA_A');
        if (prueba) { delete opciones.cc; }
        GmailApp.sendEmail(prueba ? prueba : m.para.join(','), (prueba ? '[PRUEBA] ' : '') + (m.asunto || ('Retiro - ' + ref)),
          saludoDesp_() + ',\n\n' + (m.cuerpo || ('Les enviamos el detalle de lo que se va a retirar de la operación ' + ref + '.')) + '\n\nGracias.\nSaludos', opciones);
        llamarDesp_({ accion: 'listo', id: m.id });
        return;
      }
      GmailApp.sendEmail(m.para.join(','), 'Factura - ' + ref,
        saludoDesp_() + ',\n\nLes envío la factura de la operación ' + ref + (m.producto ? ' (' + m.producto + ')' : '') + '.\nAdjunto el comprobante.' +
        (m.op_numero ? '' : '\n\nLa operación aún no tiene número asignado: les pedimos que nos asignen el número de operación y nos lo confirmen por este medio.') +
        '\n\nGracias.\nSaludos', opciones);
      llamarDesp_({ accion: 'listo', id: m.id });
    } catch (e) { Logger.log(e); try { llamarDesp_({ accion: 'listo', id: m.id, error: String(e).slice(0, 250) }); } catch (e2) {} }
  });
}
