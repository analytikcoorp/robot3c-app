/**
 * Comex · Requerimientos de Aduana — archivos en Drive.
 * Web app que corre con la cuenta corporate@brandingcomex.com ("Ejecutar como yo" / acceso "Cualquier persona").
 * Solo la función de Supabase "requerimientos-archivos" la llama, con un token propio (propiedad REQ_TOKEN).
 * Acciones: listar (archivos de una carpeta), descargar (un archivo), subir (una respuesta nueva).
 * Solo trabaja DENTRO de las carpetas "Requerimientos" y "SIcnea" (REQ_RAICES).
 *
 * Propiedades (Configuración del proyecto > Propiedades de la secuencia de comandos):
 *   REQ_TOKEN = valor de secretos_integracion.nombre = 'requerimientos_archivos' (se copia desde Supabase)
 */
// Carpetas "Requerimientos" (despachos) y "SIcnea" (notificaciones por importador)
var REQ_RAICES = ['1-K6eoR6fefr-Yf_2-LvC8bfaApAnJkyq', '1NZwCd9m9wANzvrSf_Fp67KIwnMgZHeAB'];
var REQ_MAX_BYTES = 25 * 1024 * 1024;

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function idOk_(x) { return typeof x === 'string' && /^[A-Za-z0-9_-]{10,80}$/.test(x); }

// ¿el archivo o carpeta está dentro de la carpeta Requerimientos?
function dentro_(id) {
  if (REQ_RAICES.indexOf(id) >= 0) return true;
  var item;
  try { item = DriveApp.getFolderById(id); } catch (e) { try { item = DriveApp.getFileById(id); } catch (e2) { return false; } }
  for (var n = 0; n < 8; n++) {
    var it = item.getParents();
    if (!it.hasNext()) return false;
    item = it.next();
    if (REQ_RAICES.indexOf(item.getId()) >= 0) return true;
  }
  return false;
}

function doPost(e) {
  try {
    var tok = PropertiesService.getScriptProperties().getProperty('REQ_TOKEN');
    var b = JSON.parse(e.postData.contents);
    if (!tok || b.token !== tok) return json_({ ok: false, error: 'No autorizado' });
    if (b.accion === 'listar') {
      if (!idOk_(b.carpeta) || !dentro_(b.carpeta)) return json_({ ok: false, error: 'Carpeta fuera de Requerimientos' });
      var out = [], it = DriveApp.getFolderById(b.carpeta).getFiles();
      while (it.hasNext()) { var f = it.next(); out.push({ id: f.getId(), nombre: f.getName(), mime: f.getMimeType(), tamano: f.getSize(), fecha: f.getLastUpdated().toISOString() }); }
      out.sort(function (a, c) { return a.nombre < c.nombre ? -1 : 1; });
      return json_({ ok: true, archivos: out });
    }
    if (b.accion === 'descargar') {
      if (!idOk_(b.id) || !dentro_(b.id)) return json_({ ok: false, error: 'Archivo fuera de Requerimientos' });
      var f2 = DriveApp.getFileById(b.id);
      if (f2.getSize() > REQ_MAX_BYTES) return json_({ ok: false, error: 'El archivo supera los 25 MB' });
      return json_({ ok: true, nombre: f2.getName(), mime: f2.getMimeType(), b64: Utilities.base64Encode(f2.getBlob().getBytes()) });
    }
    if (b.accion === 'subir') {
      if (!idOk_(b.carpeta) || !dentro_(b.carpeta)) return json_({ ok: false, error: 'Carpeta fuera de Requerimientos' });
      var nombre = String(b.nombre || 'respuesta').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
      var bytes = Utilities.base64Decode(b.b64 || '');
      if (!bytes.length || bytes.length > REQ_MAX_BYTES) return json_({ ok: false, error: 'Archivo vacío o de más de 25 MB' });
      var nf = DriveApp.getFolderById(b.carpeta).createFile(Utilities.newBlob(bytes, b.mime || 'application/octet-stream', nombre));
      return json_({ ok: true, id: nf.getId(), nombre: nf.getName() });
    }
    return json_({ ok: false, error: 'Acción desconocida' });
  } catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
}

// Prueba manual: ejecutar desde el editor para ver que ve la carpeta Requerimientos.
function probarRequerimientos() {
  var it = DriveApp.getFolderById(REQ_RAICES[0]).getFolders(), n = 0;
  while (it.hasNext()) { it.next(); n++; }
  Logger.log('Subcarpetas en Requerimientos: ' + n + ' · dentro de la raíz: ' + dentro_(REQ_RAICES[1]));
}
