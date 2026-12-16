/**
 * Robot 3C · módulo Caja Chica (pesos) y Cheques de terceros.
 * Reemplaza la planilla de caja diaria y la hoja "Cheques de terceros" del Excel.
 * Habla directo con Supabase (tablas cc_*), con la sesión que abre IMP al entrar con Google.
 * Los permisos los decide la base (tabla cc_permisos + RLS): en el navegador solo va la clave publicable.
 */
var CC = (function () {
  var C = { ok: false, perm: {}, sol: 'caja', vista: 'dias', mes: null, dia: null, conceptos: [], destinos: [],
            movs: [], rend: [], saldos: [], base: 0, cheques: [], cuentas: [], opers: [], sel: {}, filtro: 'cartera', q: '', abiertos: {} };
  var LOCALES = ['Olmos', 'Jockey', 'Nuevo', 'Urban', 'Urban 2', '9 de julio'];
  var TACHO_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>';
  function tachoBtn(onclick, titulo, estilo) { return '<button type="button" title="' + titulo + '" aria-label="' + titulo + '" style="background:none;border:0;padding:6px;line-height:0;cursor:pointer;color:#e5484d;' + (estilo || '') + '" onclick="' + onclick + '">' + TACHO_SVG + '</button>'; }
  var CRUZ = '<button class="chip" style="margin-left:auto;padding:2px 11px;font-size:16px;text-transform:none" title="Cerrar" onclick="cerrarHoja()">✕</button>';

  function activo() { return !!(window.IMP && IMP.token && window.CONFIG && CONFIG.supabase_url); }
  function rest(ruta, op) {
    op = op || {};
    return IMP.token().then(function (tok) {
      var h = { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
      if (op.prefer) h.Prefer = op.prefer;
      return fetch(CONFIG.supabase_url + '/rest/v1/' + ruta,
                   { method: op.metodo || 'GET', headers: h, body: op.cuerpo ? JSON.stringify(op.cuerpo) : undefined });
    }).then(function (r) {
      if (r.status === 204) return null;
      return r.text().then(function (t) {
        var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = null; }
        if (!r.ok) throw new Error((d && (d.message || d.hint)) || 'Error de la base');
        return d;
      });
    });
  }

  // ------------------------------------------------------------ utilidades
  function fmt(n) { return Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmt0(n) { return Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 }); }
  function hoyIso() { var d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function sumaDias(iso, n) { var d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
  function dsem(iso) { return new Date(iso + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', ''); }
  function corto(iso) { return iso ? deIso(iso).slice(0, 5) : '—'; }
  function nombreMes(m) {
    var p = m.split('-'); var s = new Date(Number(p[0]), Number(p[1]) - 1, 1).toLocaleDateString('es-AR', { month: 'long', year: 'numeric' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function mesMas(m, n) { var p = m.split('-'); var d = new Date(Number(p[0]), Number(p[1]) - 1 + n, 1); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2); }
  function limitesMes(m) { return [m + '-01', sumaDias(mesMas(m, 1) + '-01', -1)]; }
  function dato(id, tit, val, tipo, extra) { return '<div class="sub">' + tit + '</div><input id="' + id + '" type="' + (tipo || 'text') + '" value="' + esc(val == null ? '' : val) + '" style="width:100%"' + (extra || '') + '>'; }
  function vv(id) { return ($(id).value || '').trim(); }
  function num(id) { var v = vv(id).replace(',', '.'); return v === '' ? 0 : Number(v); }
  function abrirHoja(html, completa) {
    $('hoja').innerHTML = html; $('hoja').className = 'hoja' + (completa ? ' completa' : '');
    $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta' + (completa ? ' completa' : ''); });
  }
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }

  // ------------------------------------------------------------ ingreso
  /** Muestra la opción del menú solo si la base le dio un rol a esta persona. */
  function iniciar() {
    if (!activo()) return;
    IMP.token().then(function () {
      return rest('cc_permisos?select=rol&user_id=eq.' + IMP.uid());
    }).then(function (p) {
      if (!p || !p.length) throw new Error('sin_permiso');
      C.perm = { admin: p[0].rol === 'admin', cargar: p[0].rol !== 'lectura' };
      C.ok = true; $('tCaja').hidden = false;
    }).catch(function () { C.ok = false; var b = $('tCaja'); if (b) b.hidden = true; });
  }
  function salir() { C.ok = false; var b = $('tCaja'); if (b) b.hidden = true; }

  function abrir(sol) {
    if (sol) C.sol = sol;
    if (!C.mes) C.mes = hoyIso().slice(0, 7);
    var s = $('vCaja'); s.innerHTML = '<div class="vacio">Cargando…</div>';
    var carga = C.conceptos.length ? Promise.resolve() : Promise.all([
      rest('cc_conceptos?select=codigo,nombre,activo&order=codigo'), rest('cc_destinos?select=codigo,nombre,es_banco&order=codigo')
    ]).then(function (r) { C.conceptos = r[0]; C.destinos = r[1]; });
    carga.then(function () { return C.sol === 'cheq' ? cargarCheques() : cargarMes(); }).then(pintar)
      .catch(function (e) { s.innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion' ? 'Cerrá sesión y volvé a entrar para conectar la caja.' : e.message) + '</div>'; });
  }
  function solapas() {
    var t = [['caja', 'Caja chica'], ['cheq', 'Cheques de terceros']];
    return '<div style="display:flex;gap:6px;margin:0 0 10px;overflow-x:auto">' + t.map(function (k) {
      return '<button class="chip' + (k[0] === C.sol ? ' act' : '') + '" style="padding:6px 14px;font-size:14px;text-transform:none;white-space:nowrap" onclick="CC.solapa(\'' + k[0] + '\')">' + k[1] + '</button>'; }).join('') + '</div>';
  }
  function solapa(k) { C.sol = k; C.dia = null; abrir(k); }
  function pintar() { if (C.sol === 'cheq') pintarCheques(); else if (C.dia) pintarDia(); else pintarMes(); }

  // ------------------------------------------------------------ caja chica: datos
  function cargarMes() {
    var l = limitesMes(C.mes), f = 'fecha=gte.' + l[0] + '&fecha=lte.' + l[1];
    return Promise.all([
      rest('cc_movimientos?select=id,fecha,orden,concepto,detalle,debe,haber&' + f + '&order=fecha,orden'),
      rest('cc_rendiciones?select=id,fecha,local,efectivo,tarjeta,dolares,cheque_regalo,ventas&' + f + '&order=fecha'),
      rest('cc_saldos_diarios?select=fecha,cajas,debe,haber,saldo_inicial,saldo_final&' + f + '&order=fecha'),
      rest('cc_saldos_diarios?select=saldo_final&fecha=lt.' + l[0] + '&order=fecha.desc&limit=1'),
      rest('cc_config?select=valor&clave=eq.saldo_inicial')
    ]).then(function (r) {
      C.movs = r[0]; C.rend = r[1]; C.saldos = r[2];
      C.base = r[3] && r[3].length ? Number(r[3][0].saldo_final) : Number((r[4][0] || {}).valor || 0);
    });
  }
  function nomConcepto(cod) {
    if (cod == null) return '';
    var c = C.conceptos.filter(function (x) { return x.codigo === cod; })[0]; return c ? c.nombre : String(cod);
  }
  function diasConDatos() {
    var s = {}; C.saldos.forEach(function (x) { s[x.fecha] = x; });
    return Object.keys(s).sort().map(function (k) { return s[k]; });
  }

  // ------------------------------------------------------------ caja chica: mes
  function pintarMes() {
    var s = $('vCaja'), dias = diasConDatos(), ing = 0, egr = 0;
    dias.forEach(function (d) { ing += Number(d.cajas) + Number(d.debe); egr += Number(d.haber); });
    var fin = dias.length ? Number(dias[dias.length - 1].saldo_final) : C.base;
    var h = solapas() +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><button class="chip" onclick="CC.mesIr(-1)">◀</button>' +
      '<div style="flex:1;text-align:center;font-weight:700">' + esc(nombreMes(C.mes)) + '</div><button class="chip" onclick="CC.mesIr(1)">▶</button></div>' +
      '<div class="pedido"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;font-size:14px">' +
      kpi('Saldo inicial', C.base) + kpi('Saldo final', fin, true) + kpi('Ingresos', ing) + kpi('Egresos', egr) + '</div></div>' +
      '<div style="display:flex;gap:6px;margin:10px 0">' + [['dias', 'Días'], ['conc', 'Por concepto'], ['loc', 'Por local']].map(function (k) {
        return '<button class="chip' + (k[0] === C.vista ? ' act' : '') + '" style="text-transform:none" onclick="CC.vistaMes(\'' + k[0] + '\')">' + k[1] + '</button>'; }).join('') + '</div>';
    if (C.vista === 'conc') h += porConcepto(); else if (C.vista === 'loc') h += porLocal(); else h += listaDias(dias);
    s.innerHTML = h;
  }
  function kpi(t, v, fuerte) { return '<div><div class="ped-sub" style="margin:0">' + t + '</div><div style="font-weight:' + (fuerte ? 800 : 600) + ';font-size:' + (fuerte ? 18 : 15) + 'px' + (Number(v) < 0 ? ';color:#e5484d' : '') + '">$ ' + fmt(v) + '</div></div>'; }
  function listaDias(dias) {
    var h = C.perm.cargar ? '<div class="acciones" style="margin:0 0 10px"><button class="btn" onclick="CC.nuevoDia()">＋ Cargar día</button></div>' : '';
    if (!dias.length) return h + '<div class="vacio">No hay días cargados en este mes.</div>';
    return h + dias.slice().reverse().map(function (d) {
      var n = C.movs.filter(function (m) { return m.fecha === d.fecha; }).length;
      return '<div class="pedido" style="cursor:pointer" onclick="CC.verDia(\'' + d.fecha + '\')"><div class="ped-top"><span class="ped-nom">' + esc(dsem(d.fecha)) + ' ' + corto(d.fecha) + '</span>' +
        '<span style="margin-left:auto;font-weight:700;' + (Number(d.saldo_final) < 0 ? 'color:#e5484d' : '') + '">$ ' + fmt0(d.saldo_final) + '</span></div>' +
        '<div class="ped-sub">Ventas del ' + corto(sumaDias(d.fecha, -1)) + ' · cajas $ ' + fmt0(d.cajas) + ' · ' + n + ' mov. · egresos $ ' + fmt0(d.haber) + '</div></div>';
    }).join('');
  }
  function porConcepto() {
    var t = {}, sin = 0, ing = 0;
    C.movs.forEach(function (m) {
      if (Number(m.haber) > 0) { if (m.concepto == null) sin += Number(m.haber); else t[m.concepto] = (t[m.concepto] || 0) + Number(m.haber); }
      ing += Number(m.debe);
    });
    var filas = C.conceptos.filter(function (c) { return t[c.codigo]; }).map(function (c) { return [c.codigo + ' · ' + c.nombre, t[c.codigo]]; });
    if (sin) filas.push(['Sin código', sin]);
    var tot = filas.reduce(function (a, f) { return a + f[1]; }, 0);
    return '<div class="pedido"><div class="sub" style="margin-top:0">Egresos por concepto</div>' + (filas.length ? filas.map(function (f) {
      return '<div style="display:flex;gap:8px;padding:5px 0;border-bottom:1px solid var(--line);font-size:14px"><span>' + esc(f[0]) + '</span><span style="margin-left:auto">$ ' + fmt(f[1]) + '</span></div>'; }).join('') +
      '<div style="display:flex;padding-top:8px;font-weight:700"><span>Total egresos</span><span style="margin-left:auto">$ ' + fmt(tot) + '</span></div>' : '<div class="ped-sub">Sin egresos en el mes.</div>') +
      '<div style="display:flex;padding-top:8px;font-size:14px"><span>Otros ingresos (Debe)</span><span style="margin-left:auto">$ ' + fmt(ing) + '</span></div></div>';
  }
  function porLocal() {
    var t = {};
    C.rend.forEach(function (r) {
      var o = t[r.local] || (t[r.local] = { e: 0, t: 0, d: 0, c: 0, v: 0 });
      o.e += Number(r.efectivo); o.t += Number(r.tarjeta); o.d += Number(r.dolares); o.c += Number(r.cheque_regalo); o.v += Number(r.ventas);
    });
    var ks = LOCALES.filter(function (l) { return t[l]; }).concat(Object.keys(t).filter(function (l) { return LOCALES.indexOf(l) < 0; }));
    var tot = { e: 0, t: 0, d: 0, c: 0, v: 0 };
    var fila = function (n, o, neg) { return '<tr' + (neg ? ' style="font-weight:800"' : '') + '><td>' + esc(n) + '</td><td style="text-align:right">' + fmt0(o.e) + '</td><td style="text-align:right">' + fmt0(o.t) + '</td><td style="text-align:right">' + fmt0(o.v) + '</td></tr>'; };
    var cuerpo = ks.map(function (l) { Object.keys(tot).forEach(function (k) { tot[k] += t[l][k]; }); return fila(l, t[l]); }).join('');
    return '<div class="pedido" style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13.5px"><thead><tr class="ped-sub"><th style="text-align:left">Local</th><th style="text-align:right">Efectivo</th><th style="text-align:right">Tarjeta</th><th style="text-align:right">Ventas</th></tr></thead><tbody>' +
      (ks.length ? cuerpo + fila('Total', tot, true) : '<tr><td colspan="4" class="ped-sub">Sin rendiciones en el mes.</td></tr>') + '</tbody></table></div>';
  }
  function mesIr(n) { C.mes = mesMas(C.mes, n); C.dia = null; abrir(); }
  function vistaMes(v) { C.vista = v; pintarMes(); }
  function nuevoDia() {
    var dias = diasConDatos(), ult = dias.length ? dias[dias.length - 1].fecha : null;
    var sug = ult ? sumaDias(ult, 1) : hoyIso();
    abrirHoja('<h2 class="vt">Cargar día' + CRUZ + '</h2>' + dato('ccFecha', 'Fecha de la planilla (la rendición es de las ventas del día anterior)', sug, 'date') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.irDia()">Abrir</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button></div>');
  }
  function irDia() { var f = vv('ccFecha'); if (!f) { toast('Poné la fecha'); return; } cerrarHoja(); C.mes = f.slice(0, 7); verDia(f); }
  function verDia(f) {
    C.dia = f;
    if (f.slice(0, 7) !== C.mes) C.mes = f.slice(0, 7);
    cargarMes().then(pintar).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ caja chica: un día (la planilla)
  function pintarDia() {
    var f = C.dia, s = $('vCaja');
    var movs = C.movs.filter(function (m) { return m.fecha === f; }), rend = C.rend.filter(function (r) { return r.fecha === f; });
    var sd = C.saldos.filter(function (x) { return x.fecha === f; })[0];
    // si el día todavía no tiene datos, el saldo inicial es el último saldo final anterior
    var prev = C.saldos.filter(function (x) { return x.fecha < f; }).pop();
    var ini = sd ? Number(sd.saldo_inicial) : (prev ? Number(prev.saldo_final) : C.base);
    var cajas = rend.reduce(function (a, r) { return a + Number(r.efectivo); }, 0);
    var debe = movs.reduce(function (a, m) { return a + Number(m.debe); }, 0), haber = movs.reduce(function (a, m) { return a + Number(m.haber); }, 0);
    var fin = ini + cajas + debe - haber, run = ini + cajas;
    var fila = function (cod, det, d, h, saldo, click) {
      return '<tr' + (click ? ' style="cursor:pointer" onclick="' + click + '"' : '') + '><td style="padding:6px 4px;color:var(--muted)">' + esc(cod) + '</td><td style="padding:6px 4px">' + esc(det) + '</td>' +
        '<td style="padding:6px 4px;text-align:right;color:var(--ok)">' + (d ? fmt0(d) : '') + '</td><td style="padding:6px 4px;text-align:right;color:#e5484d">' + (h ? fmt0(h) : '') + '</td>' +
        '<td style="padding:6px 4px;text-align:right;font-weight:600">' + (saldo == null ? '' : fmt0(saldo)) + '</td></tr>'; };
    var cuerpo = fila('', 'Saldo', ini, 0, ini) + fila('', 'Cajas (efectivo locales)', cajas, 0, ini + cajas, 'CC.rendicion()') +
      movs.map(function (m) { run += Number(m.debe) - Number(m.haber); return fila(m.concepto == null ? '' : m.concepto, m.detalle, Number(m.debe), Number(m.haber), run, C.perm.cargar ? 'CC.mov(\'' + m.id + '\')' : ''); }).join('');
    var tl = rend.map(function (r) { return '<div style="display:flex;gap:8px;font-size:13.5px;padding:3px 0"><span>' + esc(r.local) + '</span><span class="ped-sub" style="margin:0 0 0 auto">tarj. ' + fmt0(r.tarjeta) + ' · ventas ' + fmt0(r.ventas) + '</span><span style="min-width:80px;text-align:right">' + fmt0(r.efectivo) + '</span></div>'; }).join('');
    s.innerHTML = solapas() +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><button class="chip" onclick="CC.volver()">◀ Mes</button>' +
      '<div style="flex:1;text-align:center;font-weight:700">' + esc(dsem(f)) + ' ' + deIso(f) + '</div></div>' +
      '<div class="ped-sub" style="text-align:center;margin:0 0 8px">Rendición de las ventas del ' + deIso(sumaDias(f, -1)) + '</div>' +
      '<div class="pedido" style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:14px"><thead><tr class="ped-sub"><th style="text-align:left">Cód</th><th style="text-align:left">Detalle</th><th style="text-align:right">Debe</th><th style="text-align:right">Haber</th><th style="text-align:right">Saldo</th></tr></thead><tbody>' + cuerpo +
      '<tr style="font-weight:800;border-top:2px solid var(--line-fuerte)"><td></td><td style="padding:8px 4px">Saldo final</td><td style="text-align:right">' + fmt0(cajas + debe) + '</td><td style="text-align:right">' + fmt0(haber) + '</td><td style="text-align:right;' + (fin < 0 ? 'color:#e5484d' : '') + '">' + fmt0(fin) + '</td></tr></tbody></table></div>' +
      (C.perm.cargar ? '<div class="acciones" style="margin:10px 0"><button class="btn" onclick="CC.mov()">＋ Movimiento</button><button class="btn sec" onclick="CC.rendicion()">Rendición de locales</button></div>' : '') +
      (rend.length ? '<div class="pedido"><div class="sub" style="margin-top:0">Efectivo por local</div>' + tl + '</div>' : '');
  }
  function volver() { C.dia = null; pintarMes(); }
  function refrescarDia() { return cargarMes().then(pintar); }

  function mov(id) {
    var x = C.movs.filter(function (m) { return m.id === id; })[0], nuevo = !x;
    if (nuevo) x = { fecha: C.dia, concepto: null, detalle: '', debe: 0, haber: 0 };
    var esIng = Number(x.debe) > 0, imp = esIng ? x.debe : x.haber;
    abrirHoja('<h2 class="vt">' + (nuevo ? 'Nuevo movimiento' : 'Editar movimiento') + CRUZ + '</h2>' +
      '<div class="sub">Tipo</div><select id="ccTipo" style="width:100%"><option value="haber"' + (esIng ? '' : ' selected') + '>Egreso (Haber)</option><option value="debe"' + (esIng ? ' selected' : '') + '>Ingreso (Debe)</option></select>' +
      '<div class="sub">Concepto</div><select id="ccCon" style="width:100%"><option value="">Sin código</option>' + C.conceptos.map(function (c) { return '<option value="' + c.codigo + '"' + (c.codigo === x.concepto ? ' selected' : '') + '>' + c.codigo + ' · ' + esc(c.nombre) + '</option>'; }).join('') + '</select>' +
      dato('ccDet', 'Detalle', x.detalle) + dato('ccImp', 'Importe ($)', imp ? imp : '', 'number', ' inputmode="decimal" step="0.01"') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.guardarMov(\'' + (nuevo ? '' : id) + '\')">Guardar</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button>' +
      (nuevo ? '' : tachoBtn('CC.borrarMov(\'' + id + '\')', 'Quitar', 'margin-left:auto')) + '</div>');
  }
  function guardarMov(id) {
    var imp = num('ccImp'); if (!(imp > 0)) { toast('Poné el importe'); return; }
    var ing = vv('ccTipo') === 'debe', con = vv('ccCon');
    var cuerpo = { fecha: C.dia, concepto: con === '' ? null : Number(con), detalle: vv('ccDet'), debe: ing ? imp : 0, haber: ing ? 0 : imp, modificado: new Date().toISOString() };
    var p;
    if (id) p = rest('cc_movimientos?id=eq.' + id, { metodo: 'PATCH', cuerpo: cuerpo });
    else {
      cuerpo.orden = C.movs.filter(function (m) { return m.fecha === C.dia; }).reduce(function (a, m) { return Math.max(a, m.orden); }, 0) + 1;
      p = rest('cc_movimientos', { metodo: 'POST', cuerpo: cuerpo });
    }
    p.then(function () { cerrarHoja(); toast('Guardado'); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }
  function borrarMov(id) {
    if (!confirm('¿Sacar este movimiento de la caja?')) return;
    rest('cc_movimientos?id=eq.' + id, { metodo: 'DELETE' }).then(function () { cerrarHoja(); toast('Movimiento sacado'); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }

  function rendicion() {
    if (!C.perm.cargar) return;
    var rend = C.rend.filter(function (r) { return r.fecha === C.dia; });
    var celda = function (l, k, v) { return '<input id="cr_' + LOCALES.indexOf(l) + '_' + k + '" type="number" inputmode="decimal" step="0.01" value="' + (v ? v : '') + '" style="width:100%;min-width:0">'; };
    var filas = LOCALES.map(function (l) {
      var r = rend.filter(function (x) { return x.local === l; })[0] || {};
      return '<div class="pedido" style="margin:6px 0"><div style="font-weight:700;margin-bottom:4px">' + esc(l) + '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px"><div><div class="ped-sub" style="margin:0">Efectivo</div>' + celda(l, 'e', r.efectivo) + '</div><div><div class="ped-sub" style="margin:0">Tarjeta</div>' + celda(l, 't', r.tarjeta) + '</div>' +
        '<div><div class="ped-sub" style="margin:0">Dólares</div>' + celda(l, 'd', r.dolares) + '</div><div><div class="ped-sub" style="margin:0">Cheque regalo</div>' + celda(l, 'c', r.cheque_regalo) + '</div>' +
        '<div style="grid-column:1/3"><div class="ped-sub" style="margin:0">Ventas del día</div>' + celda(l, 'v', r.ventas) + '</div></div></div>';
    }).join('');
    abrirHoja('<h2 class="vt">Rendición de locales' + CRUZ + '</h2><div class="ped-sub" style="margin:0 0 6px">Planilla del ' + deIso(C.dia) + ' · ventas del ' + deIso(sumaDias(C.dia, -1)) + '. Los locales que no abrieron se dejan vacíos.</div>' + filas +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.guardarRend()">Guardar</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button></div>', true);
  }
  function guardarRend() {
    var filas = [], vacias = [];
    LOCALES.forEach(function (l, i) {
      var g = function (k) { var v = ($('cr_' + i + '_' + k).value || '').replace(',', '.'); return v === '' ? 0 : Number(v); };
      var o = { fecha: C.dia, local: l, efectivo: g('e'), tarjeta: g('t'), dolares: g('d'), cheque_regalo: g('c'), ventas: g('v') };
      if (o.efectivo || o.tarjeta || o.dolares || o.cheque_regalo || o.ventas) filas.push(o); else vacias.push(l);
    });
    var p = filas.length ? rest('cc_rendiciones?on_conflict=fecha,local', { metodo: 'POST', cuerpo: filas, prefer: 'resolution=merge-duplicates' }) : Promise.resolve();
    p.then(function () {
      return vacias.length ? rest('cc_rendiciones?fecha=eq.' + C.dia + '&local=in.(' + vacias.map(function (l) { return '"' + l + '"'; }).join(',') + ')', { metodo: 'DELETE' }) : null;
    }).then(function () { cerrarHoja(); toast('Rendición guardada'); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ cheques de terceros
  function cargarCheques() {
    return Promise.all([
      rest('cc_cheques?select=id,fecha_recepcion,firmante,numero,banco,vencimiento,importe,destino,codigo,fecha_entrega,operacion_id&order=vencimiento&limit=5000'),
      rest('cc_cuentas?select=*&order=codigo.asc.nullslast,alias'),
      rest('cc_operaciones?select=*&order=fecha.desc,creado.desc&limit=400')
    ]).then(function (r) {
      C.cheques = r[0]; C.cuentas = r[1]; C.opers = r[2];
      var vivos = {}; r[0].forEach(function (c) { vivos[c.id] = c; });
      Object.keys(C.sel).forEach(function (k) { if (!vivos[k] || !enCartera(vivos[k])) delete C.sel[k]; });
    });
  }
  function enCartera(c) { return !c.destino && !c.fecha_entrega; }
  function dias(c) { return Math.round((new Date(c.vencimiento + 'T12:00:00') - new Date(hoyIso() + 'T12:00:00')) / 86400000); }
  function pintarCheques() {
    var all = C.cheques, car = all.filter(enCartera), hoy = hoyIso();
    var tot = function (a) { return a.reduce(function (s, c) { return s + Number(c.importe); }, 0); };
    var venc = car.filter(function (c) { return c.vencimiento < hoy; }), prox = car.filter(function (c) { return c.vencimiento >= hoy && dias(c) <= 7; });
    var lista = all.filter(function (c) { return C.filtro === 'cartera' ? enCartera(c) : (C.filtro === 'entregados' ? !enCartera(c) : true); });
    var q = norm(C.q); if (q) lista = lista.filter(function (c) { return norm([c.firmante, c.numero, c.banco, c.destino].join(' ')).indexOf(q) >= 0; });
    var h = solapas() + '<div class="pedido"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 14px">' +
      kpi('En cartera (' + car.length + ')', tot(car), true) + kpi('Recibidos (' + all.length + ')', tot(all)) +
      kpi('Vencidos (' + venc.length + ')', tot(venc)) + kpi('Vencen en 7 días (' + prox.length + ')', tot(prox)) + '</div></div>' +
      '<div style="display:flex;gap:6px;margin:10px 0;flex-wrap:wrap">' + [['cartera', 'En cartera'], ['operaciones', 'Operaciones'], ['entregados', 'Entregados'], ['todos', 'Todos']].map(function (k) {
        return '<button class="chip' + (k[0] === C.filtro ? ' act' : '') + '" style="text-transform:none" onclick="CC.filtroCheq(\'' + k[0] + '\')">' + k[1] + '</button>'; }).join('') +
      '<button class="btn sec" style="margin-left:auto;padding:6px 14px" onclick="CC.cuentas()">Empresas y cuentas</button>' +
      (C.perm.cargar ? '<button class="btn" style="padding:6px 14px" onclick="CC.cheque()">＋ Cheque</button>' : '') + '</div>' +
      (C.filtro === 'operaciones' ? '<div id="ccLista">' + listaOpers() + '</div>' :
        '<input id="ccQ" type="search" autocomplete="off" placeholder="Buscar firmante, número, banco o destino…" value="' + esc(C.q) + '" oninput="CC.buscarCheq()" style="width:100%;margin-bottom:10px">' +
        (C.filtro === 'cartera' && C.perm.cargar ? '<div id="ccBarra"></div>' : '') +
        '<div id="ccLista">' + listaCheques(lista) + '</div>');
    $('vCaja').innerHTML = h; barra();
  }
  function listaCheques(lista) {
    if (!lista.length) return '<div class="vacio">No hay cheques.</div>';
    if (C.filtro !== 'cartera') {
      lista = lista.slice().sort(function (a, b) { return String(b.fecha_entrega || b.vencimiento).localeCompare(String(a.fecha_entrega || a.vencimiento)); }).slice(0, 150);
      return lista.map(filaCheque).join('') + (lista.length >= 150 ? '<div class="ped-sub" style="text-align:center">Se muestran los 150 más recientes: usá el buscador para ver otros.</div>' : '');
    }
    var g = {};
    lista.slice().sort(function (x, y) { return x.vencimiento.localeCompare(y.vencimiento); }).forEach(function (c) { (g[c.firmante] = g[c.firmante] || []).push(c); });
    return Object.keys(g).sort(function (a, b) { return g[a][0].vencimiento.localeCompare(g[b][0].vencimiento); }).map(function (k) {
      var a = g[k], t = a.reduce(function (s, c) { return s + Number(c.importe); }, 0), ab = !!C.abiertos[k] || !!C.q;
      return '<div class="pedido"><div class="ped-top" style="cursor:pointer" onclick="CC.abrirFirm(' + esc(JSON.stringify(JSON.stringify(k))) + ')"><span class="ped-nom">' + esc(k || '(sin firmante)') + '</span>' +
        '<span style="margin-left:auto;font-weight:700">$ ' + fmt0(t) + '</span></div>' +
        '<div class="ped-sub">' + a.length + ' cheque' + (a.length > 1 ? 's' : '') + ' · próx. venc. ' + corto(a[0].vencimiento) + ' · último ' + corto(a[a.length - 1].vencimiento) + '</div>' +
        (ab ? '<div style="margin-top:6px">' + a.map(filaCheque).join('') + '</div>' : '') + '</div>';
    }).join('');
  }
  function filaCheque(c) {
    var d = dias(c), st = enCartera(c) ? (d < 0 ? '<span style="color:#e5484d">vencido hace ' + (-d) + ' d</span>' : d === 0 ? '<span style="color:#d98a00">vence hoy</span>' : 'faltan ' + d + ' d')
      : 'entregado a ' + esc(c.destino || '—') + (c.fecha_entrega ? ' · ' + corto(c.fecha_entrega) : '');
    var tilde = enCartera(c) && C.perm.cargar ? '<input type="checkbox" aria-label="Elegir cheque" ' + (C.sel[c.id] ? 'checked ' : '') + 'style="width:22px;height:22px;flex:none;margin:0 10px 0 0;align-self:center" onclick="event.stopPropagation()" onchange="CC.elegir(\'' + c.id + '\',this.checked)">' : '';
    return '<div style="padding:7px 0;border-top:1px solid var(--line);display:flex;align-items:flex-start">' + tilde + '<div style="flex:1;min-width:0;' + (C.perm.cargar ? 'cursor:pointer' : '') + '"' + (C.perm.cargar ? ' onclick="CC.cheque(\'' + c.id + '\')"' : '') + '>' +
      '<div style="display:flex;gap:8px;font-size:14px"><span><b>' + esc(c.numero || 's/n') + '</b> · ' + esc(c.banco || '—') + (C.filtro !== 'cartera' ? ' · ' + esc(c.firmante) : '') + '</span><span style="margin-left:auto;font-weight:600">$ ' + fmt(c.importe) + '</span></div>' +
      '<div class="ped-sub" style="margin:0">Vence ' + deIso(c.vencimiento) + ' · ' + st + '</div></div></div>';
  }
  function abrirFirm(k) { k = JSON.parse(k); C.abiertos[k] = !C.abiertos[k]; pintarCheques(); }
  function filtroCheq(f) { C.filtro = f; pintarCheques(); }
  function buscarCheq() {
    C.q = ($('ccQ').value || ''); var q = norm(C.q);
    var lista = C.cheques.filter(function (c) { return C.filtro === 'cartera' ? enCartera(c) : (C.filtro === 'entregados' ? !enCartera(c) : true); });
    if (q) lista = lista.filter(function (c) { return norm([c.firmante, c.numero, c.banco, c.destino].join(' ')).indexOf(q) >= 0; });
    $('ccLista').innerHTML = listaCheques(lista);
  }
  function cheque(id) {
    var x = C.cheques.filter(function (c) { return c.id === id; })[0], nuevo = !x;
    if (nuevo) x = { fecha_recepcion: hoyIso(), firmante: '', numero: '', banco: '', vencimiento: '', importe: '', destino: '', fecha_entrega: '' };
    var firm = {}; C.cheques.forEach(function (c) { firm[c.firmante] = 1; });
    var dest = {}; C.destinos.forEach(function (d) { dest[d.nombre] = 1; }); C.cheques.forEach(function (c) { if (c.destino) dest[c.destino.toLowerCase()] = 1; });
    abrirHoja('<h2 class="vt">' + (nuevo ? 'Nuevo cheque' : 'Cheque ' + esc(x.numero || '')) + CRUZ + '</h2>' +
      dato('chFr', 'Fecha de recepción', x.fecha_recepcion, 'date') + dato('chFi', 'Firmante', x.firmante, 'text', ' list="chFiL"') +
      '<datalist id="chFiL">' + Object.keys(firm).sort().map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist>' +
      dato('chN', 'Número', x.numero) + dato('chB', 'Banco', x.banco) + dato('chV', 'Vencimiento', x.vencimiento, 'date') +
      dato('chI', 'Importe ($)', x.importe, 'number', ' inputmode="decimal" step="0.01"') +
      '<div class="sub">Destino (donde se entregó o depositó; vacío = en cartera)</div><input id="chD" list="chDL" value="' + esc(x.destino || '') + '" style="width:100%">' +
      '<datalist id="chDL">' + Object.keys(dest).sort().map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist>' +
      dato('chE', 'Fecha de entrega', x.fecha_entrega, 'date') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.guardarCheque(\'' + (nuevo ? '' : id) + '\')">Guardar</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button>' +
      (nuevo ? '' : tachoBtn('CC.borrarCheque(\'' + id + '\')', 'Quitar', 'margin-left:auto')) + '</div>', true);
  }
  function guardarCheque(id) {
    var imp = num('chI'), v = vv('chV'); if (!vv('chFi')) { toast('Poné el firmante'); return; } if (!v) { toast('Poné el vencimiento'); return; } if (!(imp > 0)) { toast('Poné el importe'); return; }
    var dest = vv('chD'), ent = vv('chE'); if (dest && !ent) ent = hoyIso();
    var cuerpo = { fecha_recepcion: vv('chFr') || null, firmante: vv('chFi'), numero: vv('chN') || null, banco: vv('chB') || null, vencimiento: v, importe: imp,
                   destino: dest || null, fecha_entrega: dest || ent ? ent : null, modificado: new Date().toISOString() };
    if (!dest) cuerpo.operacion_id = null;
    var dd = C.destinos.filter(function (d) { return d.nombre === dest.toLowerCase(); })[0]; cuerpo.codigo = dd ? dd.codigo : (dest ? 31 : null);
    (id ? rest('cc_cheques?id=eq.' + id, { metodo: 'PATCH', cuerpo: cuerpo }) : rest('cc_cheques', { metodo: 'POST', cuerpo: cuerpo }))
      .then(function () { cerrarHoja(); toast('Guardado'); return cargarCheques().then(pintar); }).catch(function (e) { toast(e.message || e); });
  }
  function borrarCheque(id) {
    if (!confirm('¿Sacar este cheque? Solo corresponde si se cargó por error.')) return;
    rest('cc_cheques?id=eq.' + id, { metodo: 'DELETE' }).then(function () { cerrarHoja(); toast('Cheque sacado'); return cargarCheques().then(pintar); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ operaciones con cheques (16/12/2026)
  // Igual que el Excel: se tildan cheques de la cartera y se les da un destino concreto —descuento
  // en un banco, depósito o pago a un proveedor—. Cada operación queda registrada con sus cheques
  // (cc_operaciones + cc_cheques.operacion_id) y los cheques salen de la cartera.
  var TIPOS = { descuento: 'Descuento de cheques', deposito: 'Depósito', proveedor: 'Pago a proveedores' };
  function seleccion() { return C.cheques.filter(function (c) { return C.sel[c.id] && enCartera(c); }); }
  function sumaImp(a) { return a.reduce(function (s, c) { return s + Number(c.importe); }, 0); }
  function barra() {
    var b = $('ccBarra'); if (!b) return;
    var s = seleccion();
    b.innerHTML = s.length ? '<div class="pedido" style="position:sticky;top:0;z-index:5;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>' + s.length + ' elegido' + (s.length > 1 ? 's' : '') + ' · $ ' + fmt(sumaImp(s)) + '</b>' +
      '<button class="btn" style="margin-left:auto;padding:6px 14px" onclick="CC.asignar()">Asignar a operación</button>' +
      '<button class="chip" style="text-transform:none" onclick="CC.elegirTodos(false)">Quitar tildes</button></div>'
      : (C.cheques.some(enCartera) ? '<div class="ped-sub" style="margin:0 0 8px">Tildá los cheques que salen de la cartera para asignarlos a un descuento, depósito o pago.</div>' : '');
  }
  function elegir(id, v) { if (v) C.sel[id] = 1; else delete C.sel[id]; barra(); }
  function elegirTodos(v) {
    C.cheques.filter(enCartera).forEach(function (c) { delete C.sel[c.id]; });
    pintarCheques();
  }
  function cuentaDe(id) { return C.cuentas.filter(function (x) { return x.id === id; })[0]; }
  function listaOpers() {
    if (!C.opers.length) return '<div class="vacio">Todavía no hay operaciones. Tildá cheques en la cartera y asignalos.</div>';
    return C.opers.map(function (o) {
      var cu = cuentaDe(o.cuenta_id), donde = o.tipo === 'proveedor' ? (o.proveedor || '—') : (cu ? cu.alias : '—');
      var pdf = o.tipo === 'descuento' && C.perm.cargar ? '<button class="btn" style="padding:6px 12px" onclick="CC.pdfOper(\'' + o.id + '\')">📄 Formulario Macro</button>' : '';
      return '<div class="pedido"><div class="ped-top"><span class="ped-nom">' + esc(TIPOS[o.tipo] || o.tipo) + ' · ' + esc(donde) + '</span><span style="margin-left:auto;font-weight:700">$ ' + fmt(o.total) + '</span></div>' +
        '<div class="ped-sub">' + deIso(o.fecha) + ' · ' + o.cantidad + ' cheque' + (o.cantidad === 1 ? '' : 's') + (o.neto != null ? ' · neto recibido $ ' + fmt(o.neto) : '') + (o.nota ? ' · ' + esc(o.nota) : '') + '</div>' +
        '<div class="acciones" style="margin-top:8px"><button class="btn sec" style="padding:6px 12px" onclick="CC.verOper(\'' + o.id + '\')">Ver cheques</button>' + pdf +
        (C.perm.cargar ? tachoBtn('CC.anularOper(\'' + o.id + '\')', 'Deshacer operación', 'margin-left:auto') : '') + '</div></div>';
    }).join('');
  }
  function verOper(id) {
    var o = C.opers.filter(function (x) { return x.id === id; })[0]; if (!o) return;
    var ch = C.cheques.filter(function (c) { return c.operacion_id === id; }).sort(function (a, b) { return a.vencimiento.localeCompare(b.vencimiento); });
    abrirHoja('<h2 class="vt">' + esc(TIPOS[o.tipo]) + ' · ' + deIso(o.fecha) + CRUZ + '</h2>' +
      (ch.length ? ch.map(function (c) { return '<div style="padding:6px 0;border-top:1px solid var(--line);font-size:14px;display:flex;gap:8px"><span>' + esc(c.firmante) + ' · <b>' + esc(c.numero || 's/n') + '</b> · ' + esc(c.banco || '—') + '</span><span style="margin-left:auto">$ ' + fmt(c.importe) + '</span></div>'; }).join('')
        : '<div class="vacio">Esta operación no tiene cheques enlazados (se cargó antes de este registro).</div>') +
      '<div style="margin-top:10px;text-align:right;font-weight:700">Total $ ' + fmt(o.total) + '</div>', true);
  }
  function asignar() {
    var s = seleccion(); if (!s.length) { toast('Tildá al menos un cheque'); return; }
    var prov = {}; C.opers.forEach(function (o) { if (o.proveedor) prov[o.proveedor] = 1; });
    C.cheques.forEach(function (c) { if (c.destino && (!c.codigo || c.codigo === 31)) prov[c.destino] = 1; });
    abrirHoja('<h2 class="vt">Asignar a una operación' + CRUZ + '</h2>' +
      '<div class="pedido"><b>' + s.length + ' cheque' + (s.length > 1 ? 's' : '') + ' · $ ' + fmt(sumaImp(s)) + '</b><div class="ped-sub" style="margin:4px 0 0">' +
      s.slice(0, 6).map(function (c) { return esc(c.firmante) + ' ' + esc(c.numero || '') + ' ($ ' + fmt0(c.importe) + ')'; }).join(' · ') + (s.length > 6 ? ' · y ' + (s.length - 6) + ' más' : '') + '</div></div>' +
      '<div class="sub">Operación</div><select id="opT" style="width:100%" onchange="CC.tipoOp()">' + Object.keys(TIPOS).map(function (k) { return '<option value="' + k + '">' + TIPOS[k] + '</option>'; }).join('') + '</select>' +
      dato('opF', 'Fecha', hoyIso(), 'date') +
      '<div id="opCu"><div class="sub">Empresa y cuenta</div><select id="opC" style="width:100%">' + C.cuentas.filter(function (x) { return x.activa; }).map(function (x) { return '<option value="' + x.id + '">' + esc(x.alias) + '</option>'; }).join('') + '</select></div>' +
      '<div id="opPr" hidden>' + dato('opP', 'Proveedor', '', 'text', ' list="opPL"') + '<datalist id="opPL">' + Object.keys(prov).sort().map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist></div>' +
      '<div id="opNe">' + dato('opN', 'Neto recibido ($, opcional)', '', 'number', ' inputmode="decimal" step="0.01"') + '</div>' +
      dato('opO', 'Nota (opcional)', '') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.guardarOper()">Asignar</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button></div>', true);
  }
  function tipoOp() {
    var t = $('opT').value;
    $('opCu').hidden = t === 'proveedor'; $('opPr').hidden = t !== 'proveedor'; $('opNe').hidden = t !== 'descuento';
  }
  function guardarOper() {
    var s = seleccion(), t = $('opT').value, f = vv('opF'); if (!s.length) return; if (!f) { toast('Poné la fecha'); return; }
    var cu = t === 'proveedor' ? null : cuentaDe($('opC').value), prov = vv('opP');
    if (t !== 'proveedor' && !cu) { toast('Elegí la cuenta (si falta, cargala en Empresas y cuentas)'); return; }
    if (t === 'proveedor' && !prov) { toast('Poné el proveedor'); return; }
    var neto = num('opN');
    var dd = cu && cu.codigo ? C.destinos.filter(function (d) { return d.codigo === cu.codigo; })[0] : null;
    var destino = t === 'proveedor' ? prov : (dd ? dd.nombre : cu.alias.toLowerCase()) + (t === 'deposito' ? ' deposito' : '');
    var codigo = t === 'proveedor' ? 31 : (cu.codigo || null);
    var cuerpo = { tipo: t, fecha: f, cuenta_id: cu ? cu.id : null, proveedor: t === 'proveedor' ? prov : null, cantidad: s.length, total: sumaImp(s),
                   neto: t === 'descuento' && neto > 0 ? neto : null, nota: vv('opO') || null };
    var ids = s.map(function (c) { return c.id; });
    rest('cc_operaciones', { metodo: 'POST', cuerpo: cuerpo, prefer: 'return=representation' }).then(function (r) {
      var op = Array.isArray(r) ? r[0] : r;
      return rest('cc_cheques?id=in.(' + ids.join(',') + ')', { metodo: 'PATCH', cuerpo: { operacion_id: op.id, destino: destino, codigo: codigo, fecha_entrega: f, modificado: new Date().toISOString() } })
        .catch(function (e) { return rest('cc_operaciones?id=eq.' + op.id, { metodo: 'DELETE' }).then(function () { throw e; }); })
        .then(function () { return op; });
    }).then(function (op) {
      C.sel = {}; cerrarHoja(); toast('Operación registrada'); C.filtro = t === 'descuento' ? 'operaciones' : C.filtro;
      return cargarCheques().then(function () { pintarCheques(); if (t === 'descuento') pdfOper(op.id); });
    }).catch(function (e) { toast(e.message || e); });
  }
  function anularOper(id) {
    if (!confirm('¿Deshacer esta operación? Los cheques vuelven a la cartera.')) return;
    rest('cc_cheques?operacion_id=eq.' + id, { metodo: 'PATCH', cuerpo: { operacion_id: null, destino: null, codigo: null, fecha_entrega: null, modificado: new Date().toISOString() } })
      .then(function () { return rest('cc_operaciones?id=eq.' + id, { metodo: 'DELETE' }); })
      .then(function () { toast('Operación deshecha'); return cargarCheques().then(pintarCheques); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ empresas y cuentas
  function cuentas() {
    abrirHoja('<h2 class="vt">Empresas y cuentas' + CRUZ + '</h2><div class="ped-sub" style="margin:0 0 8px">Los datos de acá completan el formulario del banco en cada descuento.</div>' +
      C.cuentas.map(function (x) {
        var falta = !x.cuit || !x.nro_cuenta || !x.empresa;
        return '<div class="pedido" style="cursor:pointer' + (x.activa ? '' : ';opacity:.5') + '" onclick="CC.cuenta(\'' + x.id + '\')"><div class="ped-top"><span class="ped-nom">' + esc(x.alias) + '</span>' +
          (falta ? '<span style="margin-left:auto;color:#d98a00;font-size:13px">faltan datos</span>' : '') + '</div>' +
          '<div class="ped-sub">' + esc(x.empresa || '—') + ' · CUIT ' + esc(x.cuit || '—') + ' · Cta. ' + esc(x.nro_cuenta || '—') + '</div></div>';
      }).join('') + (C.perm.cargar ? '<div class="acciones" style="margin-top:10px"><button class="btn" onclick="CC.cuenta()">＋ Cuenta</button></div>' : ''), true);
  }
  function cuenta(id) {
    var x = id ? cuentaDe(id) : { alias: '', empresa: '', cuit: '', banco: 'Macro', nro_cuenta: '', sucursal_nro: '', sucursal_nombre: '', email: '', caracter: '', codigo: '', activa: true };
    if (!C.perm.cargar) return;
    abrirHoja('<h2 class="vt">' + (id ? esc(x.alias) : 'Nueva cuenta') + CRUZ + '</h2>' +
      dato('cuA', 'Nombre corto (ej. Macro Texmood 3059)', x.alias) + dato('cuE', 'Razón social', x.empresa) + dato('cuC', 'CUIT', x.cuit, 'text', ' inputmode="numeric" placeholder="30-12345678-9"') +
      dato('cuB', 'Banco', x.banco) + dato('cuN', 'Número de cuenta corriente', x.nro_cuenta, 'text', ' inputmode="numeric"') +
      dato('cuS', 'Sucursal (Nº)', x.sucursal_nro) + dato('cuSn', 'Sucursal (nombre)', x.sucursal_nombre) + dato('cuM', 'Correo electrónico para la liquidación', x.email, 'email') +
      dato('cuK', 'Carácter en que firma (opcional)', x.caracter) +
      '<div class="sub">Destino del Excel (código)</div><select id="cuD" style="width:100%"><option value="">Ninguno</option>' + C.destinos.filter(function (d) { return d.codigo !== 31; }).map(function (d) { return '<option value="' + d.codigo + '"' + (d.codigo === x.codigo ? ' selected' : '') + '>' + d.codigo + ' · ' + esc(d.nombre) + '</option>'; }).join('') + '</select>' +
      '<label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="cuV"' + (x.activa ? ' checked' : '') + ' style="width:20px;height:20px"> Cuenta en uso</label>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.guardarCuenta(\'' + (id || '') + '\')">Guardar</button><button class="btn sec" onclick="CC.cuentas()">Volver</button></div>', true);
  }
  function guardarCuenta(id) {
    if (!vv('cuA')) { toast('Poné un nombre corto'); return; }
    var cuit = vv('cuC'), dg = cuit.replace(/\D/g, '');
    if (cuit && dg.length !== 11) { toast('El CUIT tiene 11 dígitos'); return; }
    if (dg) cuit = dg.slice(0, 2) + '-' + dg.slice(2, 10) + '-' + dg.slice(10);
    var cuerpo = { alias: vv('cuA'), empresa: vv('cuE'), cuit: cuit || null, banco: vv('cuB') || 'Macro', nro_cuenta: vv('cuN').replace(/\s/g, '') || null,
                   sucursal_nro: vv('cuS') || null, sucursal_nombre: vv('cuSn') || null, email: vv('cuM') || null, caracter: vv('cuK') || null,
                   codigo: $('cuD').value ? Number($('cuD').value) : null, activa: $('cuV').checked };
    (id ? rest('cc_cuentas?id=eq.' + id, { metodo: 'PATCH', cuerpo: cuerpo }) : rest('cc_cuentas', { metodo: 'POST', cuerpo: cuerpo }))
      .then(function () { toast('Guardado'); return cargarCheques(); }).then(function () { pintarCheques(); cuentas(); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ formulario de Macro (CR-0967)
  // Se llena en el teléfono con pdf-lib sobre la plantilla en blanco del repo. Hasta 15 cheques van
  // en el cuadro; con más, el formulario manda "Cliente adjunta listado": se completan cantidad y
  // valor nominal total y se agrega al final una hoja con el listado.
  var PDFLIB = 'vendor/pdf-lib.min.js?v=01-00', PLANTILLA = 'vendor/macro-cr0967.pdf?v=01-00', PDF_ULTIMO = null;
  function cargarLib() {
    if (window.PDFLib) return Promise.resolve();
    return new Promise(function (ok, no) {
      var s = document.createElement('script'); s.src = PDFLIB; s.onload = ok; s.onerror = function () { no(new Error('No pude bajar el armado de PDF: revisá la conexión')); };
      document.head.appendChild(s);
    });
  }
  function ascii(t) { return String(t == null ? '' : t).replace(/[^\x20-\x7E -ÿ]/g, '?'); }
  function pdfOper(id) {
    var o = C.opers.filter(function (x) { return x.id === id; })[0]; if (!o) return;
    var cu = cuentaDe(o.cuenta_id), falta = [];
    if (!cu) falta.push('la cuenta'); else { if (!cu.empresa) falta.push('razón social'); if (!cu.cuit) falta.push('CUIT'); if (!cu.nro_cuenta) falta.push('número de cuenta'); }
    var ch = C.cheques.filter(function (c) { return c.operacion_id === id; }).sort(function (a, b) { return a.vencimiento.localeCompare(b.vencimiento); });
    if (falta.length) { toast('Antes de armar el formulario completá en la cuenta: ' + falta.join(', ')); if (cu) cuenta(cu.id); else cuentas(); return; }
    if (!ch.length) { toast('Esta operación no tiene cheques enlazados'); return; }
    toast('Armando el formulario…');
    Promise.all([cargarLib(), fetch(PLANTILLA).then(function (r) { if (!r.ok) throw new Error('No encuentro la plantilla del banco'); return r.arrayBuffer(); })])
      .then(function (r) { return llenarMacro(r[1], o, cu, ch); })
      .then(function (bytes) {
        var nombre = 'Macro descuento ' + cu.alias.replace(/[^A-Za-z0-9 ._-]/g, '') + ' ' + o.fecha + '.pdf';
        PDF_ULTIMO = { bytes: bytes, nombre: nombre };
        abrirHoja('<h2 class="vt">Formulario listo' + CRUZ + '</h2><div class="pedido"><b>' + esc(nombre) + '</b><div class="ped-sub" style="margin:4px 0 0">' + ch.length + ' cheques · $ ' + fmt(o.total) + (ch.length > 15 ? ' · con listado adjunto (más de 15 cheques)' : '') +
          '</div></div><div class="ped-sub">Revisá la firma y el carácter antes de presentarlo: el formulario se firma a mano en la página 2.</div>' +
          '<div class="acciones" style="margin-top:12px"><button class="btn" onclick="CC.mandarPdf(true)">📤 Compartir</button><button class="btn sec" onclick="CC.mandarPdf(false)">⬇ Descargar</button></div>');
      }).catch(function (e) { toast(e.message || e); });
  }
  function llenarMacro(buf, o, cu, ch) {
    var L = window.PDFLib;
    return L.PDFDocument.load(buf).then(function (doc) {
      var f = doc.getForm();
      function t(n, v) { try { f.getTextField(n).setText(ascii(v)); } catch (e) { /* campo ausente: no frena el resto */ } }
      var d = o.fecha.split('-'), fecha = d[2] + '/' + d[1] + '/' + d[0];
      t('1', cu.sucursal_nro); t('2', cu.sucursal_nombre); t('Fecha', fecha); t('Correo electrónico1', cu.email); t('Cuenta Corriente Nro', cu.nro_cuenta); t('cuit', cu.cuit);
      t('3D', cu.caracter); t('4', cu.empresa);
      var total = sumaImp(ch), monto = function (n) { return '$ ' + fmt(n); };
      t('BANCO GIRADOCANTIDAD DE CHEQUES', String(ch.length)); t('VNT', monto(total)); t('monto total', monto(total));
      if (ch.length <= 15) {
        ch.forEach(function (c, i) {
          var n = i + 1;
          t('LIBRADORRow' + n, String(c.firmante).length > 24 ? String(c.firmante).slice(0, 24) : c.firmante); t('BANCO GIRADORow' + n, c.banco); t('CHEQUE NRORow' + n, c.numero);
          t(n === 3 ? '98i' : 'MONTORow' + n, monto(c.importe));
        });
      } else {
        t('MONTO NOMINAL TOTAL', monto(total));
        try { f.getCheckBox('Cliente adjunta listado de Cheques Cedidos').check(); } catch (e) { /* sin casilla */ }
      }
      return doc.embedFont(L.StandardFonts.Helvetica).then(function (fn) {
        return doc.embedFont(L.StandardFonts.HelveticaBold).then(function (fb) {
          f.updateFieldAppearances(fn);
          if (ch.length > 15) {
            var A = 595, H = 842, pag = null, y = 0, porPag = 0;
            var nueva = function () {
              pag = doc.addPage([A, H]); y = H - 60; porPag++;
              pag.drawText('Listado de cheques cedidos', { x: 40, y: y, size: 14, font: fb }); y -= 16;
              pag.drawText(ascii(cu.empresa + ' · CUIT ' + cu.cuit + ' · Cta. Cte. ' + cu.nro_cuenta + ' · ' + fecha), { x: 40, y: y, size: 9, font: fn }); y -= 24;
              [['Librador', 40], ['Banco girado', 250], ['Cheque Nro.', 370], ['Monto', 480]].forEach(function (k) { pag.drawText(k[0], { x: k[1], y: y, size: 9, font: fb }); });
              y -= 6; pag.drawLine({ start: { x: 40, y: y }, end: { x: A - 40, y: y }, thickness: 0.8 }); y -= 14;
            };
            nueva();
            ch.forEach(function (c, i) {
              if (y < 90) nueva();
              var m = fmt(c.importe);
              pag.drawText(ascii((i + 1) + '. ' + String(c.firmante).slice(0, 34)), { x: 40, y: y, size: 9, font: fn });
              pag.drawText(ascii(String(c.banco || '').slice(0, 24)), { x: 250, y: y, size: 9, font: fn });
              pag.drawText(ascii(c.numero || ''), { x: 370, y: y, size: 9, font: fn });
              pag.drawText(m, { x: 535 - fn.widthOfTextAtSize(m, 9), y: y, size: 9, font: fn }); y -= 14;
            });
            y -= 8; pag.drawLine({ start: { x: 40, y: y + 6 }, end: { x: A - 40, y: y + 6 }, thickness: 0.8 });
            var tt = 'Total ' + ch.length + ' cheques   $ ' + fmt(total);
            pag.drawText(tt, { x: 535 - fb.widthOfTextAtSize(tt, 10), y: y - 8, size: 10, font: fb });
          }
          return doc.save();
        });
      });
    });
  }
  function mandarPdf(compartir) {
    if (!PDF_ULTIMO) return;
    var blob = new Blob([PDF_ULTIMO.bytes], { type: 'application/pdf' }), file = null;
    try { file = new File([blob], PDF_ULTIMO.nombre, { type: 'application/pdf' }); } catch (e) { /* navegador viejo */ }
    if (compartir && file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: PDF_ULTIMO.nombre }).catch(function () { /* canceló */ });
      return;
    }
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = PDF_ULTIMO.nombre; a.rel = 'noopener'; document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  return { iniciar: iniciar, salir: salir, abrir: abrir, solapa: solapa, mesIr: mesIr, vistaMes: vistaMes, nuevoDia: nuevoDia, irDia: irDia, verDia: verDia, volver: volver,
           mov: mov, guardarMov: guardarMov, borrarMov: borrarMov, rendicion: rendicion, guardarRend: guardarRend,
           filtroCheq: filtroCheq, buscarCheq: buscarCheq, abrirFirm: abrirFirm, cheque: cheque, guardarCheque: guardarCheque, borrarCheque: borrarCheque,
           elegir: elegir, elegirTodos: elegirTodos, asignar: asignar, tipoOp: tipoOp, guardarOper: guardarOper, anularOper: anularOper, verOper: verOper,
           cuentas: cuentas, cuenta: cuenta, guardarCuenta: guardarCuenta, pdfOper: pdfOper, mandarPdf: mandarPdf };
})();
