/**
 * Comex · DDJJ al BCRA (carpeta "Transferencias") — archivos en Drive.
 * Web app que corre con la cuenta corporate@brandingcomex.com ("Ejecutar como yo" / acceso "Cualquier persona").
 * Solo la función de Supabase "ddjj-bcra" la llama, con un token propio (propiedad DDJJ_TOKEN).
 * Acciones: listar (archivos de la carpeta Transferencias), descargar (un archivo de esa carpeta).
 * Solo lectura. Solo entrega archivos que estén directamente dentro de la carpeta Transferencias.
 *
 * Propiedades (Configuración del proyecto > Propiedades de la secuencia de comandos):
 *   DDJJ_TOKEN = valor de secretos_integracion.nombre = 'ddjj_bcra' (se copia desde Supabase)
 */
var DDJJ_CARPETA = '1R4xnlAKES-bF2AKzvIlKF7uKfq4f6KCN';   // Transferencias
var DDJJ_MAX_BYTES = 25 * 1024 * 1024;

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function idOk_(x) { return typeof x === 'string' && /^[A-Za-z0-9_-]{10,80}$/.test(x); }
function enCarpeta_(f) { var ps = f.getParents(); while (ps.hasNext()) { if (ps.next().getId() === DDJJ_CARPETA) return true; } return false; }

function doPost(e) {
  try {
    var tok = PropertiesService.getScriptProperties().getProperty('DDJJ_TOKEN');
    var b = JSON.parse(e.postData.contents);
    if (!tok || b.token !== tok) return json_({ ok: false, error: 'No autorizado' });
    if (b.accion === 'listar') {
      var out = [], it = DriveApp.getFolderById(DDJJ_CARPETA).getFiles();
      while (it.hasNext()) { var f = it.next(); out.push({ id: f.getId(), nombre: f.getName(), mime: f.getMimeType(), tamano: f.getSize(), fecha: f.getLastUpdated().toISOString() }); }
      return json_({ ok: true, archivos: out });
    }
    if (b.accion === 'descargar') {
      if (!idOk_(b.id)) return json_({ ok: false, error: 'Archivo inválido' });
      var f2; try { f2 = DriveApp.getFileById(b.id); } catch (x) { return json_({ ok: false, error: 'Archivo no encontrado' }); }
      if (!enCarpeta_(f2)) return json_({ ok: false, error: 'El archivo no está en Transferencias' });
      if (f2.getSize() > DDJJ_MAX_BYTES) return json_({ ok: false, error: 'El archivo supera los 25 MB' });
      return json_({ ok: true, nombre: f2.getName(), mime: f2.getMimeType(), b64: Utilities.base64Encode(f2.getBlob().getBytes()) });
    }
    return json_({ ok: false, error: 'Acción desconocida' });
  } catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
}

// Prueba manual: ejecutar desde el editor para ver que ve la carpeta.
function probarDdjj() {
  var it = DriveApp.getFolderById(DDJJ_CARPETA).getFiles(), n = 0;
  while (it.hasNext()) { it.next(); n++; }
  Logger.log('Archivos en Transferencias: ' + n);
}
