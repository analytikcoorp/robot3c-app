/**
 * Comex - Drive (cuenta corporate@brandingcomex.com, la que ve las carpetas de las operaciones)
 * Cada 15 minutos busca la carpeta de cada operación (la que lleva el N° de OP en el nombre),
 * lista los archivos que tiene (con sus subcarpetas) y se los manda a la función drive-archivos de Supabase
 * para la solapa "Archivos" de la app.
 *
 * CONFIGURACIÓN (una sola vez) — Configuración del proyecto > Propiedades del script:
 *   DRIVE_TOKEN   = (token de la función drive-archivos; está en la tabla secretos_integracion, nombre 'drive_archivos')
 *   CARPETA_RAIZ  = (opcional pero recomendado) ID de la carpeta que contiene las carpetas de las OP;
 *                   es lo que aparece al final de la URL de esa carpeta en Drive. Si no se pone, busca en todo el Drive.
 * Ya no hacen falta SUPABASE_URL ni SUPABASE_SERVICE_KEY: se pueden borrar de las propiedades.
 * Después ejecutar una vez  probarArchivos  y  activarArchivos.
 */
var MAX_NIVELES = 4;        // cuántas subcarpetas hacia abajo se miran
var MAX_ARCHIVOS = 400;     // tope por operación
var TIEMPO_MAX_MS = 5 * 60 * 1000;

var URL_DRIVE = 'https://grxseblrkyrholsrqxbq.supabase.co/functions/v1/drive-archivos';
function llamarDrive_(cuerpo) {
  var token = PropertiesService.getScriptProperties().getProperty('DRIVE_TOKEN');
  if (!token) throw new Error('Falta la propiedad DRIVE_TOKEN');
  cuerpo.token = token;
  var r = UrlFetchApp.fetch(URL_DRIVE, { method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('drive-archivos ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

function numero_(op) { var m = String(op || '').match(/\d{4,7}/); return m ? m[0] : null; }
function numeros_(op) { return String(op || '').match(/\d{4,7}/g) || []; }   // una operación puede tener varios números ("15630 / 15397")

// Índice nº de OP -> carpeta, recorriendo la unidad hacia abajo (la búsqueda de Drive solo mira un nivel).
// Se arma una sola vez por corrida y solo si hace falta.
var INDICE_ = null;
function indice_() {
  if (INDICE_) return INDICE_;
  var raiz = PropertiesService.getScriptProperties().getProperty('CARPETA_RAIZ');
  var idx = {}, t0 = Date.now();
  (function rec(f, nivel) {
    var it = f.getFolders();
    while (it.hasNext() && Date.now() - t0 < 200000) {
      var h = it.next(), nom = h.getName();
      if (/\bop\b/i.test(nom)) (nom.match(/\b\d{4,7}\b/g) || []).forEach(function (n) { if (!idx[n]) idx[n] = h.getId(); });
      if (nivel < MAX_NIVELES) rec(h, nivel + 1);
    }
  })(raiz ? DriveApp.getFolderById(raiz) : DriveApp.getRootFolder(), 1);
  INDICE_ = idx;
  return idx;
}

function buscarCarpeta_(num) {
  var id = indice_()[num];
  return id ? DriveApp.getFolderById(id) : null;
}

function listar_(carpeta, ruta, nivel, salida) {
  var fs = carpeta.getFiles();
  while (fs.hasNext() && salida.length < MAX_ARCHIVOS) {
    var f = fs.next();
    salida.push({ id: f.getId(), nombre: f.getName(), mime: f.getMimeType(), url: f.getUrl(),
                  mod: f.getLastUpdated().toISOString(), tam: f.getSize(), carpeta: ruta });
  }
  if (nivel >= MAX_NIVELES) return;
  var ds = carpeta.getFolders();
  while (ds.hasNext() && salida.length < MAX_ARCHIVOS) {
    var d = ds.next();
    listar_(d, ruta ? ruta + ' / ' + d.getName() : d.getName(), nivel + 1, salida);
  }
}

function sincronizarArchivos() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) { Logger.log('Hay otra corrida en curso: se saltea.'); return; }   // una corrida lenta no se pisa con la siguiente
  var errores = [];
  try {
    var t0 = Date.now();
    var ops = llamarDrive_({ accion: 'operaciones' }).ops;            // las que hace más tiempo que no se miran, primero
    for (var i = 0; i < ops.length; i++) {
      if (Date.now() - t0 > TIEMPO_MAX_MS) break;                     // sigue en la próxima corrida
      var op = ops[i], num = numero_(op.op_numero), carpeta = null;
      if (!num) continue;
      try {                                                           // si una operación falla, las demás siguen
        try { if (op.drive_folder_id) carpeta = DriveApp.getFolderById(op.drive_folder_id); } catch (e) { carpeta = null; }
        if (!carpeta) numeros_(op.op_numero).forEach(function (n) { if (!carpeta) carpeta = buscarCarpeta_(n); });
        if (!carpeta) { llamarDrive_({ accion: 'sin_carpeta', operacion_id: op.id }); continue; }

        var archivos = []; listar_(carpeta, '', 0, archivos);
        llamarDrive_({ accion: 'sincronizar', operacion_id: op.id, carpeta: { id: carpeta.getId(), url: carpeta.getUrl() }, archivos: archivos });
      } catch (e) { Logger.log('OP ' + op.op_numero + ': ' + e); errores.push('OP ' + op.op_numero + ': ' + e); }
    }
  } finally { lock.releaseLock(); }
  if (errores.length) throw new Error(errores.slice(0, 5).join(' | ') + (errores.length > 5 ? ' (y ' + (errores.length - 5) + ' más)' : ''));
}

function probarArchivos() { sincronizarArchivos(); Logger.log('Listo'); }

function activarArchivos() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'sincronizarArchivos') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sincronizarArchivos').timeBased().everyMinutes(15).create();
}
