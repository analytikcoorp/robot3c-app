/**
 * Comex - Entrega de archivos (cuenta corporate@brandingcomex.com, la misma del proyecto comex_drive_archivos)
 * Es una "aplicación web": la función de Supabase drive-descargar le pide un archivo por su ID y recibe los bytes.
 * Así los usuarios ven y bajan los documentos desde Comex sin tener acceso al Drive.
 *
 * CONFIGURACIÓN (una sola vez):
 *   1) Propiedades del script:
 *        DESCARGA_TOKEN = (token de la tabla secretos_integracion, nombre 'drive_descarga'; se copia desde Supabase > Table Editor)
 *        CARPETA_RAIZ   = la misma que ya usa comex_drive_archivos (solo se entregan archivos que estén dentro de esa carpeta)
 *   2) Implementar > Nueva implementación > tipo "Aplicación web":
 *        Ejecutar como: yo (corporate@brandingcomex.com)  ·  Quién tiene acceso: Cualquier persona
 *      (el acceso queda protegido por el token: sin él no entrega nada)
 *   3) Copiar la URL que termina en /exec y pasarla para cargarla en secretos_integracion ('drive_descarga_url').
 *   4) Aceptar los permisos de Drive la primera vez (ejecutar probarDescarga una vez desde el editor).
 */
var DESCARGA_MAX_BYTES = 25 * 1024 * 1024;   // más que esto no entra en una respuesta del web app

function salida_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function dentroDeRaiz_(archivo, raiz) {
  var cola = [archivo], vistos = 0;
  while (cola.length && vistos < 300) {
    var x = cola.shift(); vistos++;
    var ps = x.getParents();
    while (ps.hasNext()) { var p = ps.next(); if (p.getId() === raiz) return true; cola.push(p); }
  }
  return false;
}

function doPost(e) {
  try {
    var props = PropertiesService.getScriptProperties(), esperado = props.getProperty('DESCARGA_TOKEN'), raiz = props.getProperty('CARPETA_RAIZ');
    var b = JSON.parse(e.postData.contents);
    if (!esperado || !b || b.token !== esperado) return salida_({ ok: false, error: 'No autorizado' });
    if (!raiz) return salida_({ ok: false, error: 'Falta CARPETA_RAIZ en el script' });
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(String(b.id || ''))) return salida_({ ok: false, error: 'ID inválido' });
    var f = DriveApp.getFileById(b.id);
    if (!dentroDeRaiz_(f, raiz)) return salida_({ ok: false, error: 'El archivo no está en la carpeta de operaciones' });
    if (f.getSize() > DESCARGA_MAX_BYTES) return salida_({ ok: false, error: 'El archivo pesa más de 25 MB: pedíselo a un administrador' });
    var blob = f.getBlob();
    return salida_({ ok: true, nombre: f.getName(), mime: blob.getContentType(), b64: Utilities.base64Encode(blob.getBytes()) });
  } catch (err) { return salida_({ ok: false, error: 'No se pudo leer el archivo' }); }
}

/** Prueba desde el editor: arma el pedido con el primer archivo de la carpeta raíz y muestra el tamaño. */
function probarDescarga() {
  var raiz = PropertiesService.getScriptProperties().getProperty('CARPETA_RAIZ');
  if (!raiz) throw new Error('Falta CARPETA_RAIZ');
  var it = DriveApp.getFolderById(raiz).getFolders(), n = 0;
  while (it.hasNext() && n < 1) { var c = it.next(), fs = c.getFiles(); if (fs.hasNext()) { var f = fs.next(); Logger.log('OK: ' + f.getName() + ' · ' + f.getSize() + ' bytes · dentro de la raíz: ' + dentroDeRaiz_(f, raiz)); n++; } }
  if (!n) Logger.log('No encontré archivos de prueba en las subcarpetas de la raíz.');
}
