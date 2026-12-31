/**
 * Robot 3C · módulo Caja Chica (pesos) y Cheques de terceros.
 * Reemplaza la planilla de caja diaria y la hoja "Cheques de terceros" del Excel.
 * Habla directo con Supabase (tablas cc_*), con la sesión que abre IMP al entrar con Google.
 * Los permisos los decide la base (tabla cc_permisos + RLS): en el navegador solo va la clave publicable.
 */
var CC = (function () {
  var C = { ok: false, perm: {}, permG: null, cajas: [], caja: null, niv: {}, sol: 'caja', vista: 'dias', mes: null, dia: null, conceptos: [], destinos: [], personas: [], memP: {}, abMov: {},
            movs: [], rend: [], saldos: [], base: 0, cheques: [], cuentas: [], opers: [], sel: {}, filtro: 'cartera', q: '', abiertos: {} };
  var IC = {
    abajo: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    arriba: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
    calendario: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M16 3v4M8 3v4M4 11h16"/></svg>',
    lapiz: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M13.5 6.5l3 3"/></svg>' };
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
      return Promise.all([rest('cc_permisos?select=rol&user_id=eq.' + IMP.uid()),
        rest('cc_cajas?select=id,codigo,nombre,saldo_inicial,fecha_inicial,recibe_rendiciones&activo=eq.true&order=orden'),
        rest('cc_caja_permisos?select=caja_id,nivel,puede_eliminar&user_id=eq.' + IMP.uid())]);
    }).then(function (r) {
      var p = r[0] || [];
      C.cajas = r[1] || []; C.niv = {}; C.pel = {}; (r[2] || []).forEach(function (x) { C.niv[x.caja_id] = x.nivel; C.pel[x.caja_id] = !!x.puede_eliminar; });
      if (!p.length && !C.cajas.length) throw new Error('sin_permiso');
      C.permG = p.length ? { admin: p[0].rol === 'admin', cargar: p[0].rol !== 'lectura' } : null;
      C.caja = null;
      C.ok = true; $('tCaja').hidden = false;
    }).catch(function () { C.ok = false; var b = $('tCaja'); if (b) b.hidden = true; });
  }
  /** Permisos de lo que se está mirando: cada caja tiene los suyos; los cheques usan el rol general. */
  function aplicarPerm() {
    var adm = !!(C.permG && C.permG.admin);
    if (C.sol === 'cheq') { C.perm = C.permG || { admin: false, cargar: false }; return; }
    var n = C.caja ? (adm ? 'modificar' : C.niv[C.caja.id]) : null;
    C.perm = { admin: adm, cargar: n === 'modificar', nivel: n, eliminar: !!C.caja && (adm || (!C.caja.recibe_rendiciones && n === 'modificar' && !!(C.pel && C.pel[C.caja.id]))) };
  }
  function salir() { C.ok = false; C.conceptos = []; C.caja = null; C.cajas = []; C.mem = null; C.permG = null; var b = $('tCaja'); if (b) b.hidden = true; }

  function abrir(sol) {
    if (sol) C.sol = sol;
    if (C.sol === 'cheq' && !C.permG) C.sol = 'caja';
    if (C.sol === 'caja' && !C.cajas.length) C.sol = 'cheq';
    if (C.sol === 'caja') { if (!C.caja || !C.cajas.some(function (x) { return x.id === C.caja.id; })) C.caja = C.cajas[0]; else C.caja = C.cajas.filter(function (x) { return x.id === C.caja.id; })[0]; }
    aplicarPerm();
    if (!C.mes) C.mes = hoyIso().slice(0, 7);
    var s = $('vCaja'); s.innerHTML = '<div class="vacio">Cargando…</div>';
    // las listas se vuelven a leer cada vez que se abre la pantalla (si no, no se ven los conceptos y personas cargados desde otro lado)
    var carga = Promise.all([
      rest('cc_conceptos?select=codigo,nombre,activo,grupo,tipo,traspaso_desde,traspaso_hasta,tipo_persona,signo&order=codigo'), rest('cc_destinos?select=codigo,nombre,es_banco&order=codigo'),
      rest('cc_personas?select=id,nombre,tipo&activo=eq.true&order=nombre')
    ]).then(function (r) { C.conceptos = r[0]; C.destinos = r[1]; C.personas = r[2]; });
    carga.then(function () { return C.sol === 'cheq' ? cargarCheques() : cargarMes(); }).then(pintar)
      .catch(function (e) { s.innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion' ? 'Cerrá sesión y volvé a entrar para conectar la caja.' : e.message) + '</div>'; });
  }
  function solapas() {
    var enCaja = C.sol !== 'cheq';
    var ops = (enCaja ? '' : '<option value="" selected disabled>Cajas</option>') + C.cajas.map(function (c) {
      return '<option value="' + esc(c.codigo) + '"' + (enCaja && C.caja && C.caja.codigo === c.codigo ? ' selected' : '') + '>' + esc(c.nombre) + '</option>'; }).join('') +
      '';
    var h = '<div style="display:flex;gap:6px;margin:0 0 10px;align-items:center">';
    if (C.cajas.length) h += '<div class="chip' + (enCaja ? ' act' : '') + '" style="position:relative;padding:0;font-size:14px;text-transform:none;flex:1;min-width:0;max-width:240px">' +
      '<select aria-label="Elegir caja" onchange="CC.elegirCaja(this.value)" style="-webkit-appearance:none;appearance:none;width:100%;border:0;background:transparent;color:inherit;font:inherit;font-weight:inherit;padding:8px 32px 8px 16px;height:auto;box-shadow:none;text-overflow:ellipsis">' + ops + '</select>' +
      '<span style="position:absolute;right:10px;top:50%;transform:translateY(-50%);pointer-events:none;line-height:0">' + IC.abajo + '</span></div>';
    if (C.permG) h += '<button class="chip' + (!enCaja ? ' act' : '') + '" style="padding:8px 16px;font-size:14px;text-transform:none;white-space:nowrap" onclick="CC.solapa(\'cheq\')">Cheques de terceros</button>';
    return h + '</div>';
  }
  function btnEliminar() { return !C.perm.eliminar ? '' : '<button type="button" class="btn sec" aria-label="Eliminar esta caja" title="Eliminar esta caja" onclick="CC.eliminarCaja(\'' + C.caja.id + '\')" style="flex:none;width:44px;height:40px;padding:0;display:inline-flex;align-items:center;justify-content:center;color:#e5484d"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button>'; }
  function elegirCaja(cod) {
    solapa('c:' + cod);
  }
  function solapa(k) {
    if (k.indexOf('c:') === 0) { C.sol = 'caja'; C.caja = C.cajas.filter(function (c) { return 'c:' + c.codigo === k; })[0] || C.caja; }
    else C.sol = k;
    C.dia = null; C.mem = null; abrir();
  }
  function pintar() { if (C.sol === 'cheq') pintarCheques(); else if (C.dia) pintarDia(); else pintarMes(); }

  // ------------------------------------------------------------ caja chica: datos
  function cargarMes() {
    var l = limitesMes(C.mes), f = 'fecha=gte.' + l[0] + '&fecha=lte.' + l[1], fc = '&caja_id=eq.' + C.caja.id;
    return Promise.all([
      rest('cc_movimientos?select=id,fecha,orden,concepto,persona_id,detalle,debe,haber,traspaso_id&' + f + fc + '&order=fecha,orden'),
      C.caja.recibe_rendiciones ? rest('cc_rendiciones?select=id,fecha,local,efectivo,tarjeta,dolares,cheque_regalo,ventas,aceptado&' + f + '&order=fecha') : Promise.resolve([]),
      rest('cc_saldos_diarios?select=fecha,cajas,debe,haber,saldo_inicial,saldo_final&' + f + fc + '&order=fecha'),
      rest('cc_saldos_diarios?select=saldo_final&fecha=lt.' + l[0] + fc + '&order=fecha.desc&limit=1'),
      rest('cc_arqueos?select=id,fecha,contado,saldo_sistema,diferencia,observacion,creado&caja_id=eq.' + C.caja.id + '&order=fecha.desc,creado.desc&limit=8').catch(function () { return []; })
    ]).then(function (r) {
      C.arqL = r[4] || [];
      C.movs = r[0]; C.rend = r[1]; C.saldos = r[2];
      C.base = r[3] && r[3].length ? Number(r[3][0].saldo_final) : Number(C.caja.saldo_inicial || 0);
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
  function kpi(t, v, fuerte) { return '<div><div class="ped-sub" style="margin:0">' + t + '</div><div style="font-weight:' + (fuerte ? 800 : 600) + ';font-size:' + (fuerte ? 18 : 15) + 'px' + (Number(v) < 0 ? ';color:#e5484d' : '') + '">$ ' + fmt(v) + '</div></div>'; }
  function fmtM(n) { var v = Number(n || 0), a = Math.abs(v); return (a >= 1e6 ? (v / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 }) + ' M' : fmt0(v)); }
  function pintarMes() {
    var s = $('vCaja'), dias = diasConDatos(), ing = 0, egr = 0;
    dias.forEach(function (d) { ing += Number(d.cajas) + Number(d.debe); egr += Number(d.haber); });
    var fin = dias.length ? Number(dias[dias.length - 1].saldo_final) : C.base;
    var pct = egr > 0 ? Math.max(0, Math.min(100, Math.round(ing / egr * 100))) : 100;
    var h = solapas() +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><button class="chip" onclick="CC.mesIr(-1)">◀</button>' +
      '<div style="flex:1;text-align:center;font-weight:700">' + esc(nombreMes(C.mes)) + '</div><button class="chip" onclick="CC.mesIr(1)">▶</button></div>' +
      '<div class="pedido"><div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px">' +
      '<div><div class="ped-sub" style="margin:0">Saldo final</div><div style="font-weight:800;font-size:22px' + (fin < 0 ? ';color:#e5484d' : '') + '">$ ' + fmt0(fin) + '</div></div>' +
      '<div class="ped-sub" style="margin:0;text-align:right">Inicio $ ' + fmt0(C.base) + '</div></div>' +
      '<div style="height:6px;border-radius:3px;background:#e5484d;margin:10px 0 6px;overflow:hidden" role="img" aria-label="Ingresos contra egresos del mes"><div style="width:' + pct + '%;height:100%;background:var(--ok,#30a46c)"></div></div>' +
      '<div style="display:flex;justify-content:space-between;font-size:13px"><span style="color:var(--ok,#30a46c)">Ingresos $ ' + fmtM(ing) + '</span><span style="color:#e5484d">Egresos $ ' + fmtM(egr) + '</span></div></div>' +
      '<div style="display:flex;gap:6px;align-items:center;margin:10px 0">' + [['dias', 'Días'], ['conc', 'Por concepto']].concat(C.caja.recibe_rendiciones ? [['loc', 'Por local']] : []).map(function (k) {
        return '<button class="chip' + (k[0] === C.vista ? ' act' : '') + '" style="text-transform:none" onclick="CC.vistaMes(\'' + k[0] + '\')">' + k[1] + '</button>'; }).join('') +
      (C.perm.cargar ? '<button class="btn" style="margin-left:auto;padding:6px 12px;font-size:13px" onclick="CC.nuevoDia()">＋ Día</button>' : '') + '</div>';
    if (C.vista === 'loc' && !C.caja.recibe_rendiciones) C.vista = 'dias';
    if (C.vista === 'conc') h += porConcepto(); else if (C.vista === 'loc') h += porLocal(); else h += listaDias(dias);
    s.innerHTML = h;
  }
  function listaDias(dias) {
    if (!dias.length) return '<div class="vacio">No hay días cargados en este mes.</div>';
    var rec = C.caja.recibe_rendiciones, G = 'color:var(--ok,#30a46c)', R = 'color:#e5484d';
    return '<div class="pedido" style="padding:0">' + dias.slice().reverse().map(function (d, i) {
      var n = C.movs.filter(function (m) { return m.fecha === d.fecha; }).length;
      var sin = rec ? C.rend.filter(function (r) { return r.fecha === d.fecha && !r.aceptado && Number(r.efectivo) > 0; }).length : 0;
      var ing = rec ? Number(d.cajas) : Number(d.debe);
      return '<div role="button" tabindex="0" style="display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:pointer;' + (i ? 'border-top:0.5px solid var(--line)' : '') + '" onclick="CC.verDia(\'' + d.fecha + '\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();CC.verDia(\'' + d.fecha + '\')}">' +
        '<div style="width:50px;flex:none"><div style="font-weight:700;font-size:14px">' + corto(d.fecha) + '</div><div class="ped-sub" style="margin:0">' + esc(dsem(d.fecha)) + '</div></div>' +
        '<div style="flex:1;min-width:0"><div style="font-size:13px">' + (rec ? 'Cajas' : 'Ingresos') + ' <span style="' + G + '">' + fmtM(ing) + '</span> · Egresos <span style="' + R + '">' + fmtM(d.haber) + '</span></div>' +
        '<div class="ped-sub" style="margin:0">' + n + ' mov.' + (sin ? ' <span style="background:rgba(217,138,0,.18);color:#d98a00;border-radius:99px;padding:1px 8px;font-size:11px">' + sin + ' sin aceptar</span>' : '') + '</div></div>' +
        '<div style="flex:none;font-weight:700;' + (Number(d.saldo_final) < 0 ? R : '') + '">' + fmt0(d.saldo_final) + '</div></div>';
    }).join('') + '</div>';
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
    var pc = function (x, v) { return '<div class="ped-sub" style="margin:0;font-size:11px;font-weight:400">' + (v > 0 ? (x / v * 100).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %' : '—') + '</div>'; };
    var fila = function (n, o, neg) { return '<tr' + (neg ? ' style="font-weight:800"' : '') + '><td>' + esc(n) + '</td><td style="text-align:right">' + fmt0(o.e) + pc(o.e, o.v) + '</td><td style="text-align:right">' + fmt0(o.t) + pc(o.t, o.v) + '</td><td style="text-align:right">' + fmt0(o.v) + '</td></tr>'; };
    var cuerpo = ks.map(function (l) { Object.keys(tot).forEach(function (k) { tot[k] += t[l][k]; }); return fila(l, t[l]); }).join('');
    return '<div class="pedido" style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13.5px"><thead><tr class="ped-sub"><th style="text-align:left">Local</th><th style="text-align:right">Efectivo</th><th style="text-align:right">Tarjeta</th><th style="text-align:right">Ventas</th></tr></thead><tbody>' +
      (ks.length ? cuerpo + fila('Total', tot, true) : '<tr><td colspan="4" class="ped-sub">Sin rendiciones en el mes.</td></tr>') + '</tbody></table>' + (ks.length ? '<div class="ped-sub" style="margin:6px 0 0;font-size:11px">El porcentaje es sobre las ventas del local.</div>' : '') + '</div>';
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
  function normNombre(t) { return norm(t).replace(/\s+/g, ' ').trim(); }
  function cargarMem() {
    C.mem = {};
    return rest('cc_movimientos?select=detalle,concepto,debe,haber&order=fecha.desc,orden.desc&limit=2000').then(function (r) {
      var m = {};
      r.forEach(function (x) {
        var k = normNombre(x.detalle), p = k.split(' ')[0];
        if (!k || /fila saldo/.test(k)) return;
        var v = { c: x.concepto, t: Number(x.debe) > 0 ? 'debe' : 'haber', d: x.detalle };
        if (!m[k]) m[k] = v; if (p && !m['1:' + p]) m['1:' + p] = v;
      });
      C.mem = m;
      return rest('cc_movimientos?select=concepto,persona_id&persona_id=not.is.null&order=fecha.desc,orden.desc&limit=2000');
    }).then(function (r) {
      C.memP = {}; (r || []).forEach(function (x) { if (x.concepto != null && !C.memP[x.concepto]) C.memP[x.concepto] = x.persona_id; });
    }).catch(function () { C.mem = C.mem || {}; });
  }
  function recordar(nombre) { var k = normNombre(nombre); return C.mem && (C.mem[k] || C.mem['1:' + k.split(' ')[0]]) || null; }
  function nombreConcepto(cod) { var c = C.conceptos.filter(function (x) { return x.codigo === cod; })[0]; return c ? c.nombre : ''; }

  function pintarDia() {
    var f = C.dia, s = $('vCaja');
    if (!C.mem) cargarMem();
    var movs = C.movs.filter(function (m) { return m.fecha === f; }), rend = C.rend.filter(function (r) { return r.fecha === f; });
    var sd = C.saldos.filter(function (x) { return x.fecha === f; })[0];
    var prev = C.saldos.filter(function (x) { return x.fecha < f; }).pop();
    var ini = sd ? Number(sd.saldo_inicial) : (prev ? Number(prev.saldo_final) : C.base);
    var cajas = rend.filter(function (r) { return r.aceptado; }).reduce(function (a, r) { return a + Number(r.efectivo); }, 0);
    var pend = rend.filter(function (r) { return !r.aceptado && Number(r.efectivo) > 0; }).length;
    var debe = movs.reduce(function (a, m) { return a + Number(m.debe); }, 0), haber = movs.reduce(function (a, m) { return a + Number(m.haber); }, 0);
    var fin = ini + cajas + debe - haber, run = ini + cajas;
    var TD = 'padding:6px 4px;';
    var fila = function (cod, det, d, h, saldo, click, sub, der) {
      return '<tr' + (click ? ' style="cursor:pointer" onclick="' + click + '"' : '') + '><td style="' + TD + '">' + det + (sub || '') + '</td>' +
        '<td style="' + TD + 'text-align:right;color:var(--ok)">' + (d ? fmt0(d) : '') + '</td><td style="' + TD + 'text-align:right;color:#e5484d">' + (h ? fmt0(h) : '') + '</td>' +
        '<td style="' + TD + 'text-align:right;font-weight:600;' + (saldo != null && saldo < 0 ? 'color:#e5484d' : '') + '">' + (saldo == null ? '' : fmt0(saldo)) + '</td><td style="width:' + (der && der.indexOf('<') === 0 ? '44' : '18') + 'px;padding:6px 0 6px 4px;text-align:center;color:var(--muted)">' + (der || '') + '</td></tr>'; };
    var ab = C.cajasAb === true, nAc = rend.filter(function (r) { return r.aceptado; }).length;
    var estado = pend ? '<div class="ped-sub" style="margin:2px 0 0"><span style="background:rgba(217,138,0,.18);color:#d98a00;border-radius:99px;padding:1px 8px;font-size:11px">' + pend + ' sin aceptar</span></div>' : '';
    var cuerpo = fila('', 'Saldo inicial', ini, 0, ini, 'CC.movVer(\'_ini\')', C.abMov._ini ? '<div class="ped-sub" style="margin:2px 0 0">cierre del ' + deIso(sumaDias(f, -1)) + ', automático</div>' : '') +
      (!C.caja.recibe_rendiciones ? '' : fila('', '<span>Cajas</span>', cajas, 0, ini + cajas, 'CC.cajasVer()', estado, '<span style="display:inline-flex;width:36px;height:36px;align-items:center;justify-content:center">' + (ab ? IC.arriba : IC.abajo) + '</span>'));
    if (ab && C.caja.recibe_rendiciones) cuerpo += '<tr><td colspan="5" style="padding:0 0 6px">' + detalleCajas(rend) + '</td></tr>';
    cuerpo += movs.map(function (m) {
      run += Number(m.debe) - Number(m.haber);
      var nom = m.concepto == null ? '' : nombreConcepto(m.concepto);
      var per = m.persona_id ? nomPersona(m.persona_id) : '';
      var abierto = !!C.abMov[m.id];
      var nomSub = norm(nom) === norm(m.detalle || '') ? '' : nom;
      var chip = !abierto ? ((nomSub || per) ? '<div class="ped-sub" style="margin:1px 0 0;font-size:11px;opacity:.85">' + esc([nomSub, per].filter(Boolean).join(' · ')) + '</div>' : '') : (C.perm.cargar ? '<div class="ped-sub" style="margin:3px 0 0"><button type="button" class="chip" style="text-transform:none;font-size:11px;padding:1px 9px;' + (m.concepto == null ? 'background:rgba(217,138,0,.18);color:#d98a00' : '') + '" onclick="event.stopPropagation();CC.concepto(\'' + m.id + '\')">' + esc(m.concepto == null ? 'Sin concepto' : (nom || 'Concepto ' + m.concepto)) + '</button> ' +
        '<button type="button" class="chip" style="text-transform:none;font-size:11px;padding:1px 9px;' + (per ? '' : 'opacity:.6') + '" onclick="event.stopPropagation();CC.persona(\'' + m.id + '\')">' + esc(per || '＋ persona') + '</button></div>' :
        '<div class="ped-sub" style="margin:3px 0 0">' + esc((nom || 'Sin concepto') + (per ? ' · ' + per : '')) + '</div>');
      var lapiz = C.perm.cargar ? '<button type="button" style="background:none;border:0;box-shadow:none;width:36px;height:36px;padding:0;display:inline-flex;align-items:center;justify-content:center;color:inherit;cursor:pointer" aria-label="Editar movimiento" title="Editar" onclick="event.stopPropagation();CC.mov(\'' + m.id + '\')">' + IC.lapiz + '</button>' : '';
      return fila('', esc(m.detalle), Number(m.debe), Number(m.haber), run, 'CC.movVer(\'' + m.id + '\')', chip, lapiz);
    }).join('');
    s.innerHTML = solapas() +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><span style="width:' + (C.perm.eliminar ? 96 : 44) + 'px;flex:none"></span>' +
      '<div style="flex:1;min-width:0;text-align:center"><div style="font-size:16px;font-weight:600;line-height:1.2">' + esc(C.caja.nombre) + '</div><div class="ped-sub" style="margin:0">' + esc(dsem(f)) + ' ' + deIso(f) + '</div></div>' +
      btnEliminar() + '<button type="button" class="btn sec" onclick="CC.volver()" aria-label="Volver al mes" title="Volver al mes" style="flex:none;width:44px;height:44px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:12px">' + IC.calendario + '</button></div>' +
      '<div class="pedido" style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:14px"><thead><tr style="background:var(--surface-1,rgba(127,127,127,.1))"><th style="text-align:left;font-size:15px;font-weight:600;color:var(--text,inherit);padding:7px 2px 7px 4px;border-radius:8px 0 0 8px">Detalle</th><th style="font-size:15px;font-weight:600;color:var(--text,inherit);padding:7px 2px;text-align:center">Debe</th><th style="font-size:15px;font-weight:600;color:var(--text,inherit);padding:7px 2px;text-align:center">Haber</th><th style="font-size:15px;font-weight:600;color:var(--text,inherit);padding:7px 2px;text-align:center">Saldo</th><th style="border-radius:0 8px 8px 0"></th></tr></thead><tbody>' + cuerpo +
      '<tr style="font-weight:800;border-top:2px solid var(--line-fuerte)"><td style="padding:8px 4px">Saldo final</td><td style="text-align:right">' + fmt0(cajas + debe) + '</td><td style="text-align:right">' + fmt0(haber) + '</td><td style="text-align:right;' + (fin < 0 ? 'color:#e5484d' : '') + '">' + fmt0(fin) + '</td><td></td></tr></tbody></table></div>' + arqueoHtml(fin) +
      (C.perm.cargar ? '<div class="pedido" style="border:1px solid var(--accent,#2f81f7);padding:8px">' +
        '<div style="display:flex;gap:4px;align-items:center;margin:0 0 4px">' +
        '<input id="ccC" autocomplete="off" placeholder="Concepto" aria-label="Concepto" style="flex:3;min-width:0;height:36px;box-sizing:border-box" onchange="CC.concCambio()" onfocus="CC.sug(\'c\')" oninput="CC.hint();CC.sug(\'c\')" onkeydown="CC.tecla(event,\'c\')">' +
        '<input id="ccP" autocomplete="off" placeholder="Persona" aria-label="Persona (opcional)" style="flex:2;min-width:0;height:36px;box-sizing:border-box" onfocus="CC.sug(\'p\')" oninput="CC.hint();CC.sug(\'p\')" onkeydown="CC.tecla(event,\'p\')">' +
        '<button type="button" id="ccS" data-s="haber" class="btn" style="flex:none;width:40px;height:36px;padding:0;font-size:20px;line-height:1;display:inline-flex;align-items:center;justify-content:center" aria-label="Egreso" title="Egreso o ingreso" onclick="CC.signo()">−</button></div>' +
        '<div style="display:flex;gap:4px;align-items:center"><input id="ccD" autocomplete="off" onfocus="CC.cerrarSug()" placeholder="Detalle (opcional)" aria-label="Detalle" style="flex:1;min-width:0;height:36px;box-sizing:border-box" onkeydown="CC.tecla(event,\'i\')">' +
        '<input id="ccI" inputmode="decimal" autocomplete="off" onfocus="CC.cerrarSug()" placeholder="Importe" aria-label="Importe" style="flex:none;width:108px;height:36px;box-sizing:border-box;text-align:right" onkeydown="CC.tecla(event,\'i\')">' +
        '<button type="button" class="btn" style="flex:none;width:40px;height:36px;padding:0;display:inline-flex;align-items:center;justify-content:center" aria-label="Guardar" title="Guardar" onclick="CC.guardarFila()"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button></div>' +
        '<div id="ccSg" hidden style="margin-top:6px;max-height:230px;overflow:auto;border:1px solid var(--line-fuerte,rgba(127,127,127,.35));border-radius:10px"></div>' +
        '<div id="ccH" class="ped-sub" aria-live="polite" style="margin:6px 0 0;min-height:16px"></div>' +
        '<div style="display:flex;gap:16px;margin-top:6px;font-size:13px"><a href="#" style="color:var(--accent,#2f81f7)" onclick="CC.pegarMovs();return false">Pegar de Excel</a>' + (C.caja.recibe_rendiciones ? '<a href="#" style="color:var(--accent,#2f81f7)" onclick="CC.rendicion();return false">Dólares y cheque regalo</a>' : '') + '</div></div>' : '');
    if (C.foco) { C.foco = false; var q = $('ccC'); if (q) q.focus(); }
  }
  // Opción B: tabla con tilde, local, efectivo, tarjeta y ventas. El efectivo solo suma al saldo si está aceptado.
  function detalleCajas(rend) {
    var edit = C.perm.cargar, todas = LOCALES.every(function (l) { var r = rend.filter(function (x) { return x.local === l; })[0]; return !r || !Number(r.efectivo) || r.aceptado; }) && rend.some(function (r) { return Number(r.efectivo) > 0; });
    var inp = function (i, k, v, w) { return edit ? '<input data-l="' + i + '" data-k="' + k + '" value="' + (v ? fmt0(v) : '') + '" inputmode="numeric" aria-label="' + k + ' ' + LOCALES[i] + '" onchange="CC.rendCambio(this)" onfocus="this.select()" style="width:' + w + 'px;flex:none;height:30px;padding:0 4px;text-align:right;font-size:12px;min-width:0">' : '<span style="width:' + w + 'px;text-align:right;font-size:12px">' + fmt0(v) + '</span>'; };
    var h = '<div style="background:var(--surface-1,rgba(127,127,127,.08));border-radius:8px;padding:6px">' +
      '<div class="ped-sub" style="margin:0 0 6px">Rendición de las ventas del ' + deIso(sumaDias(C.dia, -1)) + '</div>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin:0 0 4px"><span class="ped-sub" style="margin:0">El efectivo suma al saldo solo si está con tilde</span>' + (edit ? '<button type="button" class="chip" style="text-transform:none" onclick="event.stopPropagation();CC.aceptarTodas()">' + (todas ? 'Quitar todas' : 'Aceptar todas') + '</button>' : '') + '</div>' +
      '<div class="ped-sub" style="display:flex;gap:4px;margin:0;padding:0 0 2px"><span style="width:22px"></span><span style="flex:1">Local</span><span style="width:74px;text-align:right">Efectivo</span><span style="width:74px;text-align:right">Tarjeta</span><span style="width:78px;text-align:right">Ventas</span></div>';
    var te = 0, tt = 0, tv = 0;
    LOCALES.forEach(function (l, i) {
      var r = rend.filter(function (x) { return x.local === l; })[0] || {};
      te += Number(r.efectivo || 0); tt += Number(r.tarjeta || 0); tv += Number(r.ventas || 0);
      h += '<div style="display:flex;align-items:center;gap:4px;padding:3px 0;border-top:0.5px solid var(--line,rgba(127,127,127,.2));font-size:12px"><input type="checkbox" ' + (r.aceptado ? 'checked ' : '') + (edit ? '' : 'disabled ') + 'aria-label="Aceptar efectivo de ' + esc(l) + '" onchange="CC.aceptar(' + i + ',this.checked)" style="width:22px;height:22px;flex:none;margin:0">' +
        '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' + (r.aceptado ? '' : 'opacity:.7') + '">' + esc(l) + '</span>' + inp(i, 'efectivo', r.efectivo, 74) + inp(i, 'tarjeta', r.tarjeta, 74) + inp(i, 'ventas', r.ventas, 78) + '</div>';
    });
    return h + '<div style="display:flex;gap:4px;border-top:1px solid var(--line-fuerte,rgba(127,127,127,.4));padding:5px 0 0;font-size:12px;font-weight:700"><span style="width:22px"></span><span style="flex:1">Total</span><span style="width:74px;text-align:right">' + fmt0(te) + '</span><span style="width:74px;text-align:right">' + fmt0(tt) + '</span><span style="width:78px;text-align:right">' + fmt0(tv) + '</span></div></div>';
  }
  function cajasVer() { C.cajasAb = !C.cajasAb; pintarDia(); }
  function movVer(id) { C.abMov[id] = !C.abMov[id]; pintarDia(); }
  function guardarLocal(local, campos) {
    var r = C.rend.filter(function (x) { return x.fecha === C.dia && x.local === local; })[0];
    if (r) Object.assign(r, campos);
    else C.rend.push(Object.assign({ fecha: C.dia, local: local, efectivo: 0, tarjeta: 0, dolares: 0, cheque_regalo: 0, ventas: 0, aceptado: false }, campos));
    pintarDia();
    var cuerpo = r ? Object.assign({ fecha: C.dia, local: local }, campos) : Object.assign({ fecha: C.dia, local: local, efectivo: 0, tarjeta: 0, dolares: 0, cheque_regalo: 0, ventas: 0, aceptado: false }, campos);
    return rest('cc_rendiciones?on_conflict=fecha,local', { metodo: 'POST', cuerpo: cuerpo, prefer: 'resolution=merge-duplicates' })
      .then(refrescarDia).catch(function (e) { toast(e.message || e); return refrescarDia(); });
  }
  function rendCambio(el) {
    if (!C.perm.cargar) return;
    var v = parseInt(String(el.value).replace(/\D/g, ''), 10) || 0, c = {}; c[el.dataset.k] = v;
    guardarLocal(LOCALES[Number(el.dataset.l)], c);
  }
  function aceptar(i, v) { if (C.perm.cargar) guardarLocal(LOCALES[i], { aceptado: !!v }); }
  function aceptarTodas() {
    var rend = C.rend.filter(function (r) { return r.fecha === C.dia && Number(r.efectivo) > 0; });
    if (!rend.length) { toast('Todavía no hay efectivo cargado'); return; }
    var v = rend.some(function (r) { return !r.aceptado; });
    rend.forEach(function (r) { r.aceptado = v; }); pintarDia();
    rest('cc_rendiciones?fecha=eq.' + C.dia, { metodo: 'PATCH', cuerpo: { aceptado: v } }).then(refrescarDia).catch(function (e) { toast(e.message || e); return refrescarDia(); });
  }
  // --- clasificar el concepto de un movimiento con un toque
  function concepto(id) {
    var m = C.movs.filter(function (x) { return x.id === id; })[0]; if (!m) return;
    if (m.traspaso_id) { toast('Es un traspaso entre cajas: no cambia de concepto'); return; }
    abrirHoja('<h2 class="vt">Concepto de «' + esc(m.detalle) + '»' + CRUZ + '</h2><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
      gruposConcepto().map(function (g) { return '<div class="ped-sub" style="grid-column:1/-1;margin:6px 0 0">' + esc(g[0]) + '</div>' + g[1].map(function (c) { return '<button class="btn sec" style="text-align:left;' + (c.codigo === m.concepto ? 'outline:2px solid var(--accent,#2f81f7)' : '') + '" onclick="CC.setConcepto(\'' + id + '\',' + c.codigo + ')">' + esc(c.nombre) + '</button>'; }).join(''); }).join('') +
      '</div><div class="acciones" style="margin-top:10px"><button class="btn sec" onclick="CC.setConcepto(\'' + id + '\',null)">Sin concepto</button></div>');
  }
  function esTras(c) { return !!(c && c.traspaso_desde); }
  /** Conceptos que se pueden usar en la caja que se mira; los traspasos solo en las cajas que unen. */
  function conceptosCaja(conTras) {
    return C.conceptos.filter(function (c) { return c.activo !== false && (!esTras(c) || (conTras && C.caja && (c.traspaso_desde === C.caja.codigo || c.traspaso_hasta === C.caja.codigo))); });
  }
  function otraCaja(c) {
    var cod = c.traspaso_desde === C.caja.codigo ? c.traspaso_hasta : c.traspaso_desde, x = C.cajas.filter(function (k) { return k.codigo === cod; })[0];
    return x ? x.nombre : cod;
  }
  function gruposConcepto() {
    var g = {}, orden = [];
    conceptosCaja(false).forEach(function (c) { var k = c.grupo || 'Sin grupo'; if (!g[k]) { g[k] = []; orden.push(k); } g[k].push(c); });
    return orden.map(function (k) { return [k, g[k]]; });
  }
  function setConcepto(id, cod) {
    rest('cc_movimientos?id=eq.' + id, { metodo: 'PATCH', cuerpo: { concepto: cod, modificado: new Date().toISOString() } })
      .then(function () {
        var m = C.movs.filter(function (x) { return x.id === id; })[0];
        if (m && cod != null && C.mem) { var k = normNombre(m.detalle); C.mem[k] = { c: cod, t: Number(m.debe) > 0 ? 'debe' : 'haber', d: m.detalle }; C.mem['1:' + k.split(' ')[0]] = C.mem[k]; }
        cerrarHoja(); return refrescarDia();
      }).catch(function (e) { toast(e.message || e); });
  }
  // --- planilla de carga: concepto, persona (opcional), importe; atajo «limpieza @sosa 42000»
  function nomPersona(id) { var p = C.personas.filter(function (x) { return x.id === id; })[0]; return p ? p.nombre : ''; }
  function buscarCon(t) { var k = normNombre(t); return k ? C.conceptos.filter(function (c) { return normNombre(c.nombre) === k; })[0] || null : null; }
  function buscarPer(t) { var k = normNombre(t); return k ? C.personas.filter(function (x) { return normNombre(x.nombre) === k; })[0] || null : null; }
  function atajo(t) {
    var m = String(t).match(/^([+-]?)\s*([^@]+?)\s*(?:@\s*(.+?))?\s+([\d.,]+)$/), imp = m ? parseImporte(m[4]) : null;
    return m && imp > 0 ? { sg: m[1], con: m[2].trim(), per: (m[3] || '').trim(), imp: imp } : null;
  }
  function signo(v) {
    var b = $('ccS'); if (!b) return;
    var sg = typeof v === 'string' ? v : (b.dataset.s === 'haber' ? 'debe' : 'haber');
    b.dataset.s = sg; b.textContent = sg === 'debe' ? '+' : '−'; b.setAttribute('aria-label', sg === 'debe' ? 'Ingreso' : 'Egreso');
    b.style.background = sg === 'debe' ? 'var(--ok,#30a46c)' : '';
  }
  function concCambio() {
    var c = buscarCon($('ccC').value);
    if (c) {
      if (c.signo !== 'libre')
      signo(esTras(c) ? (c.traspaso_desde === C.caja.codigo ? 'haber' : 'debe') : (c.signo === 'debe' || c.signo === 'haber' ? c.signo : (c.tipo === 'ingreso' ? 'debe' : 'haber')));
      var pid = C.memP && C.memP[c.codigo], pe = $('ccP');
      if (pid && pe && !pe.value.trim()) pe.value = nomPersona(pid);
    }
    hint();
  }
  function hint() {
    var h = $('ccH'); if (!h) return;
    var t = $('ccC').value.trim(), p = $('ccP').value.trim(), m = [];
    var ct = buscarCon(t);
    if (ct && ct.signo === 'libre') m.push('Puede sumar o restar: elegí + o − con el botón');
    if (ct && esTras(ct)) m.push('Traspaso: se anota también en «' + otraCaja(ct) + '»');
    if (t && !atajo(t) && !ct) m.push('Concepto nuevo: «' + t + '» se crea al guardar');
    if (p && !buscarPer(p)) m.push('Persona nueva: «' + p + '» se crea al guardar');
    h.textContent = m.join(' · ');
  }
  function tecla(e, campo) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (campo === 'c') {
      var a = atajo($('ccC').value.trim());
      if (a) { $('ccC').value = a.con; if (a.per) $('ccP').value = a.per; $('ccI').value = String(a.imp).replace('.', ','); concCambio(); if (a.sg) signo(a.sg === '+' ? 'debe' : 'haber'); guardarFila(); return; }
      concCambio(); $('ccP').focus();
    } else if (campo === 'p') $('ccI').focus();
    else guardarFila();
  }
  // lista propia de sugerencias (el teclado del iPhone solo muestra 3 de un datalist)
  function sug(campo) {
    var box = $('ccSg'); if (!box) return;
    var inp = $(campo === 'c' ? 'ccC' : 'ccP'), k = normNombre(inp.value), items = [];
    C.sugCampo = campo;
    if (campo === 'c') {
      items = conceptosCaja(true).filter(function (c) { return !k || normNombre(c.nombre).indexOf(k) >= 0; }).map(function (c) { return { v: c.nombre, g: c.grupo || 'Sin grupo' }; });
    } else {
      var cc = buscarCon($('ccC').value), tp = cc && cc.tipo_persona;
      var base = C.personas.filter(function (x) { return !k || normNombre(x.nombre).indexOf(k) >= 0; });
      if (tp && !k) base = base.filter(function (x) { return x.tipo === tp; });
      items = base.map(function (x) { return { v: x.nombre, g: x.tipo || 'Sin tipo' }; });
    }
    if (!items.length) { box.hidden = true; return; }
    var tot = items.length, ult = null;
    box.innerHTML = items.slice(0, 60).map(function (it) {
      var cab = it.g !== ult ? '<div class="ped-sub" style="margin:0;padding:4px 10px;background:var(--surface-1,rgba(127,127,127,.1))">' + esc(it.g) + '</div>' : ''; ult = it.g;
      return cab + '<div role="button" style="padding:9px 12px;border-top:1px solid var(--line,rgba(127,127,127,.15));cursor:pointer" data-v="' + esc(it.v) + '" onpointerdown="event.preventDefault();CC.elegirSug(this)">' + esc(it.v) + '</div>';
    }).join('') + (tot > 60 ? '<div class="ped-sub" style="margin:0;padding:6px 12px">Hay ' + (tot - 60) + ' más: escribí para filtrar</div>' : '');
    box.hidden = false;
  }
  function elegirSug(el) {
    var campo = C.sugCampo, inp = $(campo === 'c' ? 'ccC' : 'ccP'); inp.value = el.getAttribute('data-v');
    var box = $('ccSg'); if (box) box.hidden = true;
    if (campo === 'c') { concCambio(); $('ccP').focus(); } else { hint(); $('ccI').focus(); }
  }
  function cerrarSug() { var box = $('ccSg'); if (box) box.hidden = true; }
  function altaCon(texto, ing) {
    var c = buscarCon(texto); if (c) return Promise.resolve(c);
    return rest('cc_conceptos', { metodo: 'POST', prefer: 'return=representation', cuerpo: { nombre: texto, tipo: ing ? 'ingreso' : 'egreso' } })
      .then(function (r) { var n = r && r[0]; C.conceptos.push(n); return n; })
      .catch(function () { return rest('cc_conceptos?select=codigo,nombre,activo,grupo,tipo,traspaso_desde,traspaso_hasta,tipo_persona,signo&order=codigo').then(function (r) { C.conceptos = r; var n = buscarCon(texto); if (!n) throw new Error('No pude crear el concepto'); return n; }); });
  }
  function altaPer(texto) {
    texto = (texto || '').trim(); if (!texto) return Promise.resolve(null);
    var p = buscarPer(texto); if (p) return Promise.resolve(p);
    return rest('cc_personas', { metodo: 'POST', prefer: 'return=representation', cuerpo: { nombre: texto } })
      .then(function (r) { var n = r && r[0]; C.personas.push(n); return n; })
      .catch(function () { return rest('cc_personas?select=id,nombre,tipo&activo=eq.true&order=nombre').then(function (r) { C.personas = r; var n = buscarPer(texto); if (!n) throw new Error('No pude crear la persona'); return n; }); });
  }
  function guardarFila() {
    if (C.guardando) return;
    var tc = $('ccC').value.trim(), tp = $('ccP').value.trim(), nota = $('ccD').value.trim(), imp = parseImporte($('ccI').value);
    if (!tc) { toast('Elegí o escribí el concepto'); $('ccC').focus(); return; }
    if (!(imp > 0)) { toast('Poné el importe'); $('ccI').focus(); return; }
    var ing = $('ccS').dataset.s === 'debe'; C.guardando = true;
    altaCon(tc, ing).then(function (c) {
      return altaPer(tp).then(function (p) {
        if (esTras(c)) {
          if (c.traspaso_desde !== C.caja.codigo && c.traspaso_hasta !== C.caja.codigo) throw new Error('Ese traspaso no es de esta caja');
          return rest('rpc/cc_traspaso', { metodo: 'POST', cuerpo: { p_concepto: c.codigo, p_fecha: C.dia, p_importe: imp, p_detalle: nota || null, p_persona: p ? p.id : null } })
            .then(function () { if (p) C.memP[c.codigo] = p.id; });
        }
        var orden = C.movs.filter(function (x) { return x.fecha === C.dia; }).reduce(function (x, y) { return Math.max(x, y.orden); }, 0) + 1;
        return rest('cc_movimientos', { metodo: 'POST', cuerpo: { caja_id: C.caja.id, fecha: C.dia, orden: orden, concepto: c.codigo, persona_id: p ? p.id : null, detalle: nota || (p ? p.nombre : c.nombre), debe: ing ? imp : 0, haber: ing ? 0 : imp } })
          .then(function () { if (p) C.memP[c.codigo] = p.id; });
      });
    }).then(function () { C.foco = true; return refrescarDia(); })
      .catch(function (e) { toast(e.message || e); })
      .then(function () { C.guardando = false; });
  }
  // persona de un movimiento ya cargado
  function persona(id) {
    var m = C.movs.filter(function (x) { return x.id === id; })[0]; if (!m) return;
    abrirHoja('<h2 class="vt">Persona de «' + esc(m.detalle) + '»' + CRUZ + '</h2>' +
      '<input id="ccPp" list="ccLP2" autocomplete="off" value="' + esc(m.persona_id ? nomPersona(m.persona_id) : '') + '" placeholder="Elegir o escribir" style="width:100%;box-sizing:border-box">' +
      '<datalist id="ccLP2">' + C.personas.map(function (x) { return '<option value="' + esc(x.nombre) + '"></option>'; }).join('') + '</datalist>' +
      '<div class="acciones" style="margin-top:12px"><button class="btn" onclick="CC.setPersona(\'' + id + '\')">Guardar</button><button class="btn sec" onclick="CC.setPersona(\'' + id + '\',1)">Sin persona</button></div>');
  }
  function setPersona(id, quitar) {
    altaPer(quitar ? '' : $('ccPp').value).then(function (p) {
      return rest('cc_movimientos?id=eq.' + id, { metodo: 'PATCH', cuerpo: { persona_id: p ? p.id : null, modificado: new Date().toISOString() } });
    }).then(function () { cerrarHoja(); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }
  // --- pegar filas desde el Excel (cód, detalle, debe, haber) o (detalle, importe)
  function pegarMovs() {
    abrirHoja('<h2 class="vt">Pegar movimientos' + CRUZ + '</h2><div class="ped-sub" style="margin:0 0 6px">Copiá las filas del Excel (Cód, Detalle, Debe, Haber, o solo Detalle e Importe) y pegalas acá.</div>' +
      '<textarea id="ccPega" rows="8" style="width:100%" placeholder="Pegá acá"></textarea><div id="ccPv"></div>' +
      '<div class="acciones" style="margin-top:10px"><button class="btn" onclick="CC.pegarVer()">Revisar</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button></div>', true);
  }
  function pegarVer() {
    var filas = [];
    $('ccPega').value.replace(/\r/g, '').split('\n').forEach(function (l) {
      if (!l.trim()) return;
      var c = l.split(l.indexOf('\t') >= 0 ? '\t' : ';').map(function (x) { return x.trim(); }), cod = null;
      if (/^\d{1,2}$/.test(c[0]) && c.length >= 3) cod = Number(c.shift());
      var det = c.filter(function (x) { return /[a-záéíóúñ]/i.test(x); })[0]; if (!det) return;
      var rest_ = c.filter(function (x) { return x !== det; }).map(parseImporte), d = 0, h = 0;
      if (c.length >= 3 && c[0] === det) { d = rest_[0] || 0; h = rest_[1] || 0; }
      else { var n = rest_.filter(function (x) { return x != null && x > 0; })[0]; if (!n) return; var rec = recordar(det); if (rec ? rec.t === 'debe' : false) d = n; else h = n; if (cod == null && rec) cod = rec.c; }
      if (!(d > 0) && !(h > 0)) return;
      filas.push({ concepto: cod, detalle: det, debe: d, haber: h });
    });
    if (!filas.length) { toast('No reconocí movimientos en lo pegado'); return; }
    C.pegado = filas;
    $('ccPv').innerHTML = '<div class="sub">Se van a cargar ' + filas.length + ' fila' + (filas.length === 1 ? '' : 's') + '</div>' + filas.slice(0, 12).map(function (x) { return '<div style="display:flex;gap:8px;font-size:13px;padding:3px 0"><span style="flex:1">' + esc(x.detalle) + (x.concepto == null ? ' <span class="ped-sub" style="color:#d98a00">sin concepto</span>' : '') + '</span><span style="color:' + (x.debe ? 'var(--ok)' : '#e5484d') + '">' + fmt0(x.debe || x.haber) + '</span></div>'; }).join('') + (filas.length > 12 ? '<div class="ped-sub">y ' + (filas.length - 12) + ' más</div>' : '') +
      '<button class="btn" style="margin-top:8px" onclick="CC.pegarCargar()">Cargar ' + filas.length + '</button>';
  }
  function pegarCargar() {
    var base = C.movs.filter(function (x) { return x.fecha === C.dia; }).reduce(function (x, y) { return Math.max(x, y.orden); }, 0);
    var cuerpo = C.pegado.map(function (x, i) { return { caja_id: C.caja.id, fecha: C.dia, orden: base + i + 1, concepto: esTras(C.conceptos.filter(function (c) { return c.codigo === x.concepto; })[0]) ? null : x.concepto, detalle: x.detalle, debe: x.debe, haber: x.haber }; });
    rest('cc_movimientos', { metodo: 'POST', cuerpo: cuerpo }).then(function () { cerrarHoja(); toast(cuerpo.length + ' movimientos cargados'); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ cajas y usuarios (solo administración)
  function usuarios() {
    if (!(C.permG && C.permG.admin)) return;
    Promise.all([rest('rpc/cc_usuarios', { metodo: 'POST', cuerpo: {} }), rest('cc_caja_permisos?select=caja_id,user_id,nivel,puede_eliminar'),
      rest('cc_cajas?select=id,codigo,nombre,saldo_inicial,fecha_inicial,recibe_rendiciones&activo=eq.true&order=orden'), rest('cc_permisos?select=user_id,rol'), rest('cc_cajas?select=id,nombre&activo=eq.false&order=nombre')]).then(function (r) {
      var us = r[0] || [], pm = r[1] || [], admins = {}, elim = r[4] || []; (r[3] || []).forEach(function (x) { if (x.rol === 'admin') admins[x.user_id] = 1; });
      C.cajas = r[2] || C.cajas;
      var h = '<h2 class="vt">Cajas y usuarios' + CRUZ + '</h2><div class="ped-sub" style="margin:0 0 8px">Cada usuario puede no tener acceso, ver la caja o modificarla. Los administradores ven y modifican todo.</div>';
      h += C.cajas.map(function (c) {
        var filas = us.map(function (u) {
          var nombre = esc(u.nombre || u.email) + (u.nombre ? '<div class="ped-sub" style="margin:0">' + esc(u.email) + '</div>' : '');
          if (admins[u.user_id]) return '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid var(--line)"><div style="flex:1;min-width:0;font-size:14px">' + nombre + '</div><span class="ped-sub" style="margin:0">Administrador</span></div>';
          var n = (pm.filter(function (x) { return x.caja_id === c.id && x.user_id === u.user_id; })[0] || {}).nivel || '';
          return '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid var(--line)"><div style="flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis">' + nombre + '</div>' +
            '<select aria-label="Acceso de ' + esc(u.email) + '" onchange="CC.nivelCaja(\'' + c.id + '\',\'' + u.user_id + '\',this.value)"><option value=""' + (n === '' ? ' selected' : '') + '>Sin acceso</option><option value="ver"' + (n === 'ver' ? ' selected' : '') + '>Ver</option><option value="modificar"' + (n === 'modificar' ? ' selected' : '') + '>Modificar</option></select></div>' +
            (n === 'modificar' && !c.recibe_rendiciones ? '<label style="display:flex;align-items:center;gap:6px;font-size:12px;padding:0 0 6px 0"><input type="checkbox" ' + ((pm.filter(function (x) { return x.caja_id === c.id && x.user_id === u.user_id; })[0] || {}).puede_eliminar ? 'checked ' : '') + 'onchange="CC.puedeElim(\'' + c.id + '\',\'' + u.user_id + '\',this.checked)"> Puede eliminar esta caja</label>' : '');
        }).join('');
        return '<div class="pedido" style="margin:8px 0"><div style="font-weight:700;margin-bottom:6px">' + esc(c.nombre) + '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><span class="ped-sub" style="margin:0;flex:1">Saldo inicial</span><input value="' + esc(fmt(c.saldo_inicial)) + '" inputmode="decimal" style="width:140px;text-align:right" onchange="CC.saldoCaja(\'' + c.id + '\',this.value)"></div>' + filas + (c.recibe_rendiciones ? '<div class="ped-sub" style="margin:8px 0 0">Recibe las rendiciones de los locales: no se puede eliminar.</div>' : '<div style="margin-top:8px"><button class="btn sec" style="color:#e5484d" onclick="CC.eliminarCaja(\'' + c.id + '\')">Eliminar caja</button></div>') + '</div>';
      }).join('');
      if (elim.length) h += '<div class="sub">Cajas eliminadas</div>' + elim.map(function (c) { return '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid var(--line)"><span style="flex:1">' + esc(c.nombre) + '</span><button class="btn sec" onclick="CC.restaurarCaja(\'' + c.id + '\')">Restaurar</button></div>'; }).join('');
      abrirHoja(h, true);
    }).catch(function (e) { toast(e.message || e); });
  }
  function nivelCaja(cid, uid, v) {
    var q = v === '' ? rest('cc_caja_permisos?caja_id=eq.' + cid + '&user_id=eq.' + uid, { metodo: 'DELETE' })
      : rest('cc_caja_permisos?on_conflict=caja_id,user_id', { metodo: 'POST', cuerpo: { caja_id: cid, user_id: uid, nivel: v }, prefer: 'resolution=merge-duplicates' });
    q.then(function () { toast('Guardado'); }).catch(function (e) { toast(e.message || e); });
  }
  function puedeElim(cid, uid, v) {
    rest('cc_caja_permisos?caja_id=eq.' + cid + '&user_id=eq.' + uid, { metodo: 'PATCH', cuerpo: { puede_eliminar: !!v } })
      .then(function () { toast('Guardado'); }).catch(function (e) { toast(e.message || e); });
  }
  /** "Eliminar" saca la caja de la vista de todos pero conserva sus movimientos; un administrador puede restaurarla. */
  function eliminarCaja(cid) {
    var c = C.cajas.filter(function (x) { return x.id === cid; })[0];
    if (c && c.recibe_rendiciones) { alert('«' + c.nombre + '» recibe las rendiciones de los locales (la carga de las 00:00) y no se puede eliminar.'); return; }
    if (!confirm('¿Eliminar «' + (c ? c.nombre : 'la caja') + '»? Deja de verse para todos. Sus movimientos se conservan y un administrador puede restaurarla.')) return;
    rest('rpc/cc_eliminar_caja', { metodo: 'POST', cuerpo: { p: cid } }).then(function () {
      C.cajas = C.cajas.filter(function (x) { return x.id !== cid; });
      if (C.caja && C.caja.id === cid) { C.caja = null; C.dia = null; C.mem = null; }
      cerrarHoja(); toast('Caja eliminada');
      if (C.permG && C.permG.admin && $('vUsuarios') && !$('vUsuarios').hidden) return;
      if (!C.cajas.length && !C.permG) { salir(); return; }
      return abrir();
    }).catch(function (e) { toast(e.message || e); });
  }
  function restaurarCaja(cid) {
    rest('cc_cajas?id=eq.' + cid, { metodo: 'PATCH', cuerpo: { activo: true } }).then(function () {
      return rest('cc_cajas?select=id,codigo,nombre,saldo_inicial,fecha_inicial,recibe_rendiciones&activo=eq.true&order=orden');
    }).then(function (r) { C.cajas = r || C.cajas; toast('Caja restaurada'); usuarios(); }).catch(function (e) { toast(e.message || e); });
  }
  function saldoCaja(cid, v) {
    var n = parseImporte(v); if (n == null || isNaN(n)) { toast('Importe no válido'); return; }
    rest('cc_cajas?id=eq.' + cid, { metodo: 'PATCH', cuerpo: { saldo_inicial: n } }).then(function () {
      C.cajas.forEach(function (c) { if (c.id === cid) c.saldo_inicial = n; });
      toast('Saldo inicial guardado'); if (C.sol === 'caja' && C.caja && $('vCaja') && !$('vCaja').hidden) { C.caja = C.cajas.filter(function (c) { return c.id === C.caja.id; })[0] || C.caja; return refrescarDia(); }
    }).catch(function (e) { toast(e.message || e); });
  }
  function volver() { C.dia = null; C.mem = null; cargarMes().then(pintar).catch(function (e) { toast(e.message || e); }); }
  function refrescarDia() { return cargarMes().then(pintar); }

  function mov(id) {
    var x = C.movs.filter(function (m) { return m.id === id; })[0], nuevo = !x;
    if (nuevo) x = { fecha: C.dia, concepto: null, detalle: '', debe: 0, haber: 0 };
    var esIng = Number(x.debe) > 0, imp = esIng ? x.debe : x.haber;
    abrirHoja('<h2 class="vt">' + (nuevo ? 'Nuevo movimiento' : 'Editar movimiento') + CRUZ + '</h2>' +
      '<div class="sub">Tipo</div><select id="ccTipo" style="width:100%"' + (x.traspaso_id ? ' disabled' : '') + '><option value="haber"' + (esIng ? '' : ' selected') + '>Egreso (Haber)</option><option value="debe"' + (esIng ? ' selected' : '') + '>Ingreso (Debe)</option></select>' +
      '<div class="sub">Concepto</div><select id="ccCon" style="width:100%"' + (x.traspaso_id ? ' disabled' : '') + '><option value="">Sin código</option>' + C.conceptos.filter(function (c) { return !esTras(c) || c.codigo === x.concepto; }).map(function (c) { return '<option value="' + c.codigo + '"' + (c.codigo === x.concepto ? ' selected' : '') + '>' + c.codigo + ' · ' + esc(c.nombre) + '</option>'; }).join('') + '</select>' +
      '<div class="sub">Persona (opcional)</div><input id="ccPer" list="ccLP3" autocomplete="off" value="' + esc(x.persona_id ? nomPersona(x.persona_id) : '') + '" placeholder="Elegir o escribir" style="width:100%;box-sizing:border-box"><datalist id="ccLP3">' + C.personas.map(function (q) { return '<option value="' + esc(q.nombre) + '"></option>'; }).join('') + '</datalist>' +
      dato('ccDet', 'Detalle', x.detalle) + dato('ccImp', 'Importe ($)', imp ? imp : '', 'number', ' inputmode="decimal" step="0.01"') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.guardarMov(\'' + (nuevo ? '' : id) + '\')">Guardar</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button>' +
      (nuevo ? '' : tachoBtn('CC.borrarMov(\'' + id + '\')', 'Quitar', 'margin-left:auto')) + '</div>');
  }
  function guardarMov(id) {
    var imp = num('ccImp'); if (!(imp > 0)) { toast('Poné el importe'); return; }
    var xo = C.movs.filter(function (m) { return m.id === id; })[0], tr = !!(xo && xo.traspaso_id);
    var ing = tr ? Number(xo.debe) > 0 : vv('ccTipo') === 'debe', con = tr ? String(xo.concepto) : vv('ccCon');
    var cuerpo = { fecha: C.dia, concepto: con === '' ? null : Number(con), detalle: vv('ccDet'), debe: ing ? imp : 0, haber: ing ? 0 : imp, modificado: new Date().toISOString() };
    var p = altaPer(vv('ccPer')).then(function (pe) {
      cuerpo.persona_id = pe ? pe.id : null;
      if (id) return rest('cc_movimientos?id=eq.' + id, { metodo: 'PATCH', cuerpo: cuerpo });
      cuerpo.orden = C.movs.filter(function (m) { return m.fecha === C.dia; }).reduce(function (a, m) { return Math.max(a, m.orden); }, 0) + 1; cuerpo.caja_id = C.caja.id;
      return rest('cc_movimientos', { metodo: 'POST', cuerpo: cuerpo });
    });
    p.then(function () { cerrarHoja(); toast('Guardado'); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }
  function borrarMov(id) {
    var xm = C.movs.filter(function (m) { return m.id === id; })[0];
    if (!confirm(xm && xm.traspaso_id ? 'Es un traspaso: se saca también de la otra caja. ¿Seguir?' : '¿Sacar este movimiento de la caja?')) return;
    rest('cc_movimientos?id=eq.' + id, { metodo: 'DELETE' }).then(function () { cerrarHoja(); toast('Movimiento sacado'); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }


  // ------------------------------------------------------------ arqueo de caja (fila dentro de la planilla del día)
  var DENOM = [20000, 10000, 2000, 1000, 500, 200, 100, 50, 20, 10];
  function colorDif(d) { return Math.abs(d) < 0.5 ? 'var(--ok,#30a46c)' : (d < 0 ? '#e5484d' : '#d98a00'); }
  function txtDif(d) { return Math.abs(d) < 0.5 ? 'cierra justo' : (d < 0 ? 'falta' : 'sobra'); }
  function arqueoHtml(sistema) {
    C.arqSis = sistema;
    var l = C.arqL || [], u = l[0], ab = !!C.arqAb;
    var res = u ? 'Último: ' + corto(u.fecha) + ' · ' + (Math.abs(Number(u.diferencia)) < 0.5 ? 'cerró justo' : (Number(u.diferencia) > 0 ? '+' : '') + fmt0(u.diferencia)) : 'Sin arqueos todavía';
    var h = '<div class="pedido" style="padding:8px 10px"><div role="button" tabindex="0" style="display:flex;align-items:center;gap:8px;cursor:pointer" onclick="CC.arqAbrir()" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();CC.arqAbrir()}">' +
      '<div style="flex:1;min-width:0"><div style="font-size:14px;font-weight:600">Arqueo</div><div class="ped-sub" style="margin:0">' + esc(res) + '</div></div>' +
      '<span style="display:inline-flex;width:30px;height:30px;align-items:center;justify-content:center">' + (ab ? IC.arriba : IC.abajo) + '</span></div>';
    if (ab) {
      var edit = C.perm.cargar;
      h += '<div style="margin-top:8px;border-top:0.5px solid var(--line,rgba(127,127,127,.2));padding-top:8px">' +
        '<div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0"><span class="ped-sub" style="margin:0">Saldo del sistema al ' + deIso(C.dia) + '</span><span>$ ' + fmt0(sistema) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:3px 0"><span class="ped-sub" style="margin:0">Efectivo contado</span><input id="aq_c" inputmode="decimal" autocomplete="off" ' + (edit ? '' : 'disabled ') + 'aria-label="Efectivo contado" onfocus="this.select()" oninput="CC.arqCalc(1)" style="width:130px;height:34px;box-sizing:border-box;text-align:right"></div>' +
        '<div style="display:flex;justify-content:space-between;font-weight:600;padding:6px 0 2px;border-top:0.5px solid var(--line,rgba(127,127,127,.2));margin-top:4px"><span>Diferencia</span><span id="aq_d">—</span></div>';
      if (edit) {
        h += '<div style="margin:6px 0"><button type="button" class="chip" style="text-transform:none" onclick="CC.arqBill()">Contar por billetes ' + (C.arqBillAb ? '▴' : '▾') + '</button></div>';
        if (C.arqBillAb) {
          h += '<div style="font-size:13px">' + DENOM.map(function (d, i) {
            return '<div style="display:flex;align-items:center;gap:6px;padding:2px 0"><span style="width:66px">$ ' + fmt0(d) + '</span>×<input id="aq_' + i + '" type="number" inputmode="numeric" min="0" step="1" aria-label="Billetes de ' + d + '" oninput="CC.arqCalc(2)" onfocus="this.select()" style="width:64px;height:32px;box-sizing:border-box;text-align:right"><span id="aqs_' + i + '" style="flex:1;text-align:right"></span></div>'; }).join('') +
            '<div style="display:flex;align-items:center;gap:6px;padding:2px 0"><span style="flex:1">Monedas y otros ($)</span><input id="aq_o" type="number" inputmode="decimal" min="0" step="0.01" oninput="CC.arqCalc(2)" onfocus="this.select()" style="width:110px;height:32px;box-sizing:border-box;text-align:right"></div></div>';
        }
        h += '<div style="display:flex;gap:6px;align-items:center;margin-top:8px"><input id="aq_obs" autocomplete="off" placeholder="Observación (opcional)" aria-label="Observación" style="flex:1;min-width:0;height:34px;box-sizing:border-box"><button type="button" class="btn" style="height:34px;padding:0 14px" onclick="CC.guardarArq()">Guardar</button></div>';
      }
      if (l.length) h += '<div class="ped-sub" style="margin:10px 0 2px">Últimos arqueos</div>' + l.map(function (a) {
        var d = Number(a.diferencia);
        return '<div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-top:0.5px solid var(--line,rgba(127,127,127,.2));font-size:13px"><div style="flex:1;min-width:0"><b>' + corto(a.fecha) + '</b> · contado $ ' + fmt0(a.contado) + (a.observacion ? '<div class="ped-sub" style="margin:0">' + esc(a.observacion) + '</div>' : '') + '</div>' +
          '<b style="color:' + colorDif(d) + '">' + (Math.abs(d) < 0.5 ? 'justo' : (d > 0 ? '+' : '') + fmt0(d)) + '</b>' + (C.perm.cargar ? tachoBtn('CC.borrarArq(\'' + a.id + '\')', 'Borrar arqueo', '') : '') + '</div>'; }).join('');
      h += '</div>';
    }
    return h + '</div>';
  }
  function arqAbrir() { C.arqAb = !C.arqAb; pintarDia(); if (C.arqAb) { var e = $('aq_c'); if (e && C.perm.cargar) e.focus(); } }
  function arqBill() { C.arqBillAb = !C.arqBillAb; var v = $('aq_c') ? $('aq_c').value : ''; pintarDia(); if ($('aq_c')) $('aq_c').value = v; arqCalc(1); }
  function numArq(v) { v = String(v || '').trim(); if (!v) return 0; if (v.indexOf(',') >= 0) v = v.replace(/\./g, '').replace(',', '.'); else if ((v.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(v)) v = v.replace(/\./g, ''); return Number(v) || 0; }
  function arqBilletes() {
    var b = {}, tot = 0, o = 0;
    if (C.arqBillAb && $('aq_0')) {
      DENOM.forEach(function (d, i) { var n = Math.max(0, Math.floor(Number($('aq_' + i).value) || 0)); if (n) { b[d] = n; tot += n * d; } });
      o = Math.max(0, Number($('aq_o').value) || 0);
    }
    return { b: b, otros: o, tot: tot + o };
  }
  function arqCalc(origen) {
    if (origen === 2) { var r = arqBilletes(); $('aq_c').value = r.tot ? fmt0(r.tot) : ''; DENOM.forEach(function (d, i) { var n = r.b[d] || 0; $('aqs_' + i).textContent = n ? fmt0(n * d) : ''; }); }
    var c = numArq($('aq_c').value), D = $('aq_d');
    if (!$('aq_c').value.trim()) { D.textContent = '—'; D.style.color = ''; return; }
    var dif = c - C.arqSis; D.textContent = (dif > 0 ? '+' : '') + fmt0(dif) + ' · ' + txtDif(dif); D.style.color = colorDif(dif);
  }
  function guardarArq() {
    var c = numArq($('aq_c').value); if (!c) { toast('Anotá lo que contaste'); return; }
    var r = arqBilletes(), cuerpo = { caja_id: C.caja.id, fecha: C.dia, billetes: r.tot === c ? r.b : {}, otros: r.tot === c ? r.otros : 0, contado: c, saldo_sistema: C.arqSis, observacion: ($('aq_obs').value || '').trim() };
    rest('cc_arqueos', { metodo: 'POST', cuerpo: cuerpo }).then(function () { toast('Arqueo guardado'); C.arqBillAb = false; return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
  }
  function borrarArq(id) {
    if (!confirm('¿Borrar este arqueo?')) return;
    rest('cc_arqueos?id=eq.' + id, { metodo: 'DELETE' }).then(function () { toast('Arqueo borrado'); return refrescarDia(); }).catch(function (e) { toast(e.message || e); });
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
      rest('cc_cheques?select=id,fecha_recepcion,firmante,numero,banco,vencimiento,importe,destino,codigo,fecha_entrega,operacion_id,emisor_nombre,emisor_cuit,archivo_path&order=vencimiento&limit=5000'),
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
    var q = norm(C.q); if (q) lista = lista.filter(function (c) { return norm([c.firmante, c.numero, c.banco, c.destino, c.emisor_nombre, c.emisor_cuit].join(' ')).indexOf(q) >= 0; });
    var h = solapas() + '<div class="pedido"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 14px">' +
      kpi('En cartera (' + car.length + ')', tot(car), true) + kpi('Recibidos (' + all.length + ')', tot(all)) +
      kpi('Vencidos (' + venc.length + ')', tot(venc)) + kpi('Vencen en 7 días (' + prox.length + ')', tot(prox)) + '</div></div>' +
      '<div style="display:flex;gap:6px;margin:10px 0;flex-wrap:wrap">' + [['cartera', 'En cartera'], ['operaciones', 'Operaciones'], ['entregados', 'Entregados'], ['todos', 'Todos']].map(function (k) {
        return '<button class="chip' + (k[0] === C.filtro ? ' act' : '') + '" style="text-transform:none" onclick="CC.filtroCheq(\'' + k[0] + '\')">' + k[1] + '</button>'; }).join('') +
      '<button class="btn sec" style="margin-left:auto;padding:6px 14px" onclick="CC.cuentas()">Empresas y cuentas</button>' +
      (C.perm.cargar ? '<button class="btn" style="padding:6px 14px" onclick="CC.crAbrir()">＋ Cargar cheques</button>' : '') + '</div>' +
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
      '<div class="ped-sub" style="margin:0">Vence ' + deIso(c.vencimiento) + ' · ' + st + '</div>' +
      (c.emisor_nombre && norm(c.emisor_nombre) !== norm(c.firmante) ? '<div class="ped-sub" style="margin:0">Emisor: ' + esc(c.emisor_nombre) + (c.emisor_cuit ? ' · ' + esc(c.emisor_cuit) : '') + '</div>' : '') + '</div></div>';
  }
  function abrirFirm(k) { k = JSON.parse(k); C.abiertos[k] = !C.abiertos[k]; pintarCheques(); }
  function filtroCheq(f) { C.filtro = f; pintarCheques(); }
  function buscarCheq() {
    C.q = ($('ccQ').value || ''); var q = norm(C.q);
    var lista = C.cheques.filter(function (c) { return C.filtro === 'cartera' ? enCartera(c) : (C.filtro === 'entregados' ? !enCartera(c) : true); });
    if (q) lista = lista.filter(function (c) { return norm([c.firmante, c.numero, c.banco, c.destino, c.emisor_nombre, c.emisor_cuit].join(' ')).indexOf(q) >= 0; });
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
      dato('chEm', 'Emisor (quién libró el cheque)', x.emisor_nombre) + dato('chCu', 'CUIT del emisor', x.emisor_cuit, 'text', ' inputmode="numeric"') +
      (x.archivo_path ? '<button class="btn sec" style="margin-top:8px" onclick="CC.verArchivo(\'' + x.archivo_path + '\')">📎 Ver imagen del cheque</button>' : '') +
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
                   destino: dest || null, fecha_entrega: dest || ent ? ent : null, modificado: new Date().toISOString(),
                   emisor_nombre: vv('chEm') || null, emisor_cuit: vv('chCu') ? cuitFmt(vv('chCu')) : null };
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
          var lib = c.emisor_nombre || c.firmante; t('LIBRADORRow' + n, String(lib).length > 24 ? String(lib).slice(0, 24) : lib); t('BANCO GIRADORow' + n, c.banco); t('CHEQUE NRORow' + n, c.numero);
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
              pag.drawText(ascii((i + 1) + '. ' + String(c.emisor_nombre || c.firmante).slice(0, 34)), { x: 40, y: y, size: 9, font: fn });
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

  // ------------------------------------------------------------ carga rápida de cheques (23/12/2026)
  // Una grilla como la del Excel: se tipea, se pega desde el Excel, o se sube la foto / PDF / captura del
  // cheque o e-cheq y la IA completa las filas para revisar. Cada cheque guarda además el emisor (quien lo
  // libró, con su CUIT) —que puede ser o no el cliente que lo entrega— y la imagen de origen.
  var CR = null;
  var COLS = [['cli', 'Cliente', 150, 'text'], ['num', 'N° cheque', 100, 'text'], ['ban', 'Banco', 100, 'text'], ['ven', 'Vencimiento', 100, 'text'],
              ['imp', 'Importe', 110, 'text'], ['emi', 'Emisor (quién libró)', 170, 'text'], ['cui', 'CUIT emisor', 125, 'text']];
  function filaVacia(base) { return { cli: base ? base.cli : '', num: '', ban: base ? base.ban : '', ven: '', imp: '', emi: '', cui: '', rec: base ? base.rec : '', arch: null, adv: [] }; }
  function crAbrir() {
    CR = { rec: hoyIso(), filas: [filaVacia()], archivos: [], leyendo: '' };
    CR.filas[0].cli = '';
    crPintar();
  }
  function parseFecha(t) {
    t = String(t == null ? '' : t).trim(); if (!t) return '';
    var m;
    if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})/))) return m[0];
    if ((m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/))) {
      var y = m[3].length === 2 ? '20' + m[3] : m[3];
      var iso = y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
      return isNaN(new Date(iso + 'T12:00:00')) || Number(m[2]) > 12 ? '' : iso;
    }
    if (/^\d{5}$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Number(t) * 86400000).toISOString().slice(0, 10);   // número de serie de Excel
    return '';
  }
  function parseImporte(t) {
    t = String(t == null ? '' : t).replace(/[^\d.,-]/g, ''); if (!t) return null;
    if (t.indexOf(',') >= 0) t = t.replace(/\./g, '').replace(',', '.');
    else if ((t.match(/\./g) || []).length > 1) t = t.replace(/\./g, '');
    else if (/^\d{1,3}\.\d{3}$/.test(t)) t = t.replace('.', '');      // 1.500 = mil quinientos
    var n = Number(t); return isNaN(n) ? null : n;
  }
  function cuitFmt(t) { var d = String(t || '').replace(/\D/g, ''); return d.length === 11 ? d.slice(0, 2) + '-' + d.slice(2, 10) + '-' + d.slice(10) : String(t || '').trim(); }
  function cuitOk(c) {
    var d = String(c || '').replace(/\D/g, ''); if (d.length !== 11) return false;
    var k = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2], s = 0; for (var i = 0; i < 10; i++) s += Number(d[i]) * k[i];
    var r = 11 - (s % 11), dv = r === 11 ? 0 : r === 10 ? 9 : r; return dv === Number(d[10]);
  }
  function crPintar(foco) {
    var tot = 0, n = 0;
    CR.filas.forEach(function (f) { var v = parseImporte(f.imp); if (v) { tot += v; n++; } });
    var firm = {}, ban = {}, emi = {};
    C.cheques.forEach(function (c) { if (c.firmante) firm[c.firmante] = 1; if (c.banco) ban[c.banco] = 1; if (c.emisor_nombre) emi[c.emisor_nombre] = 1; });
    var h = '<h2 class="vt">Cargar cheques' + CRUZ + '</h2>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px"><label class="btn" style="padding:7px 14px;cursor:pointer">📷 Foto, PDF o archivo<input id="crArch" type="file" accept="image/*,application/pdf,.csv,.tsv,.txt" multiple hidden onchange="CC.crArchivos(this.files)"></label>' +
      '<button class="btn sec" style="padding:7px 14px" onclick="CC.crPegar()">📋 Pegar de Excel</button></div>' +
      (CR.leyendo ? '<div class="ped-sub" style="color:#d98a00">' + esc(CR.leyendo) + '</div>' : '<div class="ped-sub" style="margin:0 0 8px">Tipeá como en el Excel (Enter baja a la fila siguiente y repite cliente y banco) o pegá celdas copiadas: N°, banco, vencimiento, importe, emisor, CUIT.</div>') +
      '<div style="display:flex;gap:10px;flex-wrap:wrap"><div style="flex:1;min-width:150px"><div class="sub">Cliente que entrega (para todas)</div><input id="crCli" list="crFirm" value="' + esc(CR.cli || '') + '" oninput="CC.crGlobal()" style="width:100%"></div>' +
      '<div style="width:150px"><div class="sub">Recepción</div><input id="crRec" type="date" value="' + esc(CR.rec) + '" oninput="CC.crGlobal()" style="width:100%"></div></div>' +
      '<datalist id="crFirm">' + Object.keys(firm).sort().map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist>' +
      '<datalist id="crBan">' + Object.keys(ban).sort().map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist>' +
      '<datalist id="crEmi">' + Object.keys(emi).sort().map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist>' +
      '<div style="overflow-x:auto;margin:10px -4px 0;padding:0 4px"><table style="border-collapse:collapse;font-size:13px"><thead><tr><th></th>' + COLS.map(function (c) { return '<th style="text-align:left;padding:4px 3px;white-space:nowrap">' + c[1] + '</th>'; }).join('') + '<th></th></tr></thead><tbody>' +
      CR.filas.map(function (f, i) {
        var mal = f.dup ? ' style="background:rgba(229,72,77,.12)"' : '';
        return '<tr' + mal + '><td style="padding:2px 4px;color:#888">' + (f.arch != null ? '📎' : (i + 1)) + '</td>' + COLS.map(function (c) {
          var k = c[0], v = f[k], inval = (k === 'ven' && f.ven && !parseFecha(f.ven)) || (k === 'imp' && f.imp && parseImporte(f.imp) == null) || (k === 'cui' && f.cui && !cuitOk(f.cui));
          var lista = k === 'cli' ? ' list="crFirm"' : k === 'ban' ? ' list="crBan"' : k === 'emi' ? ' list="crEmi"' : '';
          return '<td style="padding:2px"><input data-i="' + i + '" data-k="' + k + '" value="' + esc(v) + '"' + lista + ' autocomplete="off"' + (k === 'imp' || k === 'num' ? ' inputmode="decimal"' : '') +
            ' placeholder="' + (k === 'ven' ? 'dd/mm/aa' : '') + '" style="width:' + c[2] + 'px;padding:6px;' + (inval ? 'border:1px solid #e5484d;' : '') + '" oninput="CC.crIn(this)" onchange="CC.crCambio(this)" onkeydown="CC.crTecla(event,this)" onpaste="CC.crPeg(event,this)"></td>';
        }).join('') + '<td>' + tachoBtn('CC.crQuitar(' + i + ')', 'Quitar fila', '') + '</td></tr>' +
          (f.adv.length || f.dup ? '<tr><td></td><td colspan="8" style="font-size:12px;color:#d98a00;padding:0 3px 4px">' + esc((f.dup ? ['Ya está cargado (mismo banco, número e importe): no se va a guardar'] : []).concat(f.adv).join(' · ')) + '</td></tr>' : '');
      }).join('') + '</tbody></table></div>' +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:8px"><button class="chip" style="text-transform:none" onclick="CC.crMas()">＋ Fila</button><b id="crTot" style="margin-left:auto">' + n + ' cheque' + (n === 1 ? '' : 's') + ' · $ ' + fmt(tot) + '</b></div>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="CC.crGuardar()">Guardar cheques</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button></div>';
    var scroll = $('hoja').scrollTop;
    if ($('crCli') && $('hoja').className.indexOf('abierta') >= 0) $('hoja').innerHTML = h; else abrirHoja(h, true);
    $('hoja').scrollTop = scroll;
    if (foco) { var el = $('hoja').querySelector('input[data-i="' + foco[0] + '"][data-k="' + foco[1] + '"]'); if (el) el.focus(); }
  }
  function crGlobal() { CR.cli = vv('crCli'); CR.rec = vv('crRec'); }
  function crIn(el) { CR.filas[Number(el.dataset.i)][el.dataset.k] = el.value; }
  function crCambio(el) {
    var f = CR.filas[Number(el.dataset.i)], k = el.dataset.k, v = el.value.trim();
    if (k === 'ven') { var iso = parseFecha(v); f.ven = iso ? deIso(iso) : v; }
    if (k === 'imp') { var n = parseImporte(v); f.imp = n == null ? v : fmt(n); }
    if (k === 'cui') f.cui = cuitFmt(v);
    if (k === 'emi' && !f.cui) {     // el CUIT del emisor se recuerda de la vez anterior
      var p = C.cheques.filter(function (c) { return c.emisor_nombre === v && c.emisor_cuit; })[0]; if (p) f.cui = p.emisor_cuit;
    }
    f.dup = false; el.value = f[k];
    var mal = (k === 'ven' && f.ven && !parseFecha(f.ven)) || (k === 'imp' && f.imp && parseImporte(f.imp) == null) || (k === 'cui' && f.cui && !cuitOk(f.cui));
    el.style.border = mal ? '1px solid #e5484d' : '';
    var cu = $('hoja').querySelector('input[data-i="' + el.dataset.i + '"][data-k="cui"]'); if (cu) { cu.value = f.cui; cu.style.border = f.cui && !cuitOk(f.cui) ? '1px solid #e5484d' : ''; }
    var tt = 0, nn = 0; CR.filas.forEach(function (x) { var v = parseImporte(x.imp); if (v) { tt += v; nn++; } }); var tf = $('crTot'); if (tf) tf.textContent = nn + ' cheque' + (nn === 1 ? '' : 's') + ' · $ ' + fmt(tt);
  }
  function crTecla(e, el) {
    if (e.key !== 'Enter') return; e.preventDefault();
    var i = Number(el.dataset.i), k = el.dataset.k; crCambio(el);
    if (i === CR.filas.length - 1) CR.filas.push(filaVacia(CR.filas[i]));
    crPintar([i + 1, k]);
  }
  function crMas() { CR.filas.push(filaVacia(CR.filas[CR.filas.length - 1])); crPintar([CR.filas.length - 1, 'num']); }
  function crQuitar(i) { CR.filas.splice(i, 1); if (!CR.filas.length) CR.filas.push(filaVacia()); crPintar(); }
  function crPeg(e, el) {
    var t = (e.clipboardData || window.clipboardData).getData('text');
    if (!/[\t\n]/.test(t.trim())) return;       // un solo valor: pegado normal
    e.preventDefault(); crTexto(t, Number(el.dataset.i), el.dataset.k);
  }
  function crPegar() {
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(function (t) { if (!t.trim()) { toast('No hay nada copiado'); return; } crTexto(t, null); }).catch(function () { toast('Tocá una celda y pegá con Ctrl+V (o mantené apretado y Pegar)'); });
    } else toast('Tocá una celda y pegá con Ctrl+V');
  }
  // Pega filas de texto (Excel copia con tabuladores; el CSV con ; o ,). Reconoce encabezados si vienen; si no, usa el orden de la grilla.
  function crTexto(t, desdeFila, desdeCol) {
    var lineas = t.replace(/\r/g, '').split('\n').filter(function (l) { return l.trim(); });
    if (!lineas.length) return;
    var sep = lineas[0].indexOf('\t') >= 0 ? '\t' : (lineas[0].split(';').length > lineas[0].split(',').length ? ';' : ',');
    var filas = lineas.map(function (l) { return l.split(sep).map(function (x) { return x.trim().replace(/^"|"$/g, ''); }); });
    var orden = ['cli', 'num', 'ban', 'ven', 'imp', 'emi', 'cui'];
    var enc = filas[0].map(function (x) {
      x = norm(x);
      return /recep/.test(x) ? 'rec' : /cuit|cuil/.test(x) ? 'cui' : /emisor|libr/.test(x) ? 'emi' : /firmante|cliente|entrega/.test(x) ? 'cli' : /banco/.test(x) ? 'ban' : /venc|pago/.test(x) ? 'ven' : /import|monto/.test(x) ? 'imp' : /^n|nro|num|cheque/.test(x) ? 'num' : '';
    });
    var conEnc = enc.filter(Boolean).length >= 2;
    if (conEnc) filas.shift();
    else if (desdeCol) orden = orden.slice(orden.indexOf(desdeCol));
    else if (filas[0].length >= 8 && parseFecha(filas[0][0])) orden = ['rec'].concat(orden);      // como la hoja del Excel: recepción primero
    var cols = conEnc ? enc : orden;
    var nuevas = filas.map(function (c) {
      var f = filaVacia(); f.cli = ''; f.ban = '';
      c.forEach(function (v, j) { var k = cols[j]; if (!k) return;
        if (k === 'ven' || k === 'rec') { var iso = parseFecha(v); f[k] = k === 'rec' ? iso : (iso ? deIso(iso) : v); }
        else if (k === 'imp') { var n = parseImporte(v); f.imp = n == null ? v : fmt(n); }
        else if (k === 'cui') f.cui = cuitFmt(v); else f[k] = v; });
      return f;
    }).filter(function (f) { return f.num || f.imp || f.ven || f.emi; });
    if (!nuevas.length) { toast('No reconocí cheques en lo pegado'); return; }
    var vacia = CR.filas.every(function (f) { return !f.num && !f.imp && !f.ven && !f.emi; });
    if (desdeFila != null && !vacia) CR.filas.splice.apply(CR.filas, [desdeFila, 1].concat(nuevas)); else CR.filas = (vacia ? [] : CR.filas).concat(nuevas);
    crPintar(); toast(nuevas.length + ' fila' + (nuevas.length === 1 ? '' : 's') + ' pegada' + (nuevas.length === 1 ? '' : 's') + ': revisalas');
  }
  // --- foto / PDF / archivo
  function achicar(file) {
    return new Promise(function (ok, no) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var m = 1800, e = Math.min(1, m / Math.max(img.width, img.height)), cv = document.createElement('canvas');
        cv.width = Math.round(img.width * e); cv.height = Math.round(img.height * e); cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url); cv.toBlob(function (b) { b ? ok(b) : no(new Error('No pude preparar la imagen')); }, 'image/jpeg', 0.85);
      };
      img.onerror = function () { URL.revokeObjectURL(url); no(new Error('No pude abrir la imagen ' + file.name)); };
      img.src = url;
    });
  }
  function subir(blob, ext) {
    var path = IMP.uid() + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '.' + ext;
    return IMP.token().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/storage/v1/object/cheques/' + path, { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
    }).then(function (r) { if (!r.ok) throw new Error('No pude subir el archivo (' + r.status + ')'); return path; });
  }
  function leerIA(path) {
    return IMP.token().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/leer-cheques', { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: path }) });
    }).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'No pude leer el archivo'); return d; }); });
  }
  function crArchivos(lista) {
    var fs = Array.prototype.slice.call(lista || []); if (!fs.length) return;
    var i = 0, nuevas = [], fallas = [];
    function sig() {
      if (i >= fs.length) {
        CR.leyendo = '';
        if (nuevas.length) {
          var vacia = CR.filas.every(function (f) { return !f.num && !f.imp && !f.ven && !f.emi; });
          CR.filas = (vacia ? [] : CR.filas).concat(nuevas);
        }
        crPintar(); if (fallas.length) toast(fallas.join(' · ')); else toast(nuevas.length + ' cheque' + (nuevas.length === 1 ? '' : 's') + ' leído' + (nuevas.length === 1 ? '' : 's') + ': revisá cada dato antes de guardar');
        return;
      }
      var f = fs[i++]; CR.leyendo = 'Leyendo ' + f.name + ' (' + i + ' de ' + fs.length + ')…'; crPintar();
      var esTxt = /\.(csv|tsv|txt)$/i.test(f.name) || /^text\//.test(f.type);
      if (esTxt) { f.text().then(function (t) { crTexto(t, null); sig(); }); return; }
      var pdf = /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name);
      (pdf ? Promise.resolve(f) : achicar(f)).then(function (b) { return subir(b, pdf ? 'pdf' : 'jpg'); })
        .then(function (path) { return leerIA(path).then(function (d) { return [path, d]; }); })
        .then(function (r) {
          r[1].cheques.forEach(function (c) {
            var fl = filaVacia(); fl.cli = ''; fl.num = c.numero; fl.ban = c.banco; fl.ven = c.vencimiento ? deIso(c.vencimiento) : ''; fl.imp = c.importe != null ? fmt(c.importe) : '';
            fl.emi = c.emisor_nombre; fl.cui = c.emisor_cuit; fl.arch = r[0]; fl.adv = c.advertencias || [];
            if (!fl.ven) fl.adv.push('Falta el vencimiento'); nuevas.push(fl);
          });
        }).catch(function (e) { fallas.push(f.name + ': ' + (e.message || e)); }).then(sig);
    }
    sig();
  }
  function crGuardar() {
    crGlobal();
    var vacias = CR.filas.filter(function (f) { return f.num || f.imp || f.ven || f.emi || f.cli; }), malas = [];
    var existentes = {}; C.cheques.forEach(function (c) { if (c.numero) existentes[norm(c.banco) + '|' + c.numero + '|' + Number(c.importe)] = 1; });
    var filas = [], dup = 0;
    vacias.forEach(function (f, i) {
      var cli = (f.cli || CR.cli || '').trim(), ven = parseFecha(f.ven), imp = parseImporte(f.imp);
      if (!cli) malas.push('Falta el cliente'); else if (!ven) malas.push('Revisá el vencimiento de ' + (f.num || 'la fila ' + (i + 1))); else if (!(imp > 0)) malas.push('Revisá el importe de ' + (f.num || 'la fila ' + (i + 1)));
      else if (f.cui && !cuitOk(f.cui)) malas.push('CUIT incorrecto en ' + (f.num || 'la fila ' + (i + 1)));
      else if (f.num && existentes[norm(f.ban) + '|' + f.num + '|' + imp]) { f.dup = true; dup++; }
      else filas.push({ fecha_recepcion: parseFecha(f.rec) || CR.rec || hoyIso(), firmante: cli, numero: f.num || null, banco: (f.ban || '').trim() || null, vencimiento: ven, importe: imp,
                        emisor_nombre: (f.emi || '').trim() || null, emisor_cuit: f.cui ? cuitFmt(f.cui) : null, archivo_path: f.arch || null });
    });
    if (malas.length) { toast(malas[0] + (malas.length > 1 ? ' (y ' + (malas.length - 1) + ' más)' : '')); return; }
    if (dup) { crPintar(); if (!filas.length) { toast('Todos esos cheques ya estaban cargados'); return; } }
    if (!filas.length) { toast('No hay cheques para guardar'); return; }
    rest('cc_cheques', { metodo: 'POST', cuerpo: filas }).then(function () {
      cerrarHoja(); toast(filas.length + ' cheque' + (filas.length === 1 ? '' : 's') + ' guardado' + (filas.length === 1 ? '' : 's') + (dup ? ' · ' + dup + ' ya estaba' + (dup === 1 ? '' : 'n') : ''));
      C.filtro = 'cartera'; return cargarCheques().then(pintarCheques);
    }).catch(function (e) { toast(e.message || e); });
  }
  function verArchivo(path) {
    var w = window.open('', '_blank');
    IMP.token().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/storage/v1/object/sign/cheques/' + path, { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 300 }) });
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d.signedURL) throw new Error('No pude abrir el archivo');
      var u = CONFIG.supabase_url + '/storage/v1' + d.signedURL; if (w) w.location = u; else location.href = u;
    }).catch(function (e) { if (w) w.close(); toast(e.message || e); });
  }

  return { iniciar: iniciar, salir: salir, elegirCaja: elegirCaja, usuarios: usuarios, puedeElim: puedeElim, eliminarCaja: eliminarCaja, restaurarCaja: restaurarCaja, nivelCaja: nivelCaja, saldoCaja: saldoCaja, abrir: abrir, solapa: solapa, mesIr: mesIr, vistaMes: vistaMes, nuevoDia: nuevoDia, irDia: irDia, verDia: verDia, volver: volver,
           mov: mov, guardarMov: guardarMov, borrarMov: borrarMov, rendicion: rendicion, guardarRend: guardarRend, arqAbrir: arqAbrir, arqBill: arqBill, arqCalc: arqCalc, guardarArq: guardarArq, borrarArq: borrarArq,
           filtroCheq: filtroCheq, buscarCheq: buscarCheq, abrirFirm: abrirFirm, cheque: cheque, guardarCheque: guardarCheque, borrarCheque: borrarCheque,
           elegir: elegir, elegirTodos: elegirTodos, asignar: asignar, tipoOp: tipoOp, guardarOper: guardarOper, anularOper: anularOper, verOper: verOper,
           cajasVer: cajasVer, movVer: movVer, rendCambio: rendCambio, aceptar: aceptar, aceptarTodas: aceptarTodas, concepto: concepto, setConcepto: setConcepto, signo: signo, concCambio: concCambio, sug: sug, elegirSug: elegirSug, cerrarSug: cerrarSug, hint: hint, tecla: tecla, guardarFila: guardarFila, persona: persona, setPersona: setPersona, pegarMovs: pegarMovs, pegarVer: pegarVer, pegarCargar: pegarCargar,
           crAbrir: crAbrir, crGlobal: crGlobal, crIn: crIn, crCambio: crCambio, crTecla: crTecla, crMas: crMas, crQuitar: crQuitar, crPeg: crPeg, crPegar: crPegar, crArchivos: crArchivos, crGuardar: crGuardar, verArchivo: verArchivo,
           cuentas: cuentas, cuenta: cuenta, guardarCuenta: guardarCuenta, pdfOper: pdfOper, mandarPdf: mandarPdf };
})();
