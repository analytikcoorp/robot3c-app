/**
 * Comex - Drive (cuenta corporate@brandingcomex.com, la que ve las carpetas de las operaciones)
 * Cada 15 minutos busca la carpeta de cada operación (la que lleva el N° de OP en el nombre),
 * lista los archivos que tiene (con sus subcarpetas) y los deja en Supabase para la solapa "Archivos" de la app.
 *
 * CONFIGURACIÓN (una sola vez) — Configuración del proyecto > Propiedades del script:
 *   SUPABASE_URL          = https://grxseblrkyrholsrqxbq.supabase.co
 *   SUPABASE_SERVICE_KEY  = (clave "service_role" de Supabase: Project Settings > API Keys)
 *   CARPETA_RAIZ          = (opcional pero recomendado) ID de la carpeta que contiene las carpetas de las OP;
 *                           es lo que aparece al final de la URL de esa carpeta en Drive. Si no se pone, busca en todo el Drive.
 * Después ejecutar una vez  probarArchivos  y  activarArchivos.
 */
var MAX_NIVELES = 4;        // cuántas subcarpetas hacia abajo se miran
var MAX_ARCHIVOS = 400;     // tope por operación
var TIEMPO_MAX_MS = 5 * 60 * 1000;

function api_(ruta, metodo, cuerpo) {
  var p = PropertiesService.getScriptProperties();
  var url = p.getProperty('SUPABASE_URL'), key = p.getProperty('SUPABASE_SERVICE_KEY');
  if (!url || !key) throw new Error('Faltan SUPABASE_URL / SUPABASE_SERVICE_KEY en las propiedades del script');
  var r = UrlFetchApp.fetch(url + '/rest/v1/' + ruta, {
    method: metodo || 'get', muteHttpExceptions: true, contentType: 'application/json',
    headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' },
    payload: cuerpo ? JSON.stringify(cuerpo) : undefined
  });
  var txt = r.getContentText(), cod = r.getResponseCode();
  var d = null; try { d = txt ? JSON.parse(txt) : null; } catch (e) { d = null; }
  if (cod >= 300) throw new Error((d && d.message) || ('Supabase ' + cod));
  return d;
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
  var t0 = Date.now();
  var ops = api_('operaciones?op_numero=not.is.null&select=id,op_numero,drive_folder_id&order=drive_sync_en.asc.nullsfirst');
  for (var i = 0; i < ops.length; i++) {
    if (Date.now() - t0 > TIEMPO_MAX_MS) break;                       // sigue en la próxima corrida
    var op = ops[i], num = numero_(op.op_numero), carpeta = null;
    if (!num) continue;
    try { if (op.drive_folder_id) carpeta = DriveApp.getFolderById(op.drive_folder_id); } catch (e) { carpeta = null; }
    if (!carpeta) numeros_(op.op_numero).forEach(function (n) { if (!carpeta) carpeta = buscarCarpeta_(n); });
    if (!carpeta) { api_('operaciones?id=eq.' + op.id, 'patch', { drive_sync_en: new Date().toISOString() }); continue; }

    var archivos = []; listar_(carpeta, '', 0, archivos);
    var ex = api_('documentos?operacion_id=eq.' + op.id + '&drive_file_id=not.is.null&select=id,drive_file_id,nombre,carpeta,modificado_en') || [];
    var porId = {}; ex.forEach(function (x) { porId[x.drive_file_id] = x; });
    var vistos = {}, nuevos = [];
    archivos.forEach(function (a) {
      vistos[a.id] = true;
      var fila = { tipo: a.carpeta || 'Carpeta principal', nombre: a.nombre, drive_url: a.url, origen: 'robot', carpeta: a.carpeta,
                   mime: a.mime, modificado_en: a.mod, tamano: a.tam };
      var e = porId[a.id];
      if (!e) { fila.operacion_id = op.id; fila.drive_file_id = a.id; nuevos.push(fila); }
      else if (e.nombre !== a.nombre || (e.carpeta || '') !== (a.carpeta || '') || new Date(e.modificado_en).getTime() !== new Date(a.mod).getTime())
        api_('documentos?id=eq.' + e.id, 'patch', fila);
    });
    // un archivo ya registrado (en esta u otra operación, por ejemplo una carpeta compartida por dos OP) no se vuelve a cargar
    if (nuevos.length) {
      var ya = {};
      for (var k = 0; k < nuevos.length; k += 40) {
        var ids = nuevos.slice(k, k + 40).map(function (f) { return f.drive_file_id; });
        (api_('documentos?drive_file_id=in.(' + ids.join(',') + ')&select=drive_file_id') || []).forEach(function (x) { ya[x.drive_file_id] = true; });
      }
      nuevos = nuevos.filter(function (f) { return !ya[f.drive_file_id]; });
      if (nuevos.length) api_('documentos', 'post', nuevos);
    }
    var borrar = ex.filter(function (x) { return !vistos[x.drive_file_id]; }).map(function (x) { return x.id; });
    if (borrar.length) api_('documentos?id=in.(' + borrar.join(',') + ')', 'delete');
    api_('operaciones?id=eq.' + op.id, 'patch', { drive_folder_id: carpeta.getId(), drive_folder_url: carpeta.getUrl(), drive_sync_en: new Date().toISOString() });
  }
}

function probarArchivos() { sincronizarArchivos(); Logger.log('Listo'); }

function activarArchivos() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'sincronizarArchivos') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sincronizarArchivos').timeBased().everyMinutes(15).create();
}
