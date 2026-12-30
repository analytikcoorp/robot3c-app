/**
 * Robot 3C · sección Importaciones (comex).
 * Habla directo con Supabase (Postgres). Para entrar usa el mismo token de Google que
 * ya se obtiene al iniciar sesión, así que no hay una segunda contraseña.
 * En el navegador solo va la clave PUBLICABLE; los permisos los decide la base (RLS).
 */
var IMP = (function () {
  var K = 'sb_sesion';
  var ses = null;                 // { access, refresh, exp, uid }
  var pendiente = null;           // promesa del login en curso
  var E = { estados: [], ops: [], perm: {}, filtro: 'curso', q: '', ok: false };

  try { ses = JSON.parse(localStorage.getItem(K) || 'null'); } catch (e) { ses = null; }

  function activo() { return !!(window.CONFIG && CONFIG.supabase_url && CONFIG.supabase_key); }
  function guardar(d) {
    ses = { access: d.access_token, refresh: d.refresh_token,
            exp: Date.now() + Math.max(60, (d.expires_in || 3600) - 60) * 1000,
            uid: (d.user && d.user.id) || (ses && ses.uid) };
    try { localStorage.setItem(K, JSON.stringify(ses)); } catch (e) {}
  }
  function pedirToken(grant, cuerpo) {
    return fetch(CONFIG.supabase_url + '/auth/v1/token?grant_type=' + grant, {
      method: 'POST', headers: { apikey: CONFIG.supabase_key, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo)
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d.access_token) throw new Error(d.error_description || d.msg || d.error || 'No pude entrar a la base');
      guardar(d); return d;
    });
  }
  function acceso() {
    if (ses && Date.now() < ses.exp) return Promise.resolve(ses.access);
    if (ses && ses.refresh)
      return pedirToken('refresh_token', { refresh_token: ses.refresh })
        .then(function (d) { return d.access_token; })
        .catch(function () { ses = null; try { localStorage.removeItem(K); } catch (e) {} throw new Error('sin_sesion'); });
    return Promise.reject(new Error('sin_sesion'));
  }
  function rest(ruta, op) {
    op = op || {};
    return acceso().then(function (tok) {
      var h = { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' };
      if (op.devolver) h.Prefer = 'return=representation';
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

  var TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function subir(ruta, bytes, tipo) {
    return acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/storage/v1/object/proformas/' + ruta, { method: 'POST',
        headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'x-upsert': 'false',
                   'Content-Type': tipo || TIPO_XLSX }, body: bytes });
    }).then(function (r) {
      if (r.ok) return;
      return r.json().then(function (e) { throw new Error(e.message || 'No pude subir el archivo'); });
    });
  }

  // ------------------------------------------------------------ ingreso
  /** Se llama con el token de Google apenas la persona inicia sesión. */
  function login(idToken) {
    if (!activo() || !idToken) return Promise.resolve();
    pendiente = pedirToken('id_token', { provider: 'google', id_token: idToken })
      .catch(function (e) { E.error = e.message; });
    return pendiente;
  }
  /** Muestra la opción del menú solo si la base reconoce a la persona y tiene un rol. */
  function iniciar() {
    if (!activo()) return;
    Promise.resolve(pendiente).then(function () {
      return Promise.all([rest('perfiles?select=rol,pantallas,alta,roles(es_admin,ve_dinero,puede_cargar)&user_id=eq.' + (ses && ses.uid)),
        rest('rpc/mis_permisos', { metodo: 'POST', cuerpo: {} })]);
    }).then(function (z) {
      var p = z[0], mp = z[1] || [];
      if (!p || !p.length) throw new Error('sin_perfil');
      var r = p[0].roles || {}, set = {};
      mp.forEach(function (k) { set[k] = true; });
      E.perm = { admin: !!r.es_admin, dinero: !!set.importes, set: set, cargar: mp.length > 0, alta: !!set['imp.alta'], pant: p[0].pantallas || null };
      E.ok = true;
      $('tImport').hidden = false; barraComex(true);
    }).catch(function () { E.ok = false; $('tImport').hidden = true; barraComex(false); });
  }
  /** ¿Puede hacer esta acción? (la base la exige igual; acá solo se ocultan los botones) */
  function can(k) { return !!(E.perm.admin || (E.perm.set && E.perm.set[k])); }
  // Pantallas que puede ver la persona (null = las que le da su rol). Caja y Mulc exigen además ver importes.
  function ve(k) {
    if (k === 'ord') return can('ord.cargar') || can('ord.aprobar');
    if (k === 'aut' || k === 'prov' || k === 'dash_caja') return ve('caja');
    if (E.perm.admin) return true;
    if ((k === 'caja' || k === 'mulc' || k === 'dash_mulc') && !E.perm.dinero) return false;
    if (!E.perm.pant) return true;
    return E.perm.pant.indexOf(k) >= 0;
  }
  function veDash() { return ve('dash_ops') || ve('dash_bcra') || ve('dash_mulc') || ve('dash_caja'); }
  function solOk(k) { return k === 'dash' ? veDash() : ve(k); }
  function primeraSol() { return ['dash', 'imp', 'caja', 'mulc'].filter(solOk)[0] || 'imp'; }
  function subOk(k) { return ve('dash_' + k); }
  // Accesos a Comex (pantalla Usuarios): la tabla invitaciones decide quién puede entrar y con qué rol
  function esAdmin() { return !!(E.ok && E.perm.admin); }
  function accesosLista() { return rest('rpc/comex_accesos', { metodo: 'POST', cuerpo: {} }); }
  function accesoAsignar(mail, rol, pant, alta, permisos) { return rest('rpc/comex_asignar', { metodo: 'POST', cuerpo: { p_email: mail, p_rol: rol, p_pantallas: pant, p_alta: !!alta, p_permisos: permisos || null } }); }
  function accesoQuitar(mail) { return rest('rpc/comex_quitar', { metodo: 'POST', cuerpo: { p_email: mail } }); }
  function salir() {
    ses = null; pendiente = null; E.ok = false;
    try { localStorage.removeItem(K); } catch (e) {}
    var b = $('tImport'); if (b) b.hidden = true;
    barraComex(false);
  }
  /** Atajo a Comex en la barra de abajo (solo para quien tiene acceso al módulo). */
  function barraComex(si) { var b = $('tComexBar'); if (b) b.hidden = !si; if (window.acomodarBarra) window.acomodarBarra(); }

  // ------------------------------------------------------------ utilidades
  function fmt(n) { return Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fecha(s) { return s ? deIso(s) : '—'; }

  // ------------------------------------------------------------ listado
  // Botón de la franja Comex: vuelve a traer los datos de la solapa en la que se está, sin cambiar de pantalla.
  var ACT = false;
  function actualizar() {
    if (ACT) return;
    if (OR.f && $('ordImp')) { toast('Guardá o cancelá la orden antes de actualizar'); return; }
    ACT = true;
    var ic = $('btnActIc'); if (ic) ic.style.animation = 'giro .8s linear infinite';
    Promise.resolve(abrir()).then(function () { toast('Datos actualizados'); }).catch(function (e) { toast(e.message || e); }).then(function () { ACT = false; });
  }
  function abrir(sol) {
    if (sol) E.sol = sol; else if (!E.sol) E.sol = 'dash';
    E.opsViejas = false;
    if (!solOk(E.sol)) E.sol = primeraSol();
    var s = $('vImport');
    s.innerHTML = '<div class="vacio">Cargando…</div>';
    cotCargar();
    return Promise.all([
      rest('estados?select=id,nombre,orden,es_final,activo&order=orden'),
      rest('operaciones?select=id,op_numero,eta,etd,fecha_arribo,transporte,flete_interno,declarado_bcra,bcra_presentacion_id,fob_imponible,estado_id,estado:estados(nombre,orden,es_final),' +
           'pedido:pedidos(codigo_interno,producto,trader_id,importador_id,proveedor_id,proveedor:proveedores(nombre),importador:importadores(nombre))' +
           '&order=creado_en.desc'),
      E.perm.dinero ? rest('v_bcra_estado_ops?select=operacion_id,alta_usd,cancelado_usd&limit=3000').catch(function () { return []; }) : Promise.resolve([]),
      rest('v_plazos_aduana?select=*&limit=500').catch(function () { return []; })
    ]).then(function (r) { E.estados = r[0]; E.ops = r[1]; E.bc = {}; (r[2] || []).forEach(function (x) { E.bc[x.operacion_id] = x; }); E.pz = {}; (r[3] || []).forEach(function (x) { E.pz[x.operacion_id] = x; }); if (E.sol === 'caja') return caja(); if (E.sol === 'aut') return aut(); if (E.sol === 'ord') return ord(); if (E.sol === 'prov') return prov(); if (E.sol === 'pext') return pext(); if (E.sol === 'req') return req(); if (E.sol === 'mulc') return mulc(); if (E.sol === 'imp') return pintar(); return dash(); })
      .catch(function (e) {
        s.innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion'
          ? 'Cerrá sesión y volvé a entrar para conectar Comex.' : e.message) + '</div>';
      });
  }
  // estado de la cancelación BCRA de una operación: alta (FOB imponible o total FOB) contra lo cancelado por transferencias al exterior
  function bcraEst(opId, extra) {
    var x = (E.bc || {})[opId]; if (!x) return null;
    var alta = Number(x.alta_usd || 0), canc = Number(x.cancelado_usd || 0) + Number(extra || 0), resto = alta - canc;
    return { alta: alta, canc: canc, resto: resto, est: canc <= 0.005 ? 'sin' : (resto <= 0.01 ? 'total' : 'parcial') };
  }
  // tacho de basura (outline, rojo): el único símbolo para borrar en toda la app
  var TACHO_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>';
  function tachoBtn(onclick, titulo, estilo) { return '<button type="button" title="' + titulo + '" aria-label="' + titulo + '" style="background:none;border:0;padding:6px;line-height:0;cursor:pointer;color:#e5484d;' + (estilo || '') + '" onclick="' + onclick + '">' + TACHO_SVG + '</button>'; }
  function descartarBtn(onclick) { return tachoBtn(onclick, 'Descartar'); }
  // franja del título de Comex: igual en todas las solapas; el menú (☰) solo para el administrador
  function cabComex(extra, pie) {
    var bt = 'width:44px;height:44px;border-radius:50%;border:0.5px solid rgba(255,255,255,.45);background:rgba(255,255,255,.12);color:#fff;display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer;line-height:1;text-transform:none;flex:0 0 auto';
    // la franja Comex y las cotizaciones quedan fijas arriba al scrollear (main es el que scrollea; el margen negativo come el respiro de la sección)
    return '<div style="position:sticky;top:0;z-index:4;background:var(--bg);margin:-24px 0 2px;padding:24px 0 2px">' +
      '<div style="background:#1E3A5F;border-radius:14px;padding:14px;display:flex;align-items:center;gap:8px;margin:0 0 10px">' +
      '<div style="flex:1;min-width:0"><div style="font-size:26px;font-weight:800;line-height:1.1;color:#fff">Comex</div><div style="width:36px;height:3px;border-radius:2px;background:#fff;margin-top:5px;opacity:.9"></div></div>' +
      (extra || '').split('%BT%').join(bt) +
      '<button type="button" title="Calculadora" aria-label="Calculadora" style="' + bt + ';font-size:22px" onclick="IMP.calc()"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2"/><rect x="8" y="6" width="8" height="3.5" rx="0.6"/><path d="M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01"/></svg></button>' +
      (can('imp.alta') ? '<button type="button" title="Nueva operación" aria-label="Nueva operación" style="' + bt + ';font-size:22px" onclick="IMP.nueva()"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M12 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v5"/><path d="M16 19h6M19 16v6"/></svg></button>' : '') +
      '<button type="button" id="btnAct" title="Actualizar datos" aria-label="Actualizar datos" style="' + bt + '" onclick="IMP.actualizar()"><svg id="btnActIc" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.5-4.4L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.5 4.4L20 15.5"/><path d="M20 20v-4.5h-4.5"/></svg></button>' +
      '<button type="button" title="Menú" aria-label="Menú" style="' + bt + ';font-size:22px" onclick="IMP.menu()">☰</button></div>' +
      '<div id="cotStrip" style="margin:-4px 0 8px">' + cotHtml() + '</div>' + (pie || '') + '</div>';
  }
  // ------------------------------------------------------------ mini calculadora (hoja desde el botón 🧮 de la franja Comex)
  var CALC = { e: '', r: '', cv: 'venta' };
  function calcNum(v) { return Number(v).toLocaleString('es-AR', { maximumFractionDigits: 6 }); }
  function calcEval() {
    var x = CALC.e.replace(/×/g, '*').replace(/÷/g, '/');
    if (!x || !/^[0-9+\-*\/.() ]+$/.test(x)) return null;
    x = x.replace(/[+\-*\/.]+$/, '');
    try { var v = Function('"use strict";return (' + x + ')')(); return isFinite(v) ? v : null; } catch (e) { return null; }
  }
  function calcPintar() {
    var v = calcEval(), e = $('calcExp'), r = $('calcRes');
    if (e) e.textContent = CALC.e ? CALC.e.replace(/\./g, ',').replace(/\*/g, '×').replace(/\//g, '÷') : ' ';
    if (r) r.textContent = v == null ? (CALC.e ? '…' : '0') : calcNum(v);
    var c = $('calcCV'); if (c) c.textContent = CALC.cv === 'venta' ? 'Venta' : 'Compra';
  }
  function calcTecla(t) {
    if (t === 'C') CALC.e = '';
    else if (t === '⌫') CALC.e = CALC.e.slice(0, -1);
    else if (t === '=') { var v = calcEval(); if (v != null) CALC.e = String(Math.round(v * 1e8) / 1e8); }
    else if (t === '%') {
      // 200 + 10 % = 220 (el % es sobre lo anterior); solo, 10 % = 0,1
      var pm = CALC.e.match(/^(.*[0-9)])([+\-])(\d+\.?\d*)$/), base = pm ? (function () { var g = CALC.e; CALC.e = pm[1]; var r = calcEval(); CALC.e = g; return r; })() : null;
      if (pm && base != null) CALC.e = pm[1] + pm[2] + '(' + Math.round(base * Number(pm[3])) / 100 + ')';
      else if (/[0-9)]$/.test(CALC.e)) CALC.e += '/100';
    }
    else if (t === ',') { var u = CALC.e.split(/[+\-*\/()]/).pop(); if (u.indexOf('.') < 0) CALC.e += u === '' ? '0.' : '.'; }
    else if (/[+\-×÷]/.test(t)) { var o = t === '×' ? '*' : t === '÷' ? '/' : t; if (!CALC.e && o !== '-') return; CALC.e = CALC.e.replace(/[+\-*\/]$/, '') + o; }
    else CALC.e += t;
    calcPintar();
  }
  function calcCot(f) {
    var x = (COT.d || []).filter(function (r) { return r.fuente === f; })[0]; if (!x) { toast('Todavía no hay cotización cargada'); return; }
    var v = String(Number(CALC.cv === 'venta' ? x.venta : x.compra));
    if (/[0-9.)]$/.test(CALC.e)) CALC.e += '*';
    CALC.e += v; calcPintar();
  }
  function calcCV() { CALC.cv = CALC.cv === 'venta' ? 'compra' : 'venta'; calcPintar(); }
  function calc() {
    var kb = 'touch-action:manipulation;-webkit-user-select:none;user-select:none;height:48px;border-radius:12px;border:1px solid var(--line,#d5deea);background:var(--card,#fff);font-size:20px;font-weight:700;color:inherit;cursor:pointer;padding:0;text-transform:none';
    var op = kb + ';background:var(--card-2,#eaf2fc);color:var(--accent,#3f5a80)', ch = 'touch-action:manipulation;-webkit-user-select:none;user-select:none;flex:1;min-width:0;height:34px;border-radius:10px;border:1px solid var(--line,#d5deea);background:var(--card-2,#eaf2fc);font-size:12.5px;font-weight:700;color:var(--accent,#3f5a80);cursor:pointer;padding:0 4px;text-transform:none';
    var teclas = [['C', op], ['⌫', op], ['%', op], ['÷', op], ['7'], ['8'], ['9'], ['×', op], ['4'], ['5'], ['6'], ['-', op], ['1'], ['2'], ['3'], ['+', op], ['0'], [','], ['(', op], [')', op]];
    var h = '<div style="touch-action:manipulation;max-width:100%;overflow-x:hidden"><h2 class="vt" style="display:flex;align-items:center;gap:8px">Calculadora' + CRUZ + '</h2>' +
      '<div style="background:var(--card-2,#f3f8ff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:8px 12px;text-align:right;margin-bottom:8px;overflow:hidden">' +
      '<div id="calcExp" style="font-size:14px;color:#5b7fa8;min-height:20px;overflow-wrap:anywhere"> </div><div id="calcRes" style="font-size:30px;font-weight:800;line-height:1.2;overflow-wrap:anywhere">0</div></div>' +
      '<div style="display:flex;gap:6px;margin-bottom:8px;align-items:center"><button style="' + ch + ';flex:0 0 64px" onclick="IMP.calcCV()" id="calcCV">Venta</button>' +
      '<button style="' + ch + '" onclick="IMP.calcCot(\'oficial\')">Oficial</button><button style="' + ch + '" onclick="IMP.calcCot(\'bna_divisa\')">BNA divisa</button><button style="' + ch + '" onclick="IMP.calcCot(\'blue\')">Blue</button></div>' +
      '<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px">' + teclas.map(function (k) { return '<button style="' + (k[1] || kb) + '" onclick="IMP.calcTecla(\'' + k[0] + '\')">' + k[0] + '</button>'; }).join('') +
      '</div><button style="' + kb + ';width:100%;margin-top:6px;background:var(--accent,#3f5a80);color:#fff;border:0" onclick="IMP.calcTecla(\'=\')">=</button>' +
      '<div class="ped-sub" style="margin:8px 2px 0">Los botones Oficial, BNA divisa y Blue insertan la cotización (Venta o Compra, según el botón de la izquierda).</div></div>';
    $('hoja').innerHTML = h;
    $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
    calcPintar();
  }
  // cotización del dólar: oficial (minorista) y Banco Nación divisa. La función 'cotizaciones' trae los valores y los guarda; acá solo se leen
  var COT = { d: null, t: 0 };
  function cotHtml() {
    if (!COT.d || !COT.d.length) return '';
    var nom = { oficial: 'Oficial', bna_divisa: 'BNA divisa', blue: 'Blue' }, ord = ['oficial', 'bna_divisa', 'blue'];
    var ch = 'flex:1 1 0;min-width:0;border:1px solid var(--line,#d5deea);border-radius:10px;background:var(--card,#fff);padding:5px 7px;font-size:11.5px;line-height:1.35;white-space:nowrap;overflow:hidden;cursor:pointer';
    return '<div style="display:flex;flex-wrap:nowrap;gap:6px">' + ord.map(function (f) {
      var x = COT.d.filter(function (r) { return r.fuente === f; })[0]; if (!x) return '';
      return '<div role="button" title="Tocá para actualizar" onclick="IMP.cotActualizar()" style="' + ch + '"><div style="font-weight:700;color:#5b7fa8;font-size:10.5px;letter-spacing:.03em;text-transform:uppercase;overflow:hidden;text-overflow:ellipsis">' + nom[f] + ' · ' + esc(String(x.fecha).split('-').reverse().slice(0, 2).join('/')) + '</div>' +
        '<div>Compra <b>' + fmt(x.compra) + '</b></div><div>Venta <b>' + fmt(x.venta) + '</b></div></div>';
    }).join('') + '</div>';
  }
  function cotPintar() { var e = $('cotStrip'); if (e) e.innerHTML = cotHtml(); }
  // tocar un cuadro fuerza la actualización (sin esperar los 5 minutos)
  function cotActualizar() {
    var e = $('cotStrip'); if (e) e.style.opacity = '.5';
    fetch(CONFIG.supabase_url + '/functions/v1/cotizaciones', { method: 'POST', headers: { apikey: CONFIG.supabase_key, 'Content-Type': 'application/json' }, body: '{"forzar":true}' })
      .then(function (r) { return r.json(); })
      .then(function (j) { return rest('v_cotizaciones?select=fuente,fecha,compra,venta').then(function (r) { COT.d = r || []; COT.t = Date.now(); cotPintar(); if (e) e.style.opacity = ''; toast(j && j.errores && j.errores.length ? 'No pude actualizar todo: ' + j.errores.join(' · ') : 'Cotizaciones actualizadas'); }); })
      .catch(function () { if (e) e.style.opacity = ''; toast('No pude actualizar las cotizaciones'); });
  }
  function cotCargar() {
    if (Date.now() - COT.t < 120000) return;
    COT.t = Date.now();
    rest('v_cotizaciones?select=fuente,fecha,compra,venta').then(function (r) { COT.d = r || []; cotPintar(); }).catch(function () {});
    fetch(CONFIG.supabase_url + '/functions/v1/cotizaciones', { method: 'POST', headers: { apikey: CONFIG.supabase_key, 'Content-Type': 'application/json' }, body: '{}' })
      .then(function () { return rest('v_cotizaciones?select=fuente,fecha,compra,venta'); }).then(function (r) { COT.d = r || []; cotPintar(); }).catch(function () {});
  }
  // con Comex abierto en pantalla se refresca cada 5 minutos; al volver a la app también (en segundo plano el reloj se frena)
  function cotVigia() {
    var visible = function () { return E.ok && !document.hidden && $('cotStrip') && $('cotStrip').offsetParent !== null; };
    setInterval(function () { if (visible()) { COT.t = 0; cotCargar(); } }, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', function () { if (visible()) cotCargar(); });
  }
  cotVigia();
  // rezago: 60 días corridos desde la llegada a depósito fiscal; vence pronto: los 10 días anteriores
  function diasEnDeposito(o) {
    if (!o.estado || o.estado.nombre !== 'En depósito fiscal') return null;
    if (!o.fecha_arribo) return null;
    var hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
    return Math.max(0, Math.floor((Date.parse(hoy) - Date.parse(o.fecha_arribo)) / 864e5));
  }
  // datos de rezago de una operación en depósito fiscal: arribo, días corridos y fecha en que entra en rezago (60 días desde el arribo)
  function rezagoDatos(o) {
    if (!o.estado || o.estado.nombre !== 'En depósito fiscal') return null;
    if (!o.fecha_arribo) return { t: 'Sin fecha de arribo a depósito fiscal · no se puede calcular el rezago', col: '#d98a00' };
    var d = diasEnDeposito(o), lim = new Date(Date.parse(o.fecha_arribo) + 60 * 864e5).toISOString().slice(0, 10), base = 'Arribo ' + fecha(o.fecha_arribo) + ' · ' + d + ' días';
    if (d >= 60) return { t: base + ' · <b style="color:var(--bad)">En rezago</b> desde el ' + fecha(lim) + ' (' + (d - 60) + ' d. de rezago)', col: '#475569' };
    if (d >= 50) return { t: base + ' · <b>Rezago en ' + (60 - d) + ' d.</b> (' + fecha(lim) + ')', col: '#d98a00' };
    return { t: base + ' · rezago el ' + fecha(lim) + ' (faltan ' + (60 - d) + ' d.)', col: '' };
  }
  function catRezago(o) { if (o.estado && o.estado.nombre === 'En depósito fiscal' && !o.fecha_arribo) return 'sinf'; var d = diasEnDeposito(o); return d == null ? null : d >= 60 ? 'rez' : d >= 50 ? 'pron' : 'dep'; }
  // lo más urgente de una operación para la franja y el título de la tarjeta; lo otro queda como dato secundario
  function urgenciaOp(o) {
    var opId = o.id, x = (E.pz || {})[opId], z = x ? pzTxt(x) : null, d = diasEnDeposito(o), bc = null, main = null;
    if (E.perm.dinero) { var b = bcraEst(opId); if (b && b.est !== 'sin') bc = b.est === 'total' ? { t: 'BCRA cancelada', col: 'var(--ok,#2e9e5b)' } : { t: 'BCRA parcial · resta ' + fmt(b.resto), col: '#d98a00' }; }
    if (d != null && d >= 60) main = { t: 'En rezago · ' + d + ' días', col: '#e5484d' };
    else if (z && z.d < 0) main = { t: (z.alm ? 'Almac. vencido' : 'Aduana vencida'), col: z.col };
    else if (d != null && d >= 50) main = { t: 'Rezago en ' + (60 - d) + ' d.', col: '#d98a00' };
    else if (z) main = { t: (z.alm ? 'Almac. ' : 'Aduana ') + (z.d === 0 ? 'vence hoy' : z.d + ' d.h.'), col: z.col };
    if (!main && catRezago(o) === 'sinf') main = { t: 'Sin fecha de arribo', col: '#d98a00' };
    if (main) return { t: main.t, col: main.col, t2: bc ? bc.t : '', col2: bc ? bc.col : '' };
    if (bc) return { t: bc.t, col: bc.col, t2: '', col2: '' };
    return { t: '', col: 'var(--line,#d5deea)', t2: '', col2: '' };
  }
  // orden dentro de un estado: rezago (el más atrasado primero), plazo vencido, vence pronto, el resto
  function rangoUrg(o) {
    var d = diasEnDeposito(o), x = (E.pz || {})[o.id];
    if (d != null && d >= 60) return [0, -d];
    if (x && Number(x.dias_restantes) < 0) return [1, Number(x.dias_restantes)];
    if (d != null && d >= 50) return [2, -d];
    if (catRezago(o) === 'sinf') return [2, 0];
    return [3, 0];
  }
  function bcraMarca(opId) {
    if (!E.perm.dinero) return '';
    var b = bcraEst(opId); if (!b || b.est === 'sin') return '';
    return b.est === 'total'
      ? '<span class="badge" style="background:var(--ok,#2e9e5b);color:#fff">BCRA cancelada</span>'
      : '<span class="badge" style="background:#d98a00;color:#fff">BCRA parcial · resta ' + fmt(b.resto) + '</span>';
  }
  // plazos de aduana: 15 días hábiles desde el arribo a depósito fiscal; luego 1 mes (terrestre/aérea) o 3 (marítima) desde la IDA4
  function pzTxt(x) {
    var d = Number(x.dias_restantes), alm = x.plazo_vigente === 'almacenamiento', n = Math.abs(d);
    var que = alm ? 'Depósito de almacenamiento' : 'Despacho a plaza';
    var t = d < 0 ? 'vencido hace ' + n + ' día' + (n === 1 ? '' : 's') + ' háb.' : d === 0 ? 'vence hoy' : 'vence en ' + d + ' día' + (d === 1 ? '' : 's') + ' háb.';
    var col = d < 0 ? '#e5484d' : d <= 2 ? '#e5484d' : d <= 5 ? '#d98a00' : d <= 10 ? '#b59a00' : '#5b7fa8';
    return { que: que, t: t, col: col, d: d, alm: alm };
  }
  function pzMarca(opId) {
    var x = (E.pz || {})[opId]; if (!x) return '';
    var z = pzTxt(x);
    return '<span class="badge" style="background:' + z.col + ';color:#fff" title="' + esc(z.que + ' · ' + fecha(x.vence)) + '">' + (z.alm ? 'Almac. ' : 'Aduana ') + (z.d < 0 ? 'vencida' : z.d === 0 ? 'vence hoy' : z.d + ' d.h.') + '</span>';
  }
  function pzFicha(opId) {
    var x = (E.pz || {})[opId]; if (!x) return '';
    var z = pzTxt(x), mu = x.multa_estimada_usd != null ? ' · multa 1% estimada USD ' + fmt(Number(x.multa_estimada_usd)) : '';
    return '<div style="margin-top:8px;padding:8px 10px;border-radius:10px;border:1px solid ' + z.col + ';color:' + z.col + ';font-size:13px;font-weight:600">' + esc(z.que) + ': ' + z.t + ' (' + fecha(x.vence) + ')' + mu +
      (z.alm || !x.ida4_fecha ? '' : '') + '</div>';
  }
  // la navegación entre pantallas está en el menú (☰) de la franja; arriba ya no hay botones de solapas
  function solapas() { return ''; }
  function solapa(k) {
    if (!solOk(k)) k = primeraSol();
    if (E.opsViejas && k !== 'ord') { abrir(k); return; }   // se aprobó una orden: las operaciones se vuelven a leer antes de mostrarlas
    E.sol = k;
    if (k === 'imp') pintar(); else if (k === 'caja') caja(); else if (k === 'aut') aut(); else if (k === 'ord') ord(); else if (k === 'prov') prov(); else if (k === 'pext') pext(); else if (k === 'req') req(); else if (k === 'mulc') mulc(); else dash();
  }
  // ------------------------------------------------------------ dashboard
  var DSUB = 'ops';
  // solapas con línea inferior (Informes, Facturas y ficha de la operación): items = [[clave, texto]], alClick(clave) = código del onclick
  function solapasLinea(items, act, alClick, extra) {
    var base = 'text-align:center;padding:10px ' + (items.length > 4 ? '2px' : '4px') + ';font-size:' + (items.length > 4 ? '13' : '14') + 'px;cursor:pointer;margin-bottom:-1px;border-bottom:3px solid transparent;color:var(--text-secondary,#5b6b80);flex:1;min-width:0;white-space:nowrap';
    return '<div role="tablist" style="display:flex;align-items:stretch;border-bottom:1px solid var(--line,#d5deea);margin:0 0 8px">' + items.map(function (k) {
      var on = k[0] === act;
      return '<span role="tab" aria-selected="' + on + '" style="' + base + (on ? ';color:#1E3A5F;font-weight:700;border-bottom-color:#1E3A5F' : '') + '"' + (on ? '' : ' onclick="' + alClick(k[0]) + '"') + '>' + k[1] + '</span>';
    }).join('') + (extra || '') + '</div>';
  }
  function subdash(act) {
    var t = [['ops', 'OPERACIONES'], ['caja', 'CAJA'], ['mulc', 'MULC'], ['bcra', 'BCRA']].filter(function (k) { return subOk(k[0]); });
    return solapasLinea(t, act, function (k) { return "IMP.dashSub('" + k + "')"; });
  }
  function dashSub(k) { DSUB = k; dash(); }
  function dash() { E.sol = 'dash'; if (!subOk(DSUB)) DSUB = ['ops', 'caja', 'mulc', 'bcra'].filter(subOk)[0] || 'ops'; if (DSUB === 'bcra') dashBcra(); else if (DSUB === 'mulc') dashMulc(); else if (DSUB === 'caja') dashCaja(); else dashOps(); }


  // ---- Dashboard › Caja: saldo por cuenta + envíos al exterior (los de la trade se abren por el proveedor que cancelan)
  var DC = { m: null };
  function dashCajaMes(v) { DC.m = v || ''; dashCaja(); }
  function dashCaja() {
    E.sol = 'dash';
    var cab = cabComex('', subdash('caja')) + solapas('dash');
    $('vImport').innerHTML = cab + '<div class="vacio">Calculando…</div>';
    Promise.all([rest('cuentas?select=id,nombre,moneda&activa=is.true&order=nombre'), rest('v_saldo_cuentas?select=id,saldo'),
      rest('envios_mulc?select=id,fecha,importe_usd,proveedor_id,trader_id,bcra_pendiente&order=fecha.desc&limit=3000'),
      rest('bcra_cancelaciones?select=envio_id,operacion_id,importe_usd&envio_id=not.is.null&limit=6000'),
      rest('proveedores?select=id,nombre&limit=3000'), rest('traders?select=id,nombre&limit=1000'),
      rest('operaciones?select=id,op_numero,pedido:pedidos(proveedor:proveedores(nombre))&limit=5000')]).then(function (r) {
      var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;min-width:0;overflow-wrap:anywhere';
      var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8', BOR = 'var(--bad)';
      var sal = {}; (r[1] || []).forEach(function (x) { sal[x.id] = Number(x.saldo); });
      var nP = {}, nT = {}, opsD = {};
      (r[4] || []).forEach(function (x) { nP[x.id] = x.nombre; }); (r[5] || []).forEach(function (x) { nT[x.id] = x.nombre; });
      (r[6] || []).forEach(function (o) { opsD[o.id] = o; });
      var can_ = {}; (r[3] || []).forEach(function (b) { (can_[b.envio_id] = can_[b.envio_id] || []).push(b); });
      var env = r[2] || [], meses = {}; env.forEach(function (e) { meses[String(e.fecha).slice(0, 7)] = 1; });
      var ml = Object.keys(meses).sort().reverse();
      if (DC.m === null) { var hoy = new Date().toISOString().slice(0, 7); DC.m = meses[hoy] ? hoy : (ml[0] || ''); }
      var lista = env.filter(function (e) { return !DC.m || String(e.fecha).slice(0, 7) === DC.m; });
      var tot = 0; lista.forEach(function (e) { tot += Number(e.importe_usd); });
      // trade: se abre por el proveedor de la operación que cada envío cancela; directo: por proveedor
      var tr = {}, trOrd = [], di = {}, diOrd = [], trTot = 0, hayTr = false;
      var sumar = function (mapa, orden, k, nom, e, usd, ops, sinBcra, mal) {
        if (!mapa[k]) { mapa[k] = { n: nom, usd: 0, ids: {}, ops: {}, l: [], sinB: 0, mal: !!mal }; orden.push(k); }
        var g = mapa[k]; g.usd += usd; g.ids[e.id] = 1; g.l.push({ f: e.fecha, u: usd });
        (ops || []).forEach(function (o) { if (o) g.ops[o] = 1; }); if (sinBcra) g.sinB++;
      };
      var trN = {};
      lista.forEach(function (e) {
        var imp = Number(e.importe_usd), cs = can_[e.id] || [];
        if (e.trader_id) {
          hayTr = true; trTot += imp; trN[e.trader_id] = nT[e.trader_id] || 'Trade';
          var asig = 0;
          cs.forEach(function (b) {
            var o = opsD[b.operacion_id], pv = o && o.pedido && o.pedido.proveedor ? o.pedido.proveedor.nombre : null, u = Number(b.importe_usd);
            asig += u; var k = pv ? mulcCanon(pv) : 'op:' + (o ? o.op_numero : b.operacion_id);
            sumar(tr, trOrd, k, (pv || (o ? 'OP ' + o.op_numero : 'Operación')).toUpperCase(), e, u, [o ? o.op_numero : null], false, false);
          });
          if (imp - asig > 0.01) sumar(tr, trOrd, '#sin', 'SIN PROVEEDOR ASIGNADO', e, imp - asig, [], false, true);
        } else {
          var pv2 = e.proveedor_id ? nP[e.proveedor_id] : null;
          sumar(di, diOrd, pv2 ? mulcCanon(pv2) : '#sin', (pv2 || 'SIN PROVEEDOR').toUpperCase(), e, imp, [], !cs.length || e.bcra_pendiente, !pv2);
        }
      });
      var ord_ = function (m, o) { return o.slice().sort(function (a, b) { return (m[a].mal - m[b].mal) || (m[b].usd - m[a].usd); }); };
      var lin = function (g, ultimo) {
        var ops = Object.keys(g.ops), ne = Object.keys(g.ids).length, col = g.mal ? BOR : 'inherit';
        var sub = (ops.length ? 'cancela OP ' + ops.join(', OP ') + ' · ' : '') + ne + (ne === 1 ? ' envío' : ' envíos') + (g.sinB ? ' · <b style="color:' + BOR + '">' + g.sinB + ' sin cancelación BCRA</b>' : '');
        return '<details style="padding:8px 12px;' + (ultimo ? '' : 'border-bottom:1px solid var(--line,#d5deea)') + '"><summary style="cursor:pointer;list-style:none"><div style="display:flex;justify-content:space-between;gap:8px"><b style="color:' + col + ';font-size:13px">' + esc(g.n) + '</b><b style="white-space:nowrap;color:' + col + '">' + fmt(g.usd) + '</b></div>' +
          '<div class="ped-sub" style="margin:2px 0 0">' + sub + ' · ver ▾</div></summary>' +
          g.l.slice().sort(function (a, b) { return String(b.f).localeCompare(String(a.f)); }).map(function (x) { return '<div class="ped-sub" style="display:flex;justify-content:space-between;margin:4px 0 0"><span>' + esc(fecha(x.f)) + '</span><span>' + fmt(x.u) + '</span></div>'; }).join('') + '</details>';
      };
      var cuentas = (r[0] || []).map(function (c) {
        return '<div style="' + rec + '"><div style="font-size:12px;font-weight:700;color:#5b7fa8">' + esc(c.nombre) + '</div><div style="font-size:20px;font-weight:800;margin-top:2px;color:' + ((sal[c.id] || 0) < 0 ? 'var(--bad,#e5484d)' : 'inherit') + '">' + fmt(sal[c.id] || 0) + '</div><div class="ped-sub" style="margin:0">' + esc(c.moneda) + '</div></div>';
      }).join('');
      var h = cab + '<div style="' + tit + ';margin:8px 0 6px">Saldo por cuenta</div><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">' + cuentas + '</div>' +
        '<div style="' + tit + ';margin:14px 0 6px">Envíos al exterior</div>' +
        cb('dcMes', [{ v: '', t: 'Todos los meses' }].concat(ml.map(function (k) { return { v: k, t: k.slice(5) + '/' + k.slice(0, 4) }; })), DC.m, "IMP.dashCajaMes(document.getElementById('dcMes').value)") +
        '<div style="' + rec + ';margin-top:8px"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><span style="font-size:22px;font-weight:800">' + fmt(tot) + '<span class="ped-sub" style="margin:0 0 0 6px;font-size:12px;font-weight:400">USD enviados</span></span><span class="ped-sub" style="margin:0">' + lista.length + (lista.length === 1 ? ' envío' : ' envíos') + '</span></div></div>';
      if (!lista.length) h += '<div class="vacio">No hay envíos en este período.</div>';
      if (hayTr) {
        var oT = ord_(tr, trOrd), nomT = Object.keys(trN).map(function (k) { return trN[k]; }).join(' · ').toUpperCase();
        h += '<div style="border:1px solid var(--line,#d5deea);border-radius:12px;overflow:hidden;margin-top:8px;background:var(--card,#fff)"><div style="background:#1E3A5F;color:#fff;padding:8px 12px;display:flex;justify-content:space-between;gap:8px"><b style="font-size:13px">' + esc(nomT) + ' · trade</b><b>' + fmt(trTot) + '</b></div>' +
          oT.map(function (k, i) { return lin(tr[k], i === oT.length - 1); }).join('') + '</div>';
      }
      if (diOrd.length) {
        var oD = ord_(di, diOrd);
        h += '<div style="border:1px solid var(--line,#d5deea);border-radius:12px;overflow:hidden;margin-top:8px;background:var(--card,#fff)">' + oD.map(function (k, i) { return lin(di[k], i === oD.length - 1); }).join('') + '</div>';
      }
      h += '<div class="ped-sub" style="margin:8px 2px 0">En rojo: envíos sin proveedor u OP asignada o sin cancelación BCRA. Los envíos a la trade se abren por el proveedor de la operación que cancelan.</div>';
      $('vImport').innerHTML = h;
    }).catch(function (e) { $('vImport').innerHTML = cab + '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }
  // ---- BCRA › saldos por razón social y por trade/proveedor: saldo inicial (con su fecha) + altas − bajas = saldo final
  var BCAL = '';
  function bcraAl(v) { BCAL = v || ''; dash(); }
  function bcraSaldosHtml(r, items) {
    // Los saldos los calcula la base (bcra_saldos_al): saldo inicial + altas + ajustes - bajas. Acá solo se muestran, con el detalle de cada movimiento.
    var hoy = new Date().toISOString().slice(0, 10), al = BCAL || hoy;
    var nImp = {}, nTr = {}, nPr = {};
    (r[0] || []).forEach(function (x) { nImp[x.id] = x.nombre; });
    (r[1] || []).forEach(function (x) { nTr[x.id] = x.nombre; });
    (r[2] || []).forEach(function (x) { nPr[x.id] = x.nombre; });
    var itm = {}; items.forEach(function (x) { itm[x.operacion_id] = (itm[x.operacion_id] || 0) + x.cantidad * x.precio_unit; });
    var opPor = {}; (r[6] || []).forEach(function (o) { opPor[o.id] = o; });
    var kOp = function (o) { var p = o.pedido || {}; return { imp: p.importador_id, tr: p.trader_id || null, pr: p.trader_id ? null : p.proveedor_id }; };
    var G = {}, N = function (x) { return Number(x) || 0; };
    r[3].forEach(function (x) {
      var k = x.importador_id + '|' + (x.trader_id || x.proveedor_id);
      G[k] = { imp: x.importador_id, n: x.trader_id ? nTr[x.trader_id] : nPr[x.proveedor_id], trade: !!x.trader_id, desde: x.desde, base: !x.sin_saldo_inicial,
        si: N(x.saldo_inicial_usd), ta: N(x.altas_usd), tj: N(x.ajustes_usd), tb: N(x.bajas_usd), sf: N(x.saldo_usd), altas: [], ajus: [], bajas: [] };
    });
    var dentro = function (g, f) { return f <= al && (!g.desde || f > g.desde); };
    (r[6] || []).forEach(function (o) {
      var k = kOp(o), g = G[k.imp + '|' + (k.tr || k.pr)], f = o.bcra_alta_fecha || o.etd; if (!g || !f || !dentro(g, f)) return;
      g.altas.push({ o: o, f: f, v: o.fob_imponible != null ? Number(o.fob_imponible) : (itm[o.id] || 0) });
    });
    (r[4] || []).forEach(function (a) {
      var g = G[a.importador_id + '|' + (a.trader_id || a.proveedor_id)]; if (g && dentro(g, a.fecha)) g.ajus.push(a);
    });
    (r[5] || []).forEach(function (c) {
      var o = c.operacion_id ? opPor[c.operacion_id] : null, imp, tr, pr;
      if (o) { var k = kOp(o); imp = k.imp; tr = k.tr; pr = k.pr; } else { imp = c.importador_id; tr = c.trader_id || null; pr = c.trader_id ? null : c.proveedor_id; }
      var g = G[imp + '|' + (tr || pr)]; if (g && dentro(g, c.fecha)) g.bajas.push({ o: o, c: c });
    });
    var porImp = {};
    Object.keys(G).forEach(function (k) {
      var g = G[k];
      if (Math.abs(g.sf) < 0.005 && Math.abs(g.si) < 0.005 && !g.ta && !g.tj && !g.tb) return;   // sin saldo ni movimientos: no se lista
      (porImp[g.imp] = porImp[g.imp] || []).push(g);
    });
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8';
    var sub = 'font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--muted,#6b7a90);margin-top:8px';
    var fila = function (a, b) { return '<div style="display:flex;justify-content:space-between;gap:8px;padding:2px 0"><span style="min-width:0;overflow-wrap:anywhere">' + a + '</span><span style="white-space:nowrap">' + b + '</span></div>'; };
    var tot = function (rot, v) { return '<div style="display:flex;justify-content:space-between;border-top:1px solid var(--line,#d5deea);padding-top:3px;margin-top:2px"><span>' + rot + '</span><b>' + v + '</b></div>'; };
    var opTxt = function (o) { return o ? (o.op_numero ? 'OP ' + esc(o.op_numero) : esc((o.pedido || {}).codigo_interno || 'Sin OP')) : 'A cuenta (pago a la vista)'; };
    var h = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin:8px 0 6px"><span style="' + tit + '">Saldos al BCRA · por razón social</span>' +
      '<label style="display:flex;align-items:center;gap:6px;font-size:12px">Al <input type="date" value="' + al + '" onchange="IMP.bcraAl(this.value)" style="font-size:13px;padding:3px 6px;border:1px solid var(--line,#d5deea);border-radius:8px"></label></div>';
    var imps = Object.keys(porImp).sort(function (a, b) { return String(nImp[a]).localeCompare(String(nImp[b]), 'es'); });
    if (!imps.length) h += '<div class="vacio">No hay saldos cargados.</div>';
    imps.forEach(function (ik) {
      var gs = porImp[ik].sort(function (a, b) { return String(a.n).localeCompare(String(b.n), 'es'); });
      var T = gs.reduce(function (t, g) { return t + g.sf; }, 0);
      h += '<div style="background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;overflow:hidden;margin-bottom:10px">' +
        '<div style="background:#1E3A5F;color:#fff;padding:8px 12px;display:flex;justify-content:space-between;align-items:baseline;gap:8px"><b style="letter-spacing:.04em;text-transform:uppercase">' + esc(nImp[ik] || 'Sin empresa') + '</b><span style="font-size:12px;opacity:.9;white-space:nowrap">Saldo final ' + fmt(T) + '</span></div>';
      gs.forEach(function (g) {
        h += '<details style="border-top:1px solid var(--line,#d5deea)"><summary style="cursor:pointer;list-style:none;padding:9px 12px"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><b style="min-width:0;overflow-wrap:anywhere">' + esc(g.n || '') + ' <span class="ped-sub" style="margin:0 0 0 4px;font-weight:400">' + (g.trade ? 'trade' : 'proveedor') + '</span></b><b style="white-space:nowrap;color:' + (g.sf < -0.005 ? 'var(--bad)' : 'inherit') + '">' + fmt(g.sf) + ' ▾</b></div>' +
          (g.base ? '' : '<div style="margin-top:3px"><span style="font-size:11px;background:#fff3c4;color:#6b5200;border-radius:6px;padding:1px 6px">Sin saldo inicial cargado</span></div>') + '</summary>' +
          '<div style="padding:0 12px 10px;font-size:13px">' +
          fila('Saldo inicial ' + (g.base ? 'al ' + esc(fecha(g.desde)) : '(sin saldo inicial)'), '<b>' + fmt(g.si) + '</b>') +
          '<div style="' + sub + '">Altas</div>' +
          (g.altas.length ? g.altas.sort(function (a, b) { return String(a.f).localeCompare(String(b.f)); }).map(function (a) {
            return '<div style="cursor:pointer" onclick="IMP.ficha(\'' + a.o.id + '\')">' + fila(opTxt(a.o) + ((a.o.pedido || {}).producto ? ' · ' + esc(a.o.pedido.producto) : '') + ' · ' + (a.o.bcra_alta_fecha ? 'alta ' : 'ETD ') + esc(fecha(a.f)), fmt(a.v)) + '</div>';
          }).join('') : '<div class="ped-sub" style="margin:2px 0">Sin altas en el período</div>') +
          tot('Subtotal altas', fmt(g.ta)) +
          (g.ajus.length || Math.abs(g.tj) > 0.005 ? '<div style="' + sub + '">Ajustes</div>' + g.ajus.sort(function (a, b) { return String(a.fecha).localeCompare(String(b.fecha)); }).map(function (a) {
            return fila(esc(fecha(a.fecha)) + (a.motivo ? ' · ' + esc(a.motivo) : ''), (Number(a.importe_usd) < 0 ? '(' + fmt(-Number(a.importe_usd)) + ')' : fmt(a.importe_usd)));
          }).join('') + tot('Subtotal ajustes', g.tj < 0 ? '(' + fmt(-g.tj) + ')' : fmt(g.tj)) : '') +
          '<div style="' + sub + '">Bajas</div>' +
          (g.bajas.length ? g.bajas.sort(function (a, b) { return String(a.c.fecha).localeCompare(String(b.c.fecha)); }).map(function (b) {
            return '<div' + (b.o ? ' style="cursor:pointer" onclick="IMP.ficha(\'' + b.o.id + '\')"' : '') + '>' + fila(esc(fecha(b.c.fecha)) + ' · ' + opTxt(b.o) + (b.c.nota ? ' · ' + esc(b.c.nota) : ''), '(' + fmt(b.c.importe_usd) + ')') + '</div>';
          }).join('') : '<div class="ped-sub" style="margin:2px 0">Sin bajas en el período</div>') +
          tot('Subtotal bajas', '(' + fmt(g.tb) + ')') +
          '<div style="display:flex;justify-content:space-between;margin-top:8px;padding:6px 8px;background:var(--bg,#eef2f8);border-radius:8px"><b>Saldo final al ' + esc(fecha(al)) + '</b><b>' + fmt(g.sf) + '</b></div></div></details>';
      });
      var bi = BCD.orden.indexOf(nImp[ik]), eb = BCD.emp && BCD.emp[nImp[ik]];
      if (can('bcra.presentar') && bi >= 0 && eb && eb.no.n) h += '<div style="padding:10px 12px;border-top:1px solid var(--line,#d5deea);display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="chip" style="padding:7px 14px;font-weight:700" onclick="IMP.presAbrir(' + bi + ')">Registrar presentación</button><span class="ped-sub" style="margin:0">' + eb.no.n + ' operaciones sin informar</span></div>';
      h += '</div>';
    });
    return h + '<div class="ped-sub" style="margin:0 2px 8px">El saldo final de cada trade o proveedor es el saldo inicial al último corte cargado, más las altas (FOB imponible de cada operación desde que sale de origen), más los ajustes, menos las bajas (transferencias que ingresan al MULC). Se calcula en la base para cualquier fecha; las contrapartes sin saldo ni movimientos no se listan.</div>';
  }
  // ---- DDJJ al BCRA: archivos de la carpeta "Transferencias" de Drive (se abren dentro de la app)
  var DJ = { arch: null, cargando: false };
  function ddjjLlamar(cuerpo) {
    return acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/ddjj-bcra', { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    });
  }
  function ddjjHtml() {
    return '<details style="' + 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:10px 0" ontoggle="if(this.open)IMP.ddjjCargar()">' +
      '<summary style="cursor:pointer;font-weight:800;font-size:14px">📂 DDJJ presentadas al BCRA<span class="ped-sub" style="margin:0 0 0 8px;font-weight:400">carpeta Transferencias</span></summary>' +
      '<div id="ddjjLista" style="margin-top:8px"><div class="ped-sub">Cargando…</div></div></details>';
  }
  function ddjjPintar() {
    var d = $('ddjjLista'); if (!d) return;
    var l = DJ.arch || [];
    if (!l.length) { d.innerHTML = '<div class="ped-sub">La carpeta no tiene archivos.</div>'; return; }
    d.innerHTML = '<div class="ped-sub" style="margin:0 0 4px">Más nuevos primero. Tocá un archivo para verlo.</div>' + l.map(function (a, i) {
      var pdf = /\.pdf$/i.test(a.nombre), dj = /^DetalleDeValidaci/i.test(a.nombre);
      return '<a href="#" onclick="IMP.ddjjAbrir(' + i + ');return false" style="display:flex;gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--line,#d5deea);color:inherit;text-decoration:none"><span style="flex:1;min-width:0;overflow-wrap:anywhere">' +
        esc(a.nombre) + '<div class="ped-sub" style="margin:0">' + esc(fecha(String(a.fecha).slice(0, 10))) + (dj ? ' · DDJJ' : '') + '</div></span><span style="color:var(--accent,#3f5a80)">' + (pdf ? 'Ver ›' : 'Bajar ›') + '</span></a>';
    }).join('');
  }
  function ddjjCargar() {
    if (DJ.arch || DJ.cargando) return;
    DJ.cargando = true;
    ddjjLlamar({ accion: 'listar' }).then(function (r) {
      return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'No pude leer la carpeta'); return j; });
    }).then(function (j) {
      DJ.arch = (j.archivos || []).sort(function (a, b) { return String(b.fecha).localeCompare(String(a.fecha)); }); DJ.cargando = false; ddjjPintar(); presArchOpc();
    }).catch(function (e) { DJ.cargando = false; var d = $('ddjjLista'); if (d) d.innerHTML = '<div class="ped-sub" style="color:var(--bad)">' + esc(e.message || e) + '</div>'; });
  }
  function ddjjAbrir(i) {
    var a = DJ.arch && DJ.arch[i]; if (!a) return;
    toast('Abriendo…');
    ddjjLlamar({ accion: 'descargar', file_id: a.id }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'No pude abrir el archivo'); });
      var nom = decodeURIComponent(r.headers.get('X-Nombre') || a.nombre), mime = r.headers.get('X-Mime') || a.mime || '';
      return r.blob().then(function (b) { docVisor(new Blob([b], { type: mime || b.type }), nom, mime || b.type); });
    }).catch(function (e) { toast(e.message || e); });
  }

  // ---- Registrar la presentación de una DDJJ al BCRA: marca como informadas las operaciones del período elegido
  var BCD = { emp: null, orden: [] };
  var PR = { nom: '', per: 0, sel: {}, ocupado: false };
  var PR_PER = [
    { t: '1.er trimestre 2026', d: '2026-01-01', h: '2026-03-31' }, { t: '2.º trimestre 2026', d: '2026-04-01', h: '2026-06-30' },
    { t: '3.er trimestre 2026', d: '2026-07-01', h: '2026-09-30' }, { t: '4.º trimestre 2026', d: '2026-10-01', h: '2026-12-31' },
    { t: 'Año 2027', d: '2027-01-01', h: '2027-12-31' }, { t: 'Año 2028', d: '2028-01-01', h: '2028-12-31' },
    { t: 'Todas las sin informar', d: '', h: '' }];
  function presCand() {
    var e = BCD.emp && BCD.emp[PR.nom]; if (!e) return [];
    var p = PR_PER[PR.per];
    return e.no.l.filter(function (x) { var d = String(x.o.etd || '').slice(0, 10); return !p.d || (d && d >= p.d && d <= p.h); })
      .sort(function (a, b) { return String(b.o.op_numero || '').localeCompare(String(a.o.op_numero || ''), 'es', { numeric: true }); });
  }
  function presSelTodo() { PR.sel = {}; presCand().forEach(function (x) { PR.sel[x.o.id] = true; }); }
  function presAbrir(i) {
    if (!can('bcra.presentar')) return;
    PR.nom = BCD.orden[i]; if (!PR.nom) return;
    PR.per = PR_PER.length - 1;
    for (var k = 0; k < PR_PER.length - 1; k++) { PR.per = k; if (presCand().length) break; PR.per = PR_PER.length - 1; }
    presSelTodo(); presPintar(); ddjjCargar();
  }
  function presPintar() {
    var din = !!E.perm.dinero, hoy = new Date().toISOString().slice(0, 10);
    var cab = cabComex('', subdash('bcra')) + solapas('dash');
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8';
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin-bottom:10px';
    var c = presCand();
    $('vImport').innerHTML = cab + '<div style="margin:10px 0"><a href="#" onclick="IMP.dashSub(\'bcra\');return false" style="color:var(--accent,#3f5a80);text-decoration:none">‹ Volver al Dashboard BCRA</a></div>' +
      '<div style="' + tit + ';margin:6px 0">Registrar presentación · ' + esc(PR.nom) + '</div>' +
      '<div style="' + rec + '"><div class="sub">Período (operaciones con ETD en el período)</div><select id="presPer" style="width:100%;box-sizing:border-box" onchange="IMP.presPeriodo(this.value)">' +
      PR_PER.map(function (p, i) { return '<option value="' + i + '"' + (i === PR.per ? ' selected' : '') + '>' + esc(p.t) + '</option>'; }).join('') + '</select>' +
      '<div class="sub" style="margin-top:8px">DDJJ presentada (carpeta Transferencias)</div><select id="presArch" style="width:100%;box-sizing:border-box"><option value="">Sin archivo (lo asocio después)</option></select>' +
      '<div class="sub" style="margin-top:8px">Fecha de presentación</div><input id="presFecha" type="date" value="' + hoy + '" style="width:100%;box-sizing:border-box;max-width:100%"></div>' +
      '<div id="presLista" style="' + rec + '"></div>' +
      '<div style="display:flex;gap:8px"><button id="presOk" class="chip" style="padding:9px 16px;font-weight:700" onclick="IMP.presConfirmar(this)">Confirmar presentación</button>' +
      '<button class="chip" style="padding:9px 16px" onclick="IMP.dashSub(\'bcra\')">Cancelar</button></div>';
    presLista(); presArchOpc();
  }
  function presLista() {
    var d = $('presLista'); if (!d) return;
    var c = presCand(), din = !!E.perm.dinero;
    if (!c.length) { d.innerHTML = '<div class="ped-sub">No hay operaciones sin informar con ETD en este período.</div>'; presTot(); return; }
    d.innerHTML = '<div style="font-weight:700;margin-bottom:4px">Operaciones del período · ' + c.length + '</div>' + c.map(function (x) {
      var o = x.o, p = o.pedido || {};
      return '<label style="display:flex;gap:8px;align-items:flex-start;padding:7px 0;border-top:1px solid var(--line,#d5deea)"><input type="checkbox" style="width:20px;height:20px;flex:none;margin:1px 0 0;padding:0"' + (PR.sel[o.id] ? ' checked' : '') + ' onchange="IMP.presMarcar(\'' + o.id + '\',this.checked)">' +
        '<span style="flex:1 1 0;min-width:0;overflow-wrap:break-word"><b>' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc(p.codigo_interno || 'Sin OP')) + '</b>' + (x.cp.n ? ' · ' + esc(x.cp.n) + (x.cp.t ? ' (trade)' : '') : '') +
        '<div class="ped-sub" style="margin:1px 0 0">' + esc(p.producto || '') + (o.etd ? ' · ETD ' + esc(fecha(String(o.etd).slice(0, 10))) : '') + '</div></span>' +
        (din ? '<b style="white-space:nowrap">USD ' + fmt(x.v) + (x.f ? '*' : '') + '</b>' : '') + '</label>';
    }).join('') + '<div id="presTot" style="border-top:1px solid var(--line,#d5deea);margin-top:4px;padding-top:6px;font-weight:700"></div>';
    presTot();
  }
  function presTot() {
    var t = $('presTot'), c = presCand().filter(function (x) { return PR.sel[x.o.id]; }), v = 0; c.forEach(function (x) { v += x.v; });
    if (t) t.textContent = 'Total: ' + c.length + ' operaciones · USD ' + fmt(v);
    var b = $('presOk'); if (b) b.disabled = !c.length;
  }
  function presPeriodo(v) { PR.per = Number(v) || 0; presSelTodo(); presLista(); }
  function presMarcar(id, on) { if (on) PR.sel[id] = true; else delete PR.sel[id]; presTot(); }
  function presArchOpc() {
    var s = $('presArch'); if (!s || !DJ.arch) return;
    var ant = s.value;
    s.innerHTML = '<option value="">Sin archivo (lo asocio después)</option>' + DJ.arch.map(function (a, i) { return '<option value="' + i + '">' + esc(a.nombre) + ' · ' + esc(fecha(String(a.fecha).slice(0, 10))) + '</option>'; }).join('');
    s.value = ant;
  }
  function presConfirmar(btn) {
    if (PR.ocupado) return;
    var ids = presCand().filter(function (x) { return PR.sel[x.o.id]; }).map(function (x) { return x.o.id; });
    if (!ids.length) { toast('No hay operaciones tildadas'); return; }
    var fe = ($('presFecha') || {}).value, ai = ($('presArch') || {}).value, a = ai !== '' && DJ.arch ? DJ.arch[Number(ai)] : null;
    if (!fe) { toast('Falta la fecha de presentación'); return; }
    PR.ocupado = true; if (btn) btn.disabled = true;
    rest('rpc/bcra_presentar', { metodo: 'POST', cuerpo: { p_ops: ids, p_periodo: PR_PER[PR.per].t, p_fecha: fe, p_archivo_id: a ? a.id : null, p_archivo_nombre: a ? a.nombre : null } }).then(function () {
      PR.ocupado = false; toast(ids.length + ' operaciones registradas como informadas');
      return abrir().then(function () { dashSub('bcra'); });
    }).catch(function (e) { PR.ocupado = false; if (btn) btn.disabled = false; toast(e.message || e); });
  }
  function presListaHtml() {
    var l = E.pres || []; if (!l.length) return '';
    var puede = can('bcra.presentar');
    return '<details style="background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:10px 0"><summary style="cursor:pointer;font-weight:800;font-size:14px">🗂 Presentaciones registradas<span class="ped-sub" style="margin:0 0 0 8px;font-weight:400">' + l.length + '</span></summary>' +
      l.map(function (x, i) {
        return '<div style="padding:8px 0;border-top:1px solid var(--line,#d5deea)"><b>' + esc(x.periodo) + '</b><div class="ped-sub" style="margin:1px 0 0">' + x.cantidad + ' op. · ' + esc(fecha(String(x.fecha).slice(0, 10))) + (x.creado_por_mail ? ' · ' + esc(x.creado_por_mail) : '') + '</div>' +
          '<div style="display:flex;gap:10px;margin-top:4px;align-items:center">' + (x.archivo_id ? '<a href="#" onclick="IMP.presVer(' + i + ');return false" style="color:var(--accent,#3f5a80)">' + esc(x.archivo_nombre || 'Ver DDJJ') + ' ›</a>' : '<span class="ped-sub" style="margin:0">Sin archivo asociado</span>') +
          (puede ? '<button class="chip" style="margin-left:auto;padding:3px 10px" onclick="IMP.presDeshacer(' + i + ')">Deshacer</button>' : '') + '</div></div>';
      }).join('') + '</details>';
  }
  function presVer(i) {
    var x = (E.pres || [])[i]; if (!x || !x.archivo_id) return;
    toast('Abriendo…');
    ddjjLlamar({ accion: 'descargar', file_id: x.archivo_id }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'No pude abrir el archivo'); });
      var nom = decodeURIComponent(r.headers.get('X-Nombre') || x.archivo_nombre || 'DDJJ'), mime = r.headers.get('X-Mime') || '';
      return r.blob().then(function (b) { docVisor(new Blob([b], { type: mime || b.type }), nom, mime || b.type); });
    }).catch(function (e) { toast(e.message || e); });
  }
  function presDeshacer(i) {
    var x = (E.pres || [])[i]; if (!x || !can('bcra.presentar')) return;
    if (!window.confirm('¿Deshacer la presentación "' + x.periodo + '"? Sus ' + x.cantidad + ' operaciones vuelven a "Sin informar".')) return;
    rest('rpc/bcra_deshacer', { metodo: 'POST', cuerpo: { p_id: x.id } }).then(function (n) {
      toast(n + ' operaciones vuelven a Sin informar');
      return abrir().then(function () { dashSub('bcra'); });
    }).catch(function (e) { toast(e.message || e); });
  }
  function bcraEx(el) { var x = el.querySelector('.bcraEx'); if (x) x.style.display = x.style.display === 'none' ? 'block' : 'none'; }
  function bcraSub(el) { var n = el.nextElementSibling; if (!n) return; var ab = n.style.display === 'none'; n.style.display = ab ? 'block' : 'none'; var f = el.querySelector('.bcraFl'); if (f) f.textContent = ab ? '▴' : '▾'; }
  function dashBcra() {
    E.sol = 'dash';
    var din = !!E.perm.dinero;
    var cab = cabComex('', subdash('bcra')) + solapas('dash');
    $('vImport').innerHTML = cab + '<div class="vacio">Calculando…</div>';
    Promise.all([rest('operacion_items?select=operacion_id,cantidad,precio_unit&limit=10000'),
      din ? Promise.all([rest('importadores?select=id,nombre'), rest('traders?select=id,nombre'), rest('proveedores?select=id,nombre&limit=2000'),
        rest('rpc/bcra_saldos_al', { metodo: 'POST', cuerpo: { p_fecha: BCAL || new Date().toISOString().slice(0, 10) } }),
        rest('bcra_ajustes?select=importador_id,trader_id,proveedor_id,fecha,importe_usd,motivo&limit=5000'),
        rest('bcra_cancelaciones?select=operacion_id,importador_id,trader_id,proveedor_id,fecha,importe_usd,nota&limit=10000'),
        rest('operaciones?select=id,op_numero,etd,bcra_alta_fecha,fob_imponible,pedido:pedidos(codigo_interno,producto,importador_id,trader_id,proveedor_id)&limit=10000'),
        rest('bcra_presentaciones?select=id,periodo,fecha,archivo_id,archivo_nombre,cantidad,creado_por_mail,creado_en&anulada_en=is.null&order=fecha.desc,creado_en.desc&limit=200').catch(function () { return []; })]).catch(function () { return null; }) : Promise.resolve(null)]).then(function (rr) {
      var items = rr[0], saldosR = rr[1];
      E.pres = (rr[1] && rr[1][7]) || []; E.presMap = {}; E.pres.forEach(function (x) { E.presMap[x.id] = x; });
      var fob = {}; items.forEach(function (x) { fob[x.operacion_id] = (fob[x.operacion_id] || 0) + x.cantidad * x.precio_unit; });
      var trNom = {}; ((rr[1] && rr[1][1]) || []).forEach(function (t) { trNom[t.id] = t.nombre; });
      var emp = {}, orden = [], T = { si: { n: 0, v: 0, f: 0 }, no: { n: 0, v: 0, f: 0 } };
      E.ops.forEach(function (o) {
        if (o.estado && norm(o.estado.nombre) === 'canceladas') return;
        var p = o.pedido || {}, nom = (p.importador || {}).nombre || 'Sin empresa', k = o.declarado_bcra ? 'si' : 'no';
        // importe = FOB imponible si está cargado; si no, FOB de la operación (ítems). Lo calcula la base en v_bcra_estado_ops (alta_usd)
        var be = bcraEst(o.id), sinImp = (o.fob_imponible === null || o.fob_imponible === undefined || o.fob_imponible === ''),
            v = r2(be ? be.alta : Number(o.fob_imponible || 0));
        if (!emp[nom]) { emp[nom] = { n: nom, si: { n: 0, v: 0, f: 0, l: [] }, no: { n: 0, v: 0, f: 0, l: [] } }; orden.push(nom); }
        var g = emp[nom][k]; g.n++; g.v += v; T[k].n++; T[k].v += v; if (sinImp) { g.f++; T[k].f++; }
        g.l.push({ o: o, v: v, f: sinImp, b: be, cp: p.trader_id ? { n: trNom[p.trader_id] || 'Trade', t: true } : { n: (p.proveedor || {}).nombre || '', t: false } });
      });
      orden.sort(function (a, b) { return (emp[b].si.n + emp[b].no.n) - (emp[a].si.n + emp[a].no.n); });
      var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;min-width:0';
      var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8';
      var lin = 'border-top:1px solid var(--line,#d5deea)';
      var bloque = function (rot, d, mal, ch) {
        return '<div style="flex:1;min-width:0"><div class="ped-sub" style="margin:0">' + rot + '</div><div style="font-size:' + (ch ? 20 : 24) + 'px;font-weight:800;line-height:1.1;color:' + 'inherit' + '">' + d.n + '<span class="ped-sub" style="margin:0 0 0 5px;font-size:12px;font-weight:400">' + (ch ? 'op.' : (d.n === 1 ? 'operación' : 'operaciones')) + '</span></div>' +
          (din ? '<div style="font-size:13px;font-weight:700;margin-top:2px">USD ' + fmt(d.v) + '</div>' : '') + '</div>';
      };
      var totalFila = function (rot, nSi, nNo, vSi, vNo) {
        return '<div style="' + lin + ';margin-top:8px;padding-top:6px;display:flex;justify-content:space-between;gap:8px;font-weight:700"><span>' + rot + ': ' + (nSi + nNo) + (rot === 'Total' ? ' op.' : '') + '</span>' + (din ? '<span>USD ' + fmt(vSi + vNo) + '</span>' : '') + '</div>';
      };
      var aclar = function (fSi, fNo, extra) {
        return '<div class="bcraEx" style="display:none;border-top:1px dashed var(--line,#d5deea);margin-top:8px;padding-top:6px;font-size:12px;color:var(--muted,#6b7a90)">' +
          (din ? 'Importes = FOB imponible; donde no está cargado, FOB de la operación (ítems). Con * = FOB de la operación. Con FOB de la operación: ' + fSi + ' informadas y ' + fNo + ' sin informar. ' : '') + (extra || '') + 'No incluye operaciones canceladas.</div>';
      };
      var chip = function (b) {
        if (!b) return '';
        var t = b.est === 'total' ? ['Cancelada', 'var(--ok,#2e9e5b)', 'rgba(46,158,91,.12)'] : b.est === 'parcial' ? ['Parcial', '#8a5a00', 'rgba(217,138,0,.14)'] : ['Sin cancelaciones', 'var(--muted,#6b7a90)', 'rgba(107,122,144,.12)'];
        return '<span style="font-size:11px;padding:1px 8px;border-radius:8px;white-space:nowrap;color:' + t[1] + ';background:' + t[2] + '">' + t[0] + '</span>';
      };
      var fila = function (x, sinCp) {
        var o = x.o, p = o.pedido || {}, ops = o.op_numero ? 'OP ' + esc(o.op_numero) : esc(p.codigo_interno || 'Sin OP');
        return '<div style="padding:7px 0;' + lin + ';cursor:pointer" onclick="IMP.ficha(\'' + o.id + '\')"><div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline"><span style="min-width:0;overflow-wrap:anywhere"><b>' + ops + '</b>' +
          (!sinCp && x.cp.n ? ' · ' + esc(x.cp.n) + (x.cp.t ? ' (trade)' : '') : '') + '</span>' + (din ? chip(x.b) : '') + '</div>' +
          '<div class="ped-sub" style="margin:1px 0 0">' + esc(p.producto || '') + (din ? ' · USD ' + fmt(x.v) + (x.f ? '*' : '') + (x.b && x.b.est === 'parcial' ? ' · resta USD ' + fmt(x.b.resto) : '') + (o.bcra_presentacion_id && E.presMap && E.presMap[o.bcra_presentacion_id] ? ' · DDJJ ' + esc(E.presMap[o.bcra_presentacion_id].periodo) : '') : '') + '</div></div>';
      };
      var porOp = function (a, b) { return String(b.o.op_numero || '').localeCompare(String(a.o.op_numero || ''), 'es', { numeric: true }); };
      var lista = function (rot, g, mal) {
        g.l.sort(porOp);
        return '<div style="' + lin + ';margin-top:8px;padding:8px 0 2px;cursor:pointer;display:flex;justify-content:space-between;font-weight:700;color:' + 'inherit' + '" onclick="IMP.bcraSub(this)"><span>' + rot + ' · ' + g.n + '</span><span class="bcraFl" style="font-size:12px">▾</span></div>' +
          '<div style="display:none">' + (g.l.length ? g.l.map(fila).join('') : '<div class="ped-sub">Sin operaciones</div>') + '</div>';
      };
      var listaGr = function (rot, g, mal) {
        var G = {}, ord = [];
        g.l.forEach(function (x) { var k = (x.cp.t ? 't|' : 'p|') + (x.cp.n || 'Sin proveedor'); if (!G[k]) { G[k] = { n: x.cp.n || 'Sin proveedor', t: x.cp.t, l: [], v: 0, c: 0 }; ord.push(k); } G[k].l.push(x); G[k].v += x.v; G[k].c += (x.b ? x.b.canc : 0); });
        ord.sort(function (a, b) { return G[b].v - G[a].v; });
        return '<div style="' + lin + ';margin-top:8px;padding:8px 0 2px;cursor:pointer;display:flex;justify-content:space-between;font-weight:700" onclick="IMP.bcraSub(this)"><span style="color:' + 'inherit' + '">' + rot + ' · ' + g.n + '</span><span class="bcraFl" style="font-size:12px">▾</span></div>' +
          '<div style="display:none">' + (ord.length ? ord.map(function (k) {
            var q = G[k], rs = q.v - q.c, est = q.c <= 0.005 ? 'sin cancelaciones' : (rs <= 0.01 ? 'canceladas por completo' : 'canceladas USD ' + fmt(q.c) + ' · resta USD ' + fmt(rs));
            q.l.sort(porOp);
            return '<div style="' + lin + ';padding:8px 0 2px;cursor:pointer" onclick="IMP.bcraSub(this)"><div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline"><b style="overflow-wrap:anywhere">' + esc(q.n) + (q.t ? ' <span class="ped-sub" style="margin:0;font-weight:400">(trade)</span>' : '') + ' <span class="bcraFl" style="font-size:11px">▾</span></b>' + (din ? '<b style="white-space:nowrap">USD ' + fmt(q.v) + '</b>' : '') + '</div>' +
              '<div class="ped-sub" style="margin:1px 0 0">' + q.l.length + ' op.' + (din ? ' · ' + est : '') + '</div></div>' +
              '<div style="display:none;margin:4px 0 4px 8px;padding-left:10px;border-left:2px solid var(--line,#d5deea)">' + q.l.map(function (x) { return fila(x, true); }).join('') + '</div>';
          }).join('') + (din ? '<div style="' + lin + ';margin-top:6px;padding-top:6px;display:flex;justify-content:space-between;font-weight:700"><span>Total ' + rot.toLowerCase() + '</span><span>USD ' + fmt(g.v) + '</span></div>' : '') : '<div class="ped-sub">Sin operaciones</div>') + '</div>';
      };
      var hTot = '<div style="' + tit + ';margin:14px 0 6px">Declaración al BCRA · total de operaciones</div>' +
        '<div style="' + rec + ';cursor:pointer" onclick="IMP.bcraEx(this)"><div style="display:flex;gap:12px">' + bloque('Informadas', T.si, false) + '<div style="width:1px;background:var(--line,#d5deea)"></div>' + bloque('Sin informar', T.no, true) + '</div>' +
        totalFila('Total de operaciones', T.si.n, T.no.n, T.si.v, T.no.v) + aclar(T.si.f, T.no.f) + '</div>';
      var hEmp = '<div style="' + tit + ';margin:14px 0 6px">Por empresa</div>' + orden.map(function (k) {
        var e = emp[k];
        return '<div style="' + rec + ';margin-bottom:8px"><div style="cursor:pointer" onclick="IMP.bcraEx(this)"><div style="font-weight:800;font-size:15px;margin-bottom:6px">' + esc(e.n) + '</div><div style="display:flex;gap:12px">' +
          bloque('Informadas', e.si, false, true) + '<div style="width:1px;background:var(--line,#d5deea)"></div>' + bloque('Sin informar', e.no, true, true) + '</div>' +
          totalFila('Total', e.si.n, e.no.n, e.si.v, e.no.v) + aclar(e.si.f, e.no.f, din ? 'Cancelada, parcial o sin cancelaciones según las transferencias que ingresaron al MULC. ' : '') + '</div>' +
          listaGr('Informadas', e.si, false) + listaGr('Sin informar', e.no, true) +
          '</div>';
      }).join('');
      BCD.emp = emp; BCD.orden = orden;
      var hSal = saldosR ? bcraSaldosHtml(saldosR, items) : '';
      var h = cab + hTot + hEmp + hSal + (din ? presListaHtml() + ddjjHtml() : '');
      $('vImport').innerHTML = h;
    }).catch(function (e) { $('vImport').innerHTML = cab + '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }

  // ---- Informes › MULC: lo pendiente de ingresar al MULC, totalizado y detallado por proveedor
  function mulcCanon(n) {
    return norm(String(n || '').replace(/\([^)]*\)/g, ' ')).replace(/[^a-z0-9]+/g, ' ')
      .replace(/\b(co|ltd|limited|company|llc|inc|corp|sa)\b/g, ' ').replace(/\s+/g, ' ').trim() || 'sin proveedor';
  }
  function dashMulc() {
    E.sol = 'dash';
    var cab = cabComex('', subdash('mulc')) + solapas('dash');
    $('vImport').innerHTML = cab + '<div class="vacio">Calculando…</div>';
    mulcCargar().then(function () {
      var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;min-width:0;overflow-wrap:anywhere';
      var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8';
      var opsD = {}; (E.ops || []).forEach(function (o) { opsD[o.id] = o; });
      var empDeD = function (x) { var n = []; (x.operacion_ids || []).forEach(function (id) { var o = opsD[id], e = o && o.pedido && o.pedido.importador && o.pedido.importador.nombre; if (e && n.indexOf(e) < 0) n.push(e); }); return n.join(' / '); };
      var pv = {}, orden = [], T = { pend: 0, apl: 0, ini: 0, n: 0 };
      MC.d.forEach(function (x) {
        // con trade: se totaliza bajo la trade; directo con el proveedor: bajo el proveedor
        var k = x.trader_app ? 'trade:' + mulcCanon(x.trader_app) : mulcCanon(x.proveedor), sd = Math.max(0, Number(x.saldo));
        if (!pv[k]) { pv[k] = { n: x.trader_app || x.proveedor || 'Sin proveedor', trade: !!x.trader_app, pend: 0, apl: 0, ini: 0, np: 0, l: [] }; orden.push(k); }
        var g = pv[k]; g.pend += sd; g.apl += Number(x.aplicado); g.ini += Number(x.saldo_inicial); g.l.push(x);
        if (sd > 0.005) { g.np++; T.n++; }
        T.pend += sd; T.apl += Number(x.aplicado); T.ini += Number(x.saldo_inicial);
      });
      orden.sort(function (a, b) { return pv[b].pend - pv[a].pend; });
      var bloque = function (rot, v, mal) { return '<div style="flex:1;min-width:0"><div class="ped-sub" style="margin:0">' + rot + '</div><div style="font-size:19px;font-weight:800;line-height:1.2;color:' + 'inherit' + '">' + fmt(v) + '</div></div>'; };
      var h = cab + '<div style="' + tit + ';margin:8px 0 6px">Pendiente de ingresar al MULC · total (USD)</div>' +
        '<div style="' + rec + ';display:flex;gap:12px">' + bloque('Pendiente', T.pend, true) + '<div style="width:1px;background:var(--line,#d5deea)"></div>' + bloque('Pagos aplicados', T.apl, false) + '</div>' +
        '<div class="ped-sub" style="margin:4px 2px 0">' + T.n + ' despachos con saldo · ' + orden.filter(function (k) { return pv[k].pend > 0.005; }).length + ' proveedores con saldo · saldo al cargarlo ' + fmt(T.ini) + '</div>' +
        '<div style="' + tit + ';margin:14px 0 6px">Por trade / proveedor</div>';
      h += orden.map(function (k) {
        var g = pv[k], st = g.pend <= 0.005 ? ['Pagado', 'var(--ok,#2e9e5b)'] : (g.apl > 0 ? ['Parcial', '#d98a00'] : ['Pendiente', 'var(--bad)']);
        var ls = g.l.slice().sort(function (a, b) { return String(a.fecha_oficializacion).localeCompare(String(b.fecha_oficializacion)); });
        return '<div style="' + rec + ';margin-bottom:8px"><details><summary style="cursor:pointer;list-style:none"><div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline"><b style="font-size:15px">' + esc(g.n) + '</b>' +
          '<b style="white-space:nowrap">' + fmt(g.pend) + '</b></div>' +
          '<div class="ped-sub" style="margin:2px 0 0">' + g.np + ' de ' + g.l.length + ' despachos con saldo · aplicado ' + fmt(g.apl) + ' · <b style="color:' + st[1] + '">' + st[0] + '</b> · ver detalle ▾</div></summary>' +
          mulcPorEmpresa({ xs: ls }, empDeD).map(function (e) {
            return '<details style="border-top:1px solid var(--line,#d5deea);margin-top:6px"><summary style="cursor:pointer;list-style:none;padding:8px 0 4px">' +
              '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><span style="font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#5b7fa8;min-width:0;overflow-wrap:anywhere">' + esc(e.n) + ' · ' + e.xs.length + (e.xs.length === 1 ? ' despacho' : ' despachos') + ' ▾</span>' +
              '<span style="white-space:nowrap;font-size:13px"><span class="ped-sub" style="margin:0;font-size:11px">pendiente </span><b>' + fmt(e.sg) + '</b></span></div>' +
              '<div class="ped-sub" style="margin:2px 0 0">FOB ' + fmt(e.fob) + ' · aplicado ' + fmt(e.apl) + '</div></summary>' +
              e.xs.map(function (x) {
            var sd = Math.max(0, Number(x.saldo));
            return '<div style="padding:7px 0;border-top:1px solid var(--line,#d5deea);cursor:pointer" onclick="IMP.mulcVer(\'' + x.id + '\')"><div style="display:flex;gap:8px;align-items:baseline"><b style="flex:1;overflow-wrap:anywhere">' + esc(x.numero) + '</b><b style="white-space:nowrap">' + fmt(sd) + '</b></div>' +
              '<div class="ped-sub" style="margin:1px 0 0">' + esc(fecha(x.fecha_oficializacion)) + ' · ' + (g.trade && x.proveedor ? esc(x.proveedor) + ' · ' : '') + (x.op_texto ? 'OP ' + esc(x.op_texto) : 'sin operación') + ' · FOB ' + fmt(x.importe_fob) + (Number(x.aplicado) > 0 ? ' · pagado ' + fmt(x.aplicado) : '') + (sd <= 0.005 ? ' · <b style="color:var(--ok,#2e9e5b)">Pagado</b>' : '') + '</div></div>';
              }).join('') + '</details>';
          }).join('') + '</details></div>';
      }).join('');
      h += '<div class="ped-sub" style="margin:6px 2px 0">Saldo de los despachos según el régimen informativo de Macro, menos los pagos al exterior ya aplicados. Los despachos de operaciones con trade se totalizan bajo la trade; los directos con el proveedor, bajo el proveedor (los nombres parecidos se agrupan juntos). Tocá un despacho para ver el detalle o aplicar un pago.</div>';
      $('vImport').innerHTML = h;
    }).catch(function (e) { $('vImport').innerHTML = cab + '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }
  var DX_ABIERTAS = {};
  function dashAbrir(k) { DX_ABIERTAS[k] = DX_ABIERTAS[k] === false; dash(); }
  function dashIr(i) { var e = document.getElementById('dxc' + i), st = document.querySelector('#vImport [style*="sticky"]'); if (e && st) e.style.scrollMarginTop = (st.offsetHeight + 6) + 'px'; if (e && e.scrollIntoView) e.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  // datos por operación (FOB, saldos, retiros): los usan el dashboard y la lista de Importaciones
  function cargarResumen() {
    var din = !!E.perm.dinero;
    var q = [rest('operacion_items?select=operacion_id,linea,detalle,cantidad,precio_unit&order=linea&limit=10000')];
    if (din) q.push(rest('pagos_operacion?select=operacion_id,monto&limit=10000'),
      rest('obligaciones?select=operacion_id,monto,credito_fiscal&concepto=eq.Impuestos&anulada=is.false&limit=10000'),
      rest('facturas_nacionalizacion?select=operacion_id,importe_usd,pagado&grupo=eq.impuestos&limit=10000'));
    // despachos ya cargados: el despacho no trae cantidades, solo FOB; lo que queda por retirar se estima por valor
    q.push(rest('despachos_operacion?select=operacion_id,fob_usd,total_usd&limit=10000').catch(function () { return []; }));
    return Promise.all(q).then(function (r) {
      var por = function (arr) { var m = {}; (arr || []).forEach(function (x) { (m[x.operacion_id] = m[x.operacion_id] || []).push(x); }); return m; };
      var it = por(r[0]), pg = din ? por(r[1]) : {}, ob = din ? por(r[2]) : {}, fa = din ? por(r[3]) : {}, dp = por(r[r.length - 1]);
      var sum = function (a, f) { return (a || []).reduce(function (t, x) { return t + f(x); }, 0); };
      var M = {};
      E.ops.forEach(function (o) {
        var p = o.pedido || {}, items = it[o.id] || [], fob = r2(sum(items, function (x) { return x.cantidad * x.precio_unit; }) + Number(o.flete_interno || 0));
        var pagado = sum(pg[o.id], function (x) { return Number(x.monto); });
        var debeI = sum(ob[o.id], function (x) { return Number(x.monto) + Number(x.credito_fiscal); }), fs = fa[o.id] || [];
        var impI = debeI > 0 ? debeI : sum(fs, function (f) { return Number(f.importe_usd || 0); });
        var dsI = dp[o.id] || [], pagI = dsI.length ? sum(dsI, function (x) { return Number(x.total_usd || 0); }) : sum(fs, function (f) { return f.pagado ? Number(f.importe_usd || 0) : 0; });   // los despachos se consideran pagados al llegar
        var salI = Math.max(0, impI - pagI);   // saldo = importe en USD - pagado en USD
        var nom = []; items.forEach(function (x) { var d = String(x.detalle || '').trim(); if (d && nom.indexOf(d) < 0) nom.push(d); });
        var prod = nom.length ? nom.slice(0, 2).join(' · ') + (nom.length > 2 ? ' · +' + (nom.length - 2) : '') : (p.producto || '');
        // saldo por retirar: FOB de los ítems menos el FOB de los despachos cargados (solo si hay al menos un despacho)
        var ds = dp[o.id] || [], ret = null;
        if (ds.length) {
          var fobIt = sum(items, function (x) { return x.cantidad * x.precio_unit; }), uTot = sum(items, function (x) { return Number(x.cantidad || 0); });
          var desp = sum(ds, function (x) { return Number(x.fob_usd || 0); }), queda = Math.max(0, fobIt - desp), frac = fobIt > 0 ? queda / fobIt : 0;
          ret = { n: ds.length, desp: desp, tot: fobIt, queda: queda, pct: Math.round(frac * 100), u: Math.round(frac * uTot), uTot: uTot, excede: desp > fobIt + 0.01 };
        }
        M[o.id] = { prov: (p.proveedor || {}).nombre || '', prod: prod, fob: fob, sp: fob - pagado, si: salI, ret: ret };
      });
      E.rsm = M; return M;
    });
  }
  // tarjeta de operación: la misma en el dashboard y en la solapa Importaciones
  function tarjetaOp(x, din, extra) {
    var o = x.o, rz = rezagoDatos(o), ur = urgenciaOp(o);
return '<div class="pedido" onclick="IMP.ficha(\'' + o.id + '\')" style="cursor:pointer;display:flex;padding:0;overflow:hidden">' +
      '<div style="width:5px;flex:0 0 5px;background:' + ur.col + '"></div>' +
      '<div style="padding:10px 12px;flex:1;min-width:0">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><span class="ped-nom" style="min-width:0;overflow-wrap:anywhere">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc((o.pedido || {}).codigo_interno || 'Sin OP')) + ((o.pedido || {}).producto ? ' <span style="font-size:14px;font-weight:600;color:var(--muted,#475569)">· ' + esc(o.pedido.producto) + '</span>' : '') + '</span>' +
      (din ? '<span style="font-size:15px;font-weight:800;white-space:nowrap">' + fmt(x.fob) + '</span>' : '') + '</div>' +
      '<div class="ped-sub" style="margin:2px 0 0">' + esc(x.prov) + '</div>' +
      '<div class="ped-sub" style="margin:2px 0 0">ETD <b>' + fecha(o.etd) + '</b> · ETA <b>' + fecha(o.eta) + '</b></div>' +
      (rz ? '<div class="ped-sub" style="margin:4px 0 0' + (rz.col ? ';color:' + rz.col : '') + '">' + rz.t + '</div>' : (o.fecha_arribo ? '<div class="ped-sub" style="margin:4px 0 0">Arribo a depósito ' + fecha(o.fecha_arribo) + '</div>' : '')) +
      (din ? '<div class="ped-sub" style="margin:4px 0 0">Saldo proveedor <b style="color:' + 'inherit' + '">' + fmt(x.sp) + '</b> · Saldo impuestos <b style="color:' + 'inherit' + '">' + fmt(x.si) + '</b></div>' : '') +
      dashRetiro(x.ret, din) + (extra || '') +
      '</div></div>';
  }
  // Producción terminada: 0 = con ETA, 1 = cancelada (sin saldo con el proveedor), 2 = todo pendiente
  function rangoPT(o) {
    if (norm(o.estado ? o.estado.nombre : '') !== 'produccion terminada') return 0;
    if (o.eta) return 0;
    var x = (E.rsm || {})[o.id];
    return x && x.fob > 0 && x.sp <= 0.01 ? 1 : 2;
  }
  function dashOps() {
    E.sol = 'dash';
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;min-width:0;overflow-wrap:anywhere';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px';
    var din = !!E.perm.dinero;
    $('vImport').innerHTML = cabComex('', subdash('ops')) + solapas('dash') + '<div class="vacio">Calculando…</div>';
    var pOrd = solOk('ord') ? rest('ordenes_pedido?estado=eq.pendiente&select=id,numero,importe_estimado,proveedor:proveedores(nombre),items:ordenes_pedido_items(detalle,cantidad,precio_unit)&order=creado_en.desc&limit=50').catch(function () { return []; }) : Promise.resolve([]);
    Promise.all([cargarResumen(), pOrd]).then(function (rr) {
      var M = rr[0], ORD = rr[1] || [];
      var cats = {}, orden = [];
      E.ops.filter(function (o) { return !(o.estado && o.estado.es_final); }).forEach(function (o) {
        var x = M[o.id]; if (!x) return;
        var k = o.estado ? o.estado.nombre : '—';
        if (!cats[k]) { cats[k] = { k: k, ord: o.estado ? o.estado.orden || 0 : 0, ops: [], prov: 0, imp: 0, fob: 0 }; orden.push(k); }
        var c = cats[k]; c.ops.push({ o: o, prov: x.prov, prod: x.prod, fob: x.fob, sp: x.sp, si: x.si, ret: x.ret });
        c.prov += x.sp; c.imp += x.si; c.fob += x.fob;
      });
      var ORD_DASH = ['nacionalizada-conceptos pendientes', 'en depósito fiscal', 'en montevideo', 'en transporte', 'producción terminada', 'en producción', 'pedido sin señar', 'pedido de información'];
      var pos = function (k) { var x = ORD_DASH.indexOf(norm(k)); if (x < 0) x = ORD_DASH.map(norm).indexOf(norm(k)); return x < 0 ? 100 : x; };
      orden.sort(function (a, b) { return (pos(a) - pos(b)) || (cats[b].ord - cats[a].ord); });
      var ROT = { 'pedido de informacion': 'Nuevas operaciones' };
      var rot = function (k) { return ROT[norm(k)] || k; };
      var tot = { n: 0, prov: 0, imp: 0, fob: 0 }; orden.forEach(function (k) { tot.n += cats[k].ops.length; tot.prov += cats[k].prov; tot.imp += cats[k].imp; tot.fob += cats[k].fob; });
      var cuadro = function (ix, nom, n, pv, im, tot) {
        var col = function (v) { return 'inherit'; };
        return '<div' + (tot ? '' : ' onclick="IMP.dashIr(' + ix + ')"') + ' style="' + (tot ? 'grid-column:1/-1;background:var(--card-2,#f3f8ff);' : 'cursor:pointer;background:var(--card,#fff);') + 'border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;min-width:0">' +
          '<div style="font-size:12px;font-weight:700;color:#5b7fa8;overflow-wrap:anywhere">' + esc(nom) + '</div>' +
          '<div style="font-size:26px;font-weight:800;line-height:1.1;margin:2px 0 6px">' + n + '<span class="ped-sub" style="margin:0 0 0 6px;font-size:12px;font-weight:400">' + (n === 1 ? 'operación' : 'operaciones') + '</span></div>' +
          (din ? '<div style="display:flex;gap:8px;align-items:baseline;font-size:12px"><span class="ped-sub" style="margin:0;min-width:70px">Proveedor</span><b style="color:' + col(pv) + '">' + fmt(pv) + '</b></div>' +
            '<div style="display:flex;gap:8px;align-items:baseline;font-size:12px"><span class="ped-sub" style="margin:0;min-width:70px">Impuestos</span><b style="color:' + col(im) + '">' + fmt(im) + '</b></div>' : '') + '</div>';
      };
      var pzL = Object.keys(E.pz || {}).map(function (k) { return E.pz[k]; }).sort(function (a, b) { return a.dias_restantes - b.dias_restantes; });
      var sinArr = E.ops.filter(function (o) { return o.estado && o.estado.orden === 60 && !(E.pz || {})[o.id]; });
      var opx = function (id) { return E.ops.filter(function (o) { return o.id === id; })[0]; };
      var bloquePz = '';
      if (ORD.length) {
        var totO = 0; ORD.forEach(function (o) { totO += ordTotal(o); });
        bloquePz = '<div style="' + tit + ';margin:8px 0 6px">Órdenes de pedido</div>' +
          '<div style="' + rec + ';margin-top:0"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><span style="font-size:26px;font-weight:800;line-height:1.1">' + ORD.length +
          '<span class="ped-sub" style="margin:0 0 0 6px;font-size:12px;font-weight:400">' + (ORD.length === 1 ? 'pendiente de aprobar' : 'pendientes de aprobar') + '</span></span>' +
          (din ? '<b style="font-size:13px;white-space:nowrap">USD ' + fmt(totO) + '</b>' : '') + '</div>' +
          ORD.map(function (o) {
            var prod = (o.items || []).map(function (i) { return i.detalle; }).filter(Boolean)[0] || '';
            return '<div onclick="IMP.dashOrd(\'' + o.id + '\')" style="cursor:pointer;display:flex;justify-content:space-between;gap:8px;border-top:1px solid var(--line,#d5deea);margin-top:8px;padding-top:8px;font-size:13px">' +
              '<span style="min-width:0;overflow-wrap:anywhere"><b>' + esc(((o.proveedor || {}).nombre || 'Sin proveedor').toUpperCase()) + '</b>' + (prod ? ' · ' + esc(prod) : '') + '</span>' +
              (din ? '<span class="ped-sub" style="margin:0;white-space:nowrap">USD ' + fmt(ordTotal(o)) + '</span>' : '') + '</div>';
          }).join('') +
          '<div class="ped-sub" style="margin:8px 0 0">Tocá una orden para abrirla en Órdenes de pedido.</div></div>';
      }
      var h = cabComex('', subdash('ops')) + solapas('dash') + bloquePz +
        '<div style="' + tit + ';margin:8px 0 6px">Operaciones vigentes</div>' +
        '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">' +
        cuadro(-1, 'Total vigentes', tot.n, tot.prov, tot.imp, true) +
        orden.map(function (k, ix) { var c = cats[k]; return cuadro(ix, rot(k), c.ops.length, c.prov, c.imp, false); }).join('') + '</div>' +
        '<div class="ped-sub" style="margin:6px 2px 0">' + (din ? 'Importes en USD: lo que falta pagar al proveedor y de derechos, tasas e impuestos. Tocá un cuadro para ir al detalle.' : 'Los importes se muestran con permiso de dinero.') + '</div>';
      h += orden.map(function (k, ix) {
        var c = cats[k], abierta = DX_ABIERTAS[k] !== false;
        var cab = '<div style="padding:12px 2px 4px;cursor:pointer" onclick="IMP.dashAbrir(\'' + esc(k).replace(/'/g, '') + '\')">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span style="font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--text-secondary,#5b6b80)">' + (abierta ? '▾ ' : '▸ ') + esc(rot(k)) + '</span>' +
          '<span class="ped-sub" style="margin:0">' + c.ops.length + (c.ops.length === 1 ? ' operación' : ' operaciones') + '</span></div>' +
          (din ? '<div class="ped-sub" style="margin:2px 0 0">Prov. ' + fmt(c.prov) + ' · Imp. ' + fmt(c.imp) + '</div>' : '') + '</div>';
        var det = !abierta ? '' : c.ops.sort(function (a, b) { return (rangoPT(a.o) - rangoPT(b.o)) || ((a.o.eta || '9999') < (b.o.eta || '9999') ? -1 : 1); }).map(function (x) {
          return tarjetaOp(x, din);
        }).join('');
        return '<div id="dxc' + ix + '">' + cab + det + '</div>';
      }).join('');
      $('vImport').innerHTML = h;
    }).catch(function (e) { $('vImport').innerHTML = cabComex('', subdash('ops')) + solapas('dash') + '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }
  /** Desde el dashboard: abre la orden en su solapa (pendientes, desplegada). */
  function dashOrd(id) { OR.est = 'pendiente'; OR.q = ''; OR.abierta[id] = true; solapa('ord'); }
  // línea de Informes › Operaciones: cuánto se despachó y cuánto queda por retirar (estimado por valor FOB)
  function dashRetiro(r, din) {
    if (!r) return '';
    var nd = r.n + (r.n === 1 ? ' despacho' : ' despachos'), un = function (n) { return Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 }); };
    if (r.queda <= 0.01) return '<div class="ped-sub" style="margin:4px 0 0">Mercadería: <b style="color:var(--ok,#2e9e5b)">todo despachado</b> en ' + nd +
      (din ? ' · ' + fmt(r.desp) + ' de ' + fmt(r.tot) + ' USD' : '') + (r.excede ? ' · <b style="color:#d98a00">los despachos superan el total de la operación</b>' : '') + '</div>';
    return '<div class="ped-sub" style="margin:4px 0 0">Mercadería: despachado ' + (din ? fmt(r.desp) + ' de ' + fmt(r.tot) + ' USD ' : (100 - r.pct) + '% ') + 'en ' + nd +
      ' · queda por retirar <b>' + (din ? fmt(r.queda) + ' USD (' + r.pct + '%)' : r.pct + '%') + '</b>' +
      (r.uTot > 0 ? ' · ≈' + un(r.u) + ' de ' + un(r.uTot) + ' u.' : '') + '</div>';
  }
  function pintar(soloLista) {
    var q = norm(E.q);
    var lista = E.ops.filter(function (o) {
      if (E.filtro === 'curso' && o.estado.es_final) return false;
      if (E.filtro !== 'curso' && E.filtro !== 'todas' && o.estado_id !== E.filtro) return false;
      if (E.res && catRezago(o) !== E.res) return false;
      if (!q) return true;
      var p = o.pedido || {};
      return norm([o.op_numero, p.codigo_interno, p.producto, (p.proveedor || {}).nombre].join(' ')).indexOf(q) >= 0;
    });
    // Orden: por estado, el más avanzado primero (depósito fiscal → información); dentro de cada estado: rezago, plazo vencido, vence pronto y el resto por ETA
    lista.sort(function (x, y) {
      var d = (y.estado.orden || 0) - (x.estado.orden || 0);
      if (d) return d;
      var px = rangoPT(x), py = rangoPT(y);
      if (px !== py) return px - py;
      var rx = rangoUrg(x), ry = rangoUrg(y);
      if (rx[0] !== ry[0]) return rx[0] - ry[0];
      if (rx[1] !== ry[1]) return rx[1] - ry[1];
      var ex = x.eta || '9999', ey = y.eta || '9999';
      return ex < ey ? -1 : ex > ey ? 1 : 0;
    });
    var chips = [['curso', 'En curso'], ['todas', 'Todas']].concat(
      E.estados.filter(function (x) { return x.activo; }).map(function (x) { return [x.id, x.nombre]; }));
    var nombreFiltro = (chips.filter(function (c) { return c[0] === E.filtro; })[0] || ['', 'En curso'])[1];
    E.sol = 'imp';
    var h = cabComex() + solapas('imp') + resumenRez() +
      '<input class="buscar" id="impQ" placeholder="Buscar OP, producto o proveedor" value="' + esc(E.q) + '" ' +
      'oninput="IMP.buscar(this.value)">' +
      '<div style="background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0">' +
      '<div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px">Filtro</div>' +
      '<select id="impFiltro" style="width:100%" onchange="IMP.filtrar(this.value)">' + chips.map(function (c) {
        return '<option value="' + c[0] + '"' + (E.filtro === c[0] ? ' selected' : '') + '>' + esc(c[1]) + '</option>';
      }).join('') + '</select></div>';
    var nPorEst = {}; lista.forEach(function (o) { nPorEst[o.estado.nombre] = (nPorEst[o.estado.nombre] || 0) + 1; });
    var estPrev = null;
    var listaH = lista.length ? lista.map(function (o) {
      var p = o.pedido || {};
      var ur = urgenciaOp(o);
      var enc = '';
      if (o.estado.nombre !== estPrev) { estPrev = o.estado.nombre; enc = '<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 2px 2px"><span style="font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--text-secondary,#5b6b80)">' + esc(estPrev) + '</span><span class="ped-sub" style="margin:0">' + nPorEst[estPrev] + (nPorEst[estPrev] === 1 ? ' operación' : ' operaciones') + '</span></div>'; }
      var xr = (E.rsm || {})[o.id];
      if (xr) return enc + tarjetaOp({ o: o, prov: xr.prov, prod: xr.prod, fob: xr.fob, sp: xr.sp, si: xr.si, ret: xr.ret }, !!E.perm.dinero,
        can('imp.eliminar') ? '<div style="display:flex;justify-content:flex-end">' + tachoBtn('event.stopPropagation();IMP.eliminar(\'' + o.id + '\')', 'Eliminar operación', 'flex:0 0 auto;margin:-4px -6px -4px 0') + '</div>' : '');
      return enc + '<div class="pedido" onclick="IMP.ficha(\'' + o.id + '\')" style="cursor:pointer;display:flex;padding:0;overflow:hidden">' +
        '<div style="width:5px;flex:0 0 5px;background:' + ur.col + '"></div>' +
        '<div style="padding:10px 12px;flex:1;min-width:0">' +
        '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><span class="ped-nom" style="min-width:0;overflow-wrap:anywhere">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc(p.codigo_interno || 'Sin OP')) + '</span>' +
        (ur.t ? '<span style="font-size:12px;font-weight:700;color:' + ur.col + ';text-align:right">' + esc(ur.t) + '</span>' : '') + '</div>' +
        '<div class="ped-sub" style="margin:2px 0 0">' + esc(p.producto || '') + ((p.proveedor || {}).nombre ? ' · ' + esc(p.proveedor.nombre) : '') + '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:4px"><span class="ped-sub" style="margin:0;min-width:0">' + esc(o.estado.nombre) + (ur.t2 ? ' · <b style="color:' + ur.col2 + '">' + esc(ur.t2) + '</b>' : '') + ' · ETA ' + fecha(o.eta) + (o.transporte ? ' · ' + esc(o.transporte) : '') + '</span>' +
        (can('imp.eliminar') ? tachoBtn('event.stopPropagation();IMP.eliminar(\'' + o.id + '\')', 'Eliminar operación', 'flex:0 0 auto;margin:-4px -6px -4px 0') : '') + '</div>' +
        '</div></div>';
    }).join('') : '<div class="vacio">No hay operaciones para este filtro.</div>';
    if (!soloLista) cargarResumen().then(function () { if (E.sol === 'imp') pintar(true); }).catch(function () {});
    // al escribir solo se redibuja la lista: el campo no se recrea y el teclado no se resetea
    if (soloLista && $('impLista')) { $('impLista').innerHTML = listaH; return; }
    $('vImport').innerHTML = h + '<div id="impLista">' + listaH + '</div>';
  }
  // resumen de depósito fiscal: cada cuadro filtra la lista (tocarlo de nuevo la libera)
  function resumenRez() {
    var n = { rez: 0, pron: 0, dep: 0, sinf: 0 };
    (E.ops || []).forEach(function (o) { var c = catRezago(o); if (c) n[c]++; });
    var cu = function (k, num, tit, col) {
      var on = E.res === k;
      return '<div role="button" onclick="IMP.resFiltro(\'' + k + '\')" style="cursor:pointer;background:var(--card,#fff);border-radius:12px;border:' + (on ? '2px solid ' + col : '1px solid var(--line,#d5deea)') + ';padding:' + (on ? '7px 9px' : '8px 10px') + '">' +
        '<div style="font-size:22px;font-weight:800;color:' + col + '">' + num + '</div><div class="ped-sub" style="margin:0;font-size:11px">' + tit + '</div></div>';
    };
    return '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:0 0 8px">' +
      cu('rez', n.rez, 'En rezago', '#e5484d') + cu('pron', n.pron, 'Vence pronto', '#d98a00') + cu('dep', n.dep, 'En depósito', 'var(--accent,#3f5a80)') + '</div>' +
      (n.sinf ? '<div role="button" onclick="IMP.resFiltro(\'sinf\')" style="cursor:pointer;margin:-2px 0 8px;padding:6px 10px;border-radius:10px;border:' + (E.res === 'sinf' ? '2px' : '1px') + ' solid #d98a00;color:#d98a00;font-size:13px;font-weight:700">' + n.sinf + (n.sinf === 1 ? ' operación en depósito sin fecha de arribo' : ' operaciones en depósito sin fecha de arribo') + ' · no se puede calcular el rezago</div>' : '');
  }
  function resFiltro(k) { E.res = E.res === k ? null : k; pintar(); }
  function filtrar(f) { E.filtro = f; E.filtrosAbiertos = false; pintar(); }
  function verFiltros() { E.filtrosAbiertos = !E.filtrosAbiertos; pintar(); }
  function buscar(v) { E.q = v; pintar(true); }

  // ------------------------------------------------------------ ficha
  function ficha(id) {
    EI = null; TE = null; GE = null; FL = false; DX = false;
    $('hoja').innerHTML = '<div class="vacio">Cargando…</div>';
    $('velo').style.display = 'block';
    requestAnimationFrame(function () { $('hoja').className = 'hoja abierta completa'; });
    var pedidos = [rest('operaciones?id=eq.' + id + '&select=*,estado:estados(nombre),' +
      'despachante:despachantes(nombre,envio_activo),unif:operacion_ops_unificadas(op_numero,nota),' +
      'pedido:pedidos(codigo_interno,trader_id,producto,moneda,incoterm,forma_pago,puerto_carga,puerto_destino,fecha_proforma,comentario,proveedor:proveedores(id,nombre,contacto),trader:traders(nombre,comision),importador:importadores(id,nombre,cuit)),' +
      'items:operacion_items(id,linea,codigo,detalle,cantidad,precio_unit,foto_path,precio_final)')];
    if (E.perm.dinero) { pedidos.push(rest('v_pagos_operacion?operacion_id=eq.' + id)); pedidos.push(rest('pagos_operacion?operacion_id=eq.' + id + '&order=fecha,creado_en')); }
    Promise.all(pedidos).then(function (r) {
      return firmar((r[0][0].items || []).map(function (i) { return i.foto_path; })).then(function (urls) { pintarFicha(r[0][0], r[1] || [], urls, r[2] || []); });
    })
      .catch(function (e) { $('hoja').innerHTML = '<div class="vacio">' + esc(e.message) + '</div>'; });
  }
  var BLOQ = { proveedor: 'Proveedor', logistica: 'Logística', nacionalizacion: 'Nacionalización' };
  var FI = null;
  function pintarFicha(o, pagos, urls, pp) {
    FI = o; o._pagos = pp || []; LAST = [o, pagos, urls, pp];
    var p = o.pedido || {}, tot = 0;
    (o.items || []).sort(function (a, b) { return a.linea - b.linea; })
      .forEach(function (i) { tot += i.cantidad * i.precio_unit; });
    var puedeOp = E.perm.admin || (can('imp.datos') && !o.op_numero);
    var h = '<h2 style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc(p.codigo_interno)) + ((p.proveedor || {}).nombre ? ' · ' + esc(p.proveedor.nombre) : '') +
      (puedeOp ? '<button class="chip" style="padding:2px 10px;font-size:15px;text-transform:none" title="' + (o.op_numero ? 'Cambiar OP' : 'Asignar OP') + '" onclick="IMP.editarOp()">✎</button>' : '') + CRUZ + '</h2>' +
      (puedeOp ? '<div class="acciones" id="impOpFila" style="display:none;margin:6px 0"><input id="impOp" placeholder="N° de OP" value="' + esc(o.op_numero || '') + '" style="flex:1">' +
        '<button class="btn sec" onclick="IMP.guardarOp(\'' + o.id + '\')">Guardar OP</button></div>' : '') +
      pestanas(o.id, 'op') +
      '<div class="ped-sub">' + esc(p.codigo_interno) + ' · ' + esc(p.producto || '') + '</div>';
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;min-width:0;overflow-wrap:anywhere';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px;display:flex;align-items:center;gap:6px';
    // recuadro Datos (columna izquierda, ocupa el alto de los otros tres)
    var cDatos = '<div style="' + rec + '"><div style="' + tit + ';cursor:pointer" onclick="IMP.datosVer()">Datos' + (can('imp.datos') ?
      '<button class="chip" style="padding:1px 8px;font-size:14px;text-transform:none;margin-left:auto" title="Editar datos" onclick="event.stopPropagation();IMP.editarDatos(\'' + o.id + '\')">✎</button>' : '') +
      '<button class="chip" style="padding:1px 9px;font-size:13px;text-transform:none;' + (can('imp.datos') ? '' : 'margin-left:auto') + '" title="' + (DX ? 'Ver menos' : 'Ver más') + '">' + (DX ? '▲' : '▼') + '</button></div>' +
      '<div>' +
      fila('Importador', (p.importador || {}).nombre) + fila('Proveedor', (p.proveedor || {}).nombre) + fila('Contacto', (p.proveedor || {}).contacto) + fila('Despachante', (o.despachante || {}).nombre) +
      (DX ?
        fila('Código interno', p.codigo_interno) + fila('Producto', p.producto) +
        fila('Trader', p.trader ? p.trader.nombre + ' (' + (p.trader.comision * 100) + '%)' : '') +
        fila('Fecha de la proforma', p.fecha_proforma ? fecha(p.fecha_proforma) : '') +
        fila('Incoterm', p.incoterm) + fila('Forma de pago', p.forma_pago) + fila('Moneda', p.moneda) +
        fila('Puerto de carga', p.puerto_carga) + fila('Puerto de destino', p.puerto_destino) + fila('Comentario del pedido', p.comentario) +
        fila('Transporte', o.transporte) + fila('Tracking', o.tracking) +
        fila('ETD', o.etd ? fecha(o.etd) : '') + fila('ETA', o.eta ? fecha(o.eta) : '') +
        fila('Arribo a depósito fiscal', o.fecha_arribo ? fecha(o.fecha_arribo) : '') + fila('Oficialización IDA4 (almacenamiento)', o.ida4_fecha ? fecha(o.ida4_fecha) : '') + fila('Vía de transporte (aduana)', o.via_transporte) + fila('Ignorando contenido solicitado', o.ignorando_contenido_fecha ? fecha(o.ignorando_contenido_fecha) : '') + fila('Fecha de liberación', o.fecha_liberacion ? fecha(o.fecha_liberacion) : '') +
        (E.perm.dinero ? fila('Transferido al proveedor', o.transferido_usd != null ? fmt(o.transferido_usd) + ' USD' : '') + fila('Fecha wire', o.fecha_wire ? fecha(o.fecha_wire) : '') +
          fila('Declarado en BCRA', o.declarado_bcra ? 'Sí' : 'No') : '') +
        fila('Comentario de la operación', o.comentario) +
        ((o.unif || []).length ? fila('OP unificadas', o.unif.map(function (u) { return u.op_numero; }).join(', ')) : '') : '') + '</div></div>';
    var cEstado = '<div style="' + rec + '"><div style="' + tit + '">Estado</div>' + (can('imp.estado') ?
      '<select id="impEst" style="width:100%;background-color:transparent;border:0;box-shadow:none;padding:0;color:#5b7fa8;font-weight:600" onchange="IMP.estado(\'' + o.id + '\',this.value)">' +
        E.estados.filter(function (x) { return x.activo; }).map(function (x) {
          return '<option value="' + x.id + '"' + (x.id === o.estado_id ? ' selected' : '') + '>' + esc(x.nombre) + '</option>';
        }).join('') + '</select>' : '<div class="ped-sub" style="margin:0"><b>' + esc(o.estado.nombre) + '</b></div>') + pzFicha(o.id) + '</div>';
    var cMail = '<div style="' + rec + '"><div style="' + tit + '">Mail de alta al despachante</div>' + estadoMail(o) + '</div>';
    h += '<div style="display:flex;flex-direction:column;gap:8px;margin:10px 0">' + cDatos + cMail + cEstado + '</div>';
    h += '<div class="sub" style="display:flex;align-items:center;gap:6px;font-size:11.5px;letter-spacing:.02em"><span style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Productos (' + (o.items || []).length + ' líneas · total ' + fmt(tot) + ' ' + esc(p.moneda || 'USD') + ')</span>' +
      (can('imp.productos') && !EI ? '<button class="chip" style="padding:2px 10px;font-size:13px;text-transform:none;margin-left:auto;flex:none" title="Actualizar los productos con una factura" onclick="IMP.actFactura(\'' + o.id + '\')">📄 Factura</button><button class="chip" style="padding:2px 10px;font-size:15px;text-transform:none;flex:none" title="Editar tabla" onclick="IMP.itemsEditar(\'' + o.id + '\')">✎</button>' : '') + '</div>' +
      (can('imp.productos') && !EI && (!o.proforma_path || /\.xlsx$/i.test(o.proforma_path)) && (o.items || []).some(function (i) { return !i.foto_path; }) ?
        '<div class="acciones" style="margin-bottom:6px"><button class="btn sec" id="impFotosBtn" onclick="IMP.traerFotos(\'' + o.id + '\')">📷 Traer fotos del Excel guardado</button></div>' : '') +
      tablaItems(o.items || [], p.moneda, { src: function (i) { return urls && urls[i.foto_path] || ''; }, editar: can('imp.productos') && !EI ? o.id : '', editando: !!EI, flete: o.flete_interno || 0, fleteId: can('imp.productos') ? o.id : '' }) +
      (EI ? '<div class="acciones" style="margin-top:8px"><button class="btn" onclick="IMP.itemsGuardar()">Guardar cambios</button><button class="btn sec" onclick="IMP.itemsFila()">＋ Fila</button><button class="btn sec" onclick="IMP.itemsCancelar()">Cancelar</button></div>' : '');
    $('hoja').innerHTML = h;
  }
  // ------------------------------------------------------------ edición
  function dato(id, tit, val, tipo) { return '<div class="sub">' + tit + '</div><input id="' + id + '" type="' + (tipo || 'text') + '" value="' + esc(val == null ? '' : val) + '" style="width:100%">'; }
  function vv(id) { return ($(id).value || '').trim(); }
  function nul(v) { return v === '' ? null : v; }
  // borra un registro dejando en la bitácora de la operación una copia de lo que había (para poder rehacerlo si fue un error)
  function delConCopia(tabla, id, opId, ev) {
    return rest(tabla + '?id=eq.' + id + '&select=*').then(function (r) {
      var fila = (r && r[0]) || null;
      return rest(tabla + '?id=eq.' + id, { metodo: 'DELETE' }).then(function (x) { if (opId) bitacora(opId, ev, { id: id, copia: fila }); return x; });
    });
  }
  function bitacora(id, ev, det) { rest('eventos', { metodo: 'POST', cuerpo: { operacion_id: id, evento: ev, detalle: det || {}, usuario: ses && ses.uid } }).catch(function () {}); }
  function editarDatos(id) {
    $('hoja').innerHTML = '<div class="vacio">Cargando…</div>';
    Promise.all([rest('importadores?select=id,nombre&activo=eq.true&order=nombre'), rest('proveedores?select=id,nombre&order=nombre'), rest('traders?select=id,nombre&order=nombre').catch(function () { return []; })]).then(function (r) { pintarEditarDatos(id, r[0], r[1], r[2]); }).catch(function (e) { toast(e.message || e); });
  }
  function impNuevoVer() { var n = $('edImpNuevo'); if (n) n.style.display = $('edImp').value === '__nuevo' ? 'block' : 'none'; }
  function provNuevoVer() { var n = $('edProvNuevo'); if (n) n.style.display = $('edProv').value === '__nuevo' ? 'block' : 'none'; }
  function pintarEditarDatos(id, imps, provs, trs) {
    var o = FI, p = o.pedido || {}, ci = (p.importador || {}).id;
    $('hoja').innerHTML = '<h2 class="vt">Editar datos</h2>' +
      '<div class="sub">Pedido</div>' +
      '<div class="sub">Importador</div><select id="edImp" style="width:100%" onchange="IMP.impNuevoVer()">' + imps.map(function (i) { return '<option value="' + i.id + '"' + (i.id === ci ? ' selected' : '') + '>' + esc(i.nombre) + '</option>'; }).join('') +
        (can('imp.datos') ? '<option value="__nuevo">＋ Otro importador…</option>' : '') + '</select>' +
      '<input id="edImpNuevo" placeholder="Nombre del nuevo importador" style="width:100%;display:none;margin-top:6px">' +
      (can('imp.datos') ? '<div class="sub" style="margin-top:14px">Trade (si hay)</div>' + cb('edTrade', [{ v: '', t: 'Sin trade' }].concat((trs || []).map(function (x) { return { v: x.id, t: x.nombre }; })), p.trader_id || '') +
        '<div class="ped-sub" style="margin:2px 0 8px">Con trade, la contraparte del informe BCRA y el grupo de la Caja pasan a ser la trade. Los envíos ya cargados no se recalculan solos.</div>' : '') +
      dato('edProd', 'Producto', p.producto) + dato('edInc', 'Incoterm', p.incoterm) + dato('edPago', 'Forma de pago', p.forma_pago) +
      dato('edMon', 'Moneda', p.moneda) + dato('edPc', 'Puerto de carga', p.puerto_carga) + dato('edPd', 'Puerto de destino', p.puerto_destino) +
      dato('edCom', 'Comentario del pedido', p.comentario) +
      '<div class="sub" style="margin-top:14px">Proveedor</div><select id="edProv" style="width:100%" onchange="IMP.provNuevoVer()">' + (provs || []).map(function (x) { return '<option value="' + x.id + '"' + (p.proveedor && x.id === p.proveedor.id ? ' selected' : '') + '>' + esc(x.nombre) + '</option>'; }).join('') +
        (can('imp.datos') ? '<option value="__nuevo">＋ Otro proveedor…</option>' : '') + '</select>' +
      '<input id="edProvNuevo" placeholder="Nombre del nuevo proveedor" style="width:100%;display:none;margin-top:6px">' +
      (p.proveedor ? dato('edCont', 'Contacto (nombre, mail, teléfono)', p.proveedor.contacto) : '') +
      '<div class="sub" style="margin-top:14px">Operación</div>' +
      dato('edTr', 'Transporte (marítimo, aéreo…)', o.transporte) + dato('edTk', 'Tracking', o.tracking) +
      dato('edEtd', 'ETD (salida)', o.etd, 'date') + dato('edEta', 'ETA (llegada estimada)', o.eta, 'date') +
      dato('edArr', 'Arribo a depósito fiscal (según mail del transporte)', o.fecha_arribo, 'date') +
      dato('edIda4', 'Oficialización de IDA4 (depósito de almacenamiento)', o.ida4_fecha, 'date') +
      '<div class="sub">Vía de transporte (define el plazo tras la IDA4)</div><select id="edVia" style="width:100%"><option value=""' + (o.via_transporte ? '' : ' selected') + '>Sin definir (1 mes)</option><option value="terrestre"' + (o.via_transporte === 'terrestre' ? ' selected' : '') + '>Terrestre (1 mes)</option><option value="aerea"' + (o.via_transporte === 'aerea' ? ' selected' : '') + '>Aérea (1 mes)</option><option value="maritima"' + (o.via_transporte === 'maritima' ? ' selected' : '') + '>Marítima / fluvial (3 meses)</option></select>' +
      dato('edIgn', 'Pedido de «ignorando contenido» (dentro de los 10 días hábiles → plazo de 25)', o.ignorando_contenido_fecha, 'date') + dato('edLib', 'Fecha de liberación', o.fecha_liberacion, 'date') +
      dato('edOc', 'Comentario de la operación', o.comentario) +
      (E.perm.dinero ? '<div class="sub" style="margin-top:14px">Transferencia al proveedor</div>' +
        dato('edTrf', 'Transferido (USD)', o.transferido_usd, 'number') + dato('edWire', 'Fecha wire', o.fecha_wire, 'date') +
        '<div class="sub">Declarado en BCRA</div><select id="edBcra" style="width:100%"><option value="0"' + (o.declarado_bcra ? '' : ' selected') + '>No</option><option value="1"' + (o.declarado_bcra ? ' selected' : '') + '>Sí</option></select>' : '') +
      '<div class="ped-msg" id="edMsg" style="display:none"></div>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.guardarDatos(\'' + id + '\')">Guardar</button>' +
      '<button class="btn sec" onclick="IMP.ficha(\'' + id + '\')">Cancelar</button></div>';
  }
  function guardarDatos(id) {
    var o = FI;
    var ped = { producto: vv('edProd') || (o.pedido || {}).producto, incoterm: nul(vv('edInc')), forma_pago: nul(vv('edPago')),
      moneda: vv('edMon') || (o.pedido || {}).moneda || 'USD', puerto_carga: nul(vv('edPc')), puerto_destino: nul(vv('edPd')), comentario: nul(vv('edCom')) };
    if ($('edTrade') && ($('edTrade').value || null) !== ((o.pedido || {}).trader_id || null)) ped.trader_id = $('edTrade').value || null;
    var op = { transporte: nul(vv('edTr')), tracking: nul(vv('edTk')), etd: nul(vv('edEtd')), eta: nul(vv('edEta')),
      fecha_arribo: nul(vv('edArr')), ida4_fecha: nul(vv('edIda4')), via_transporte: nul(vv('edVia')), ignorando_contenido_fecha: nul(vv('edIgn')), fecha_liberacion: nul(vv('edLib')), comentario: nul(vv('edOc')) };
    if ($('edTrf')) { op.transferido_usd = vv('edTrf') === '' ? null : Number(vv('edTrf')); op.fecha_wire = nul(vv('edWire')); op.declarado_bcra = $('edBcra').value === '1'; }
    var imp = $('edImp') ? $('edImp').value : null, impNuevo = imp === '__nuevo' ? vv('edImpNuevo') : '';
    if (imp === '__nuevo' && !impNuevo) { toast('Poné el nombre del importador'); return; }
    var pv = (o.pedido || {}).proveedor, cont = $('edCont') ? nul(vv('edCont')) : undefined, cambioC = pv && cont !== undefined && (cont || null) !== (pv.contacto || null);
    var ci = ((o.pedido || {}).importador || {}).id;
    var prv = $('edProv') ? $('edProv').value : null, prvNuevo = prv === '__nuevo' ? vv('edProvNuevo') : '';
    if (prv === '__nuevo' && !prvNuevo) { toast('Poné el nombre del proveedor'); return; }
    var pvActual = pv && pv.id, cambiaProv = prv && prv !== '__nuevo' && prv !== pvActual;
    if (cambiaProv || prv === '__nuevo') cambioC = false;
    var pasoProv = prv === '__nuevo' ? rest('proveedores', { metodo: 'POST', cuerpo: { nombre: prvNuevo }, devolver: true }).then(function (r) { return r[0].id; }) : Promise.resolve(cambiaProv ? prv : null);
    var paso = imp === '__nuevo' ? rest('importadores', { metodo: 'POST', cuerpo: { nombre: impNuevo }, devolver: true }).then(function (r) { return r[0].id; }) : Promise.resolve(imp);
    Promise.all([paso, pasoProv]).then(function (ids) {
      var impId = ids[0]; if (ids[1]) ped.proveedor_id = ids[1];
      if (impId && impId !== ci) ped.importador_id = impId;
      return Promise.all([rest('pedidos?id=eq.' + o.pedido_id, { metodo: 'PATCH', cuerpo: ped }), rest('operaciones?id=eq.' + id, { metodo: 'PATCH', cuerpo: op })].concat(cambioC ? [rest('proveedores?id=eq.' + pv.id, { metodo: 'PATCH', cuerpo: { contacto: cont } })] : []));
    })
      .then(function () { bitacora(id, 'datos editados', { pedido: ped, operacion: op, contacto_proveedor: cambioC ? cont : undefined }); toast('Datos guardados'); abrir(); ficha(id); })
      .catch(function (e) { toast(e.message || e); });
  }
  function editarItem(opId, itemId) {
    var o = FI, it = (o.items || []).filter(function (x) { return x.id === itemId; })[0], nuevo = !it;
    if (nuevo) { var mx = 0; (o.items || []).forEach(function (x) { if (x.linea > mx) mx = x.linea; }); it = { linea: mx + 1, codigo: '', detalle: '', cantidad: '', precio_unit: '' }; }
    $('hoja').innerHTML = '<h2 class="vt">' + (nuevo ? 'Agregar producto' : 'Editar producto') + '</h2>' +
      dato('edLin', 'N° de línea', it.linea, 'number') + dato('edCod', 'Código', it.codigo) + dato('edDet', 'Descripción', it.detalle) +
      dato('edCan', 'Cantidad', it.cantidad, 'number') + dato('edPre', 'Precio unitario', it.precio_unit, 'number') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.guardarItem(\'' + opId + '\',\'' + (nuevo ? '' : itemId) + '\')">Guardar</button>' +
      '<button class="btn sec" onclick="IMP.ficha(\'' + opId + '\')">Cancelar</button>' +
      (nuevo ? '' : '' + tachoBtn('IMP.borrarItem(\'' + opId + '\',\'' + itemId + '\')', 'Quitar', 'margin-left:auto') + '') + '</div>';
  }
  function guardarItem(opId, itemId) {
    var c = { linea: Number(vv('edLin')), codigo: nul(vv('edCod')), detalle: vv('edDet'), cantidad: Number(vv('edCan')), precio_unit: Number(vv('edPre')) };
    if (!c.detalle || !(c.linea > 0) || !(c.cantidad >= 0) || isNaN(c.precio_unit) || vv('edCan') === '' || vv('edPre') === '') { toast('Completá línea, descripción, cantidad y precio'); return; }
    var q = itemId ? rest('operacion_items?id=eq.' + itemId, { metodo: 'PATCH', cuerpo: c })
                   : (c.operacion_id = opId, rest('operacion_items', { metodo: 'POST', cuerpo: c }));
    q.then(function () { bitacora(opId, itemId ? 'producto editado' : 'producto agregado', c); toast('Guardado'); ficha(opId); })
     .catch(function (e) { toast(e.message || e); });
  }
  function borrarItem(opId, itemId) {
    if (!confirm('¿Sacar este producto de la operación?')) return;
    var it = (FI.items || []).filter(function (x) { return x.id === itemId; })[0] || {};
    rest('operacion_items?id=eq.' + itemId, { metodo: 'DELETE' })
      .then(function () { bitacora(opId, 'producto quitado', { linea: it.linea, detalle: it.detalle, codigo: it.codigo, cantidad: it.cantidad, precio_unit: it.precio_unit, id: it.id }); toast('Producto sacado'); ficha(opId); })
      .catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ cálculos (como las hojas de OP del Excel)
  var CA = null, BASES = { cif: 'CIF', base_iva: 'CIF + impuestos', fob: 'FOB imponible', manual: 'Monto fijo' };
  var GRUPOS = { financiero: 'Financiero', flete_seguro: 'Flete y seguro', impositivo: 'Impositivo', administrativo: 'Administrativo' };
  function r2(n) { return Math.round(n * 100) / 100; }
  function pct(n) { return (Math.round(n * 10000) / 100).toLocaleString('es-AR') + ' %'; }
  function calcular(c) {
    var items = c.o.items || [], fob = 0, q = 0, grupo = {}, res = { flete: 0, seguro: 0 }, fleteInt = Number(c.o.flete_interno || 0);
    c.conceptos.forEach(function (k) { grupo[k.concepto] = k.grupo; });
    var mult = {}, gq = Math.max(1, Number(c.o.gastos_cantidad || 1)); c.mult = mult; c.gq = gq;
    var usaG = {}; c.usaG = usaG;
    c.conceptos.forEach(function (k) { if (k.multiple) mult[k.concepto] = true; if (k.usa_global) usaG[k.concepto] = true; });
    c.obl.forEach(function (x) {
      if (!mult[x.concepto]) return;
      x._o = { m: Number(x.monto), c: Number(x.credito_fiscal), mu: x.monto_unit, cu: x.credito_unit };
      if (x.monto_unit == null) { x.monto_unit = Number(x.monto); x.credito_unit = Number(x.credito_fiscal); }
      else if (x.credito_unit == null) x.credito_unit = r2(Number(x.monto_unit) * 0.21);
      var q = x.cantidad != null ? Number(x.cantidad) : (usaG[x.concepto] ? gq : 1);
      x._q = q; x.monto = r2(Number(x.monto_unit) * q); x.credito_fiscal = r2(Number(x.credito_unit) * q);
    });
    items.forEach(function (i) { fob += i.cantidad * i.precio_unit; q += Number(i.cantidad); });
    fob = r2(fob + fleteInt);
    var fobImp = c.o.fob_imponible != null ? Number(c.o.fob_imponible) : fob;
    c.segInfo = null;
    if (c.o.seguro_pct != null || c.o.seguro_minimo != null) {
      var pS = Number(c.o.seguro_pct || 0), mS = Number(c.o.seguro_minimo || 0), porPct = r2(fobImp * pS / 100), seg = Math.max(porPct, mS), exS = c.obl.filter(function (x) { return x.concepto === 'Seguro'; });
      c.segInfo = { pct: pS, min: mS, porMin: mS > porPct };
      exS.forEach(function (x, k) { if (x._orig == null) x._orig = Number(x.monto); x.monto = k === 0 ? seg : 0; });
      if (!exS.length && seg > 0) c.obl.push({ concepto: 'Seguro', monto: seg, credito_fiscal: 0, _virtual: true, _orig: 0 });
    }
    var pgT = 0; (c.o._pagos || []).forEach(function (x) { pgT += Number(x.monto); });
    c.trInfo = null;
    if (c.o.transferencia_pct != null) {
      var pT = Number(c.o.transferencia_pct), vT = r2(pgT * pT / 100), exT = c.obl.filter(function (x) { return x.concepto === 'Costo de transferencia'; });
      c.trInfo = { pct: pT, pagos: pgT };
      exT.forEach(function (x, k) { if (x._orig == null) x._orig = Number(x.monto); x.monto = k === 0 ? vT : 0; });
      if (!exT.length && vT > 0) c.obl.push({ concepto: 'Costo de transferencia', monto: vT, credito_fiscal: 0, _virtual: true, _orig: 0 });
    }
    c.obl.forEach(function (x) { if (x.concepto === 'Flete') res.flete += Number(x.monto); if (x.concepto === 'Seguro') res.seguro += Number(x.monto); });
    var cif = fobImp + res.flete + res.seguro, derechos = 0;
    c.trib.forEach(function (t) { if (t.base_tipo === 'cif') { t._base = cif; t._monto = r2(cif * t.alicuota); derechos += t._monto; } });
    var baseIva = cif + derechos, costoT = 0, credT = 0;
    c.trib.forEach(function (t) {
      if (t.base_tipo === 'fob') t._base = fobImp; else if (t.base_tipo === 'base_iva') t._base = baseIva; else if (t.base_tipo === 'manual') t._base = Number(t.base_imponible);
      if (t.base_tipo !== 'cif') t._monto = r2(t._base * t.alicuota);
      if (t.es_credito) credT += t._monto; else costoT += t._monto;
    });
    var g = { financiero: 0, flete_seguro: 0, impositivo: costoT, administrativo: 0 }, cred = credT, gastos = costoT;
    c.obl.forEach(function (x) {
      if (x.concepto === 'Impuestos') return;
      var k = grupo[x.concepto]; if (!g.hasOwnProperty(k)) return;
      g[k] += Number(x.monto); gastos += Number(x.monto); cred += Number(x.credito_fiscal);
    });
    c.r = { fob: fob, fobImp: fobImp, flete: res.flete, seguro: res.seguro, fleteInt: fleteInt, q: q, cif: cif, baseIva: baseIva, costoT: costoT, credT: credT, g: g, gastos: gastos, cred: cred, total: fob + gastos,
            unit: q ? (fob + gastos) / q : 0, grupo: grupo };
  }
  /** Deja guardados los montos de tributos y la obligación «Impuestos» (la usa el resumen de pagos). */
  function sincronizar(c) {
    var p = [];
    c.trib.forEach(function (t) {
      if (t.base_tipo !== 'manual' && Math.abs(Number(t.base_imponible) - t._base) > 0.004) p.push(rest('tributos_operacion?id=eq.' + t.id, { metodo: 'PATCH', cuerpo: { base_imponible: r2(t._base) } }));
    });
    c.obl.forEach(function (x) {
      if (!x._o || !x.id) return;
      if (Math.abs(x._o.m - x.monto) > 0.004 || Math.abs(x._o.c - x.credito_fiscal) > 0.004 || x._o.mu == null || x._o.cu == null)
        p.push(rest('obligaciones?id=eq.' + x.id, { metodo: 'PATCH', cuerpo: { monto: x.monto, credito_fiscal: x.credito_fiscal, monto_unit: x.monto_unit, credito_unit: x.credito_unit } }));
    });
    c.obl.forEach(function (x) {
      if (x.concepto !== 'Seguro' || !c.segInfo) return;
      if (x._virtual) p.push(rest('obligaciones', { metodo: 'POST', cuerpo: { operacion_id: c.o.id, concepto: 'Seguro', moneda: (c.o.pedido || {}).moneda || 'USD', monto: r2(x.monto), credito_fiscal: 0 } }));
      else if (x._orig != null && Math.abs(x._orig - x.monto) > 0.004) p.push(rest('obligaciones?id=eq.' + x.id, { metodo: 'PATCH', cuerpo: { monto: r2(x.monto) } }));
    });
    c.obl.forEach(function (x) {
      if (x.concepto !== 'Costo de transferencia' || !c.trInfo) return;
      if (x._virtual) p.push(rest('obligaciones', { metodo: 'POST', cuerpo: { operacion_id: c.o.id, concepto: 'Costo de transferencia', moneda: (c.o.pedido || {}).moneda || 'USD', monto: r2(x.monto), credito_fiscal: 0 } }));
      else if (x._orig != null && Math.abs(x._orig - x.monto) > 0.004) p.push(rest('obligaciones?id=eq.' + x.id, { metodo: 'PATCH', cuerpo: { monto: r2(x.monto) } }));
    });
    if (c.trib.length) {
      var im = c.obl.filter(function (x) { return x.concepto === 'Impuestos'; })[0];
      if (!im) p.push(rest('obligaciones', { metodo: 'POST', cuerpo: { operacion_id: c.o.id, concepto: 'Impuestos', moneda: (c.o.pedido || {}).moneda || 'USD', monto: r2(c.r.costoT), credito_fiscal: r2(c.r.credT) } }));
      else if (Math.abs(im.monto - c.r.costoT) > 0.004 || Math.abs(im.credito_fiscal - c.r.credT) > 0.004)
        p.push(rest('obligaciones?id=eq.' + im.id, { metodo: 'PATCH', cuerpo: { monto: r2(c.r.costoT), credito_fiscal: r2(c.r.credT) } }));
    }
    return Promise.all(p).catch(function () {});
  }
  var VISTA = 'calc';
  function precio(id) { calculos(id, 'precio'); }
  function calculos(id, vista) {
    VISTA = vista || 'calc';
    $('hoja').innerHTML = '<div class="vacio">Calculando…</div>';
    var o = FI; CE = false; TR = false; VC = false; PV = false; PFE = false;
    Promise.all([rest('obligaciones?operacion_id=eq.' + id + '&anulada=is.false&order=concepto'), rest('tributos_operacion?operacion_id=eq.' + id + '&order=orden'),
                 rest('costos_conceptos?order=concepto')]).then(function (r) {
      CA = { id: id, o: o, obl: r[0], trib: r[1], conceptos: r[2] };
      calcular(CA);
      return sincronizar(CA);
    }).then(function () { if (VISTA === 'precio') pintarPrecio(); else if (VISTA === 'pagos') pagosPintar(); else pintarCalculos(); }).catch(function (e) { $('hoja').innerHTML = '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }
  var PV = false;
  function cotBlue() { var x = (COT.d || []).filter(function (q) { return q.fuente === 'blue'; })[0]; return x ? Number(x.venta) : null; }
  function precioVars() {
    var o = CA.o, r = CA.r, rec = r.fob ? (r.total / r.fob - 1) * 100 : 0;
    return { pct: o.precio_pct != null ? Number(o.precio_pct) : rec, rec: rec, pctPropio: o.precio_pct != null,
             cot: o.precio_cotizacion != null ? Number(o.precio_cotizacion) : (cotBlue() || 1650), cotPropia: o.precio_cotizacion != null, inc: o.precio_incremento != null ? Number(o.precio_incremento) : 5 };
  }
  function precioEditar(v) { PV = !!v; pintarPrecio(); }
  function precioGuardar() {
    var num = function (id) { var t = ($(id).value || '').trim().replace(',', '.'); return t === '' ? null : Number(t); };
    var pc = num('pvPct'), ct = num('pvCot'), ic = num('pvInc');
    if ([pc, ct, ic].some(function (x) { return x != null && !(x >= 0); })) { toast('Hay un valor inválido'); return; }
    var cuerpo = { precio_pct: pc, precio_cotizacion: ct, precio_incremento: ic };
    rest('operaciones?id=eq.' + CA.id, { metodo: 'PATCH', cuerpo: cuerpo }).then(function () {
      FI.precio_pct = pc; FI.precio_cotizacion = ct; FI.precio_incremento = ic;
      bitacora(CA.id, 'precio: variables', cuerpo); PV = false; toast('Guardado'); calculos(CA.id, 'precio');
    }).catch(function (e) { toast(e.message || e); });
  }
  // Precio final por ítem: por defecto replica el estimado; con el lápiz se edita (vacío = vuelve a replicar el estimado)
  var PFE = false;
  function precioFinalEditar(v) { PFE = !!v; pintarPrecio(); }
  function precioFinalGuardar() {
    var ps = [], mal = false;
    (CA.o.items || []).forEach(function (it) {
      var el = $('pf_' + it.id); if (!el) return;
      var t = el.value.trim().replace(/\s/g, ''), v = null;
      if (t !== '') { if (t.indexOf(',') >= 0) t = t.replace(/\./g, '').replace(',', '.'); v = Number(t); if (!(v >= 0)) { mal = true; return; } }
      if (v !== (it.precio_final == null ? null : Number(it.precio_final))) ps.push([it, v]);
    });
    if (mal) { toast('Hay un importe inválido'); return; }
    Promise.all(ps.map(function (x) { return rest('operacion_items?id=eq.' + x[0].id, { metodo: 'PATCH', cuerpo: { precio_final: x[1] } }); })).then(function () {
      ps.forEach(function (x) { x[0].precio_final = x[1]; });
      if (ps.length) bitacora(CA.id, 'precio final', { cambios: ps.length });
      PFE = false; toast(ps.length ? 'Guardado' : 'Sin cambios'); pintarPrecio();
    }).catch(function (e) { toast(e.message || e); });
  }
  function pintarPrecio() {
    var c = CA, o = c.o, id = c.id, v = precioVars(), urls = (LAST && LAST[2]) || {};
    var h = '<h2 style="display:flex;align-items:center;gap:8px">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc((o.pedido || {}).codigo_interno)) + ' · precio' + CRUZ + '</h2>' + pestanas(id, 'precio');
    var box = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px;display:flex;align-items:center;gap:6px';
    var lap = (can('imp.costos') && !PV) ? '<button class="chip" style="padding:1px 8px;font-size:14px;text-transform:none;margin-left:auto" title="Editar variables" onclick="IMP.precioEditar(true)">✎</button>' : '';
    h += '<div style="' + box + '"><div style="' + tit + '">Variables' + lap + '</div>';
    if (PV) {
      var inp = function (k, lab, val, ph) { return '<div style="margin-bottom:8px"><div class="ped-sub" style="margin:0 0 2px"><b>' + lab + '</b></div><input id="' + k + '" type="number" step="any" min="0" placeholder="' + ph + '" value="' + (val == null ? '' : esc(val)) + '" class="cel" style="width:100%;box-sizing:border-box"></div>'; };
      h += inp('pvPct', 'Costos de nacionalización (% sobre el precio U$S)', o.precio_pct, 'vacío = recargo sobre el FOB (' + pct(v.rec / 100) + ')') +
        inp('pvCot', 'Cotización ($ por U$S)', o.precio_cotizacion, 'vacío = dólar blue (venta' + (cotBlue() ? ': ' + fmt(cotBlue()) : '') + ')') +
        inp('pvInc', 'Incremento (número por el que se multiplica el Costo $)', o.precio_incremento, 'vacío = 5').replace('step="any"', 'step="1"') +
        '<div style="display:flex;gap:8px"><button class="btn" onclick="IMP.precioGuardar()">Guardar</button><button class="btn sec" onclick="IMP.precioEditar(false)">Cancelar</button></div>';
    } else {
      h += fila('Costos de nacionalización', pct(v.pct / 100) + (v.pctPropio ? '' : ' (recargo sobre el FOB)')) + fila('Cotización', fmt(v.cot) + (v.cotPropia ? '' : (cotBlue() ? ' (dólar blue)' : ''))) + fila('Incremento', String(v.inc));
    }
    h += '</div>';
    h += '<div class="sub" style="display:flex;align-items:center;gap:6px"><span style="flex:1">Precios por producto</span>' + (can('imp.costos') && !PFE ? '<button class="chip" style="padding:2px 10px;font-size:15px;text-transform:none;margin-left:auto" title="Editar precio final" onclick="IMP.precioFinalEditar(true)">✎</button>' : '') + '</div>';
    h += '<div class="tabla-items ajusta precio"><table><colgroup><col style="width:3%"><col style="width:8%"><col style="width:15%"><col style="width:7%"><col style="width:7%"><col style="width:9%"><col style="width:8%"><col style="width:12%"><col style="width:15%"><col style="width:16%"></colgroup>' +
      '<thead><tr><th>#</th><th>Foto</th><th>Código</th><th>Q</th><th>U$S</th><th>Cto. nac.</th><th>Cto. U$S</th><th>Cto. $</th><th>Precio estimado</th><th>Precio final</th></tr></thead><tbody>' +
      (o.items || []).map(function (i) {
        var cu = Number(i.precio_unit) * (1 + v.pct / 100), cp = cu * v.cot, pe = cp * v.inc;
        return '<tr><td class="c">' + esc(i.linea) + '</td><td class="f">' + (urls[i.foto_path] ? '<img src="' + urls[i.foto_path] + '" class="mini" onclick="IMP.ver(this.src)">' : '') + '</td><td>' + esc(i.codigo || '') + '</td><td class="n">' + fmt0(i.cantidad) + '</td><td class="n">' + fmt(i.precio_unit) + '</td><td class="n">' + pct(v.pct / 100) +
          '</td><td class="n">' + fmt(cu) + '</td><td class="n">' + fmt(cp) + '</td><td class="n"><b>' + fmt(pe) + '</b></td><td class="n">' +
          (PFE ? '<input id="pf_' + i.id + '" class="cel" inputmode="decimal" style="width:100%;box-sizing:border-box;text-align:right;padding:3px 2px;font-size:inherit" placeholder="' + esc(fmt(pe)) + '" value="' + (i.precio_final == null ? '' : esc(fmt(i.precio_final))) + '">' : (i.precio_final == null ? fmt(pe) : '<b>' + fmt(i.precio_final) + '</b>')) + '</td></tr>'; }).join('') +
      '</tbody></table></div>' +
      (PFE ? '<div class="ped-sub">Dejá un precio final vacío para que copie el estimado.</div><div class="acciones" style="margin-top:8px"><button class="btn" onclick="IMP.precioFinalGuardar()">Guardar</button><button class="btn sec" onclick="IMP.precioFinalEditar(false)">Cancelar</button></div>' : '');
    $('hoja').innerHTML = h;
  }
  // previsión de fondos: costo + crédito de los tributos de importación, por la cotización BNA divisa (venta) o la que se ponga a mano
  var PF = { op: null, manual: null };
  function pfBna() { var x = (COT.d || []).filter(function (q) { return q.fuente === 'bna_divisa'; })[0]; return x ? Number(x.venta) : null; }
  function pfCot() { return PF.manual != null ? PF.manual : pfBna(); }
  function pfHtml() {
    var r = CA.r, usd = r.costoT + r.credT, cot = pfCot();
    return '<div class="tabla-items ajusta"><table><colgroup><col style="width:29%"><col style="width:22%"><col style="width:23%"><col style="width:26%"></colgroup>' +
      '<thead><tr><th>Previsión de fondos</th><th style="text-align:right">' + esc((CA.o.pedido || {}).moneda || 'USD') + '</th><th style="text-align:right">BNA divisa' + (PF.manual != null ? ' *' : '') + '</th><th style="text-align:right">Total $</th></tr></thead>' +
      '<tfoot><tr><td><button type="button" class="chip" title="Actualizar cotización BNA divisa (venta)" aria-label="Actualizar cotización" style="padding:0;width:30px;height:30px;font-size:17px;line-height:1;margin:0" onclick="IMP.pfActualizar()">↻</button></td>' +
      '<td class="n">' + fmt(usd) + '</td>' +
      '<td class="n"><input id="pfCot" type="number" step="any" inputmode="decimal" value="' + (cot == null ? '' : esc(String(cot))) + '" style="width:100%;min-width:0;text-align:right;padding:4px 2px;font-size:inherit" oninput="IMP.pfInput(this.value)"></td>' +
      '<td class="n" id="pfTotal">' + (cot ? fmtP(usd * cot) : '–') + '</td></tr></tfoot></table></div>';
  }
  function pfRefrescar() { var e = $('pfBox'); if (e && CA) e.innerHTML = pfHtml(); }
  function pfInput(v) {
    var t = String(v).trim(); PF.manual = t === '' ? null : (Number(t) > 0 ? Number(t) : PF.manual);
    var e = $('pfTotal'), usd = CA.r.costoT + CA.r.credT, c = pfCot(); if (e) e.textContent = c ? fmtP(usd * c) : '–';
  }
  function pfActualizar() {
    fetch(CONFIG.supabase_url + '/functions/v1/cotizaciones', { method: 'POST', headers: { apikey: CONFIG.supabase_key, 'Content-Type': 'application/json' }, body: '{"forzar":true}' })
      .then(function () { return rest('v_cotizaciones?select=fuente,fecha,compra,venta'); })
      .then(function (r) { COT.d = r || []; COT.t = Date.now(); PF.manual = null; pfRefrescar(); cotPintar(); toast('Cotización actualizada'); })
      .catch(function () { toast('No pude actualizar la cotización'); });
  }
  function pintarCalculos() {
    var c = CA, o = c.o, r = c.r, mon = esc((o.pedido || {}).moneda || 'USD'), id = c.id;
    var vacio = !c.trib.length && !c.obl.length;
    var h = '<h2 style="display:flex;align-items:center;gap:8px">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc((o.pedido || {}).codigo_interno)) + ' · cálculos' + CRUZ + '</h2>' + pestanas(id, 'calc');
    if (vacio) h += '<div class="ped-msg">Todavía no hay costos cargados. Podés empezar con los valores del modelo de tus hojas (derechos 20 %, tasa 3 %, IVA 21 %, honorarios del despachante…) y después cambiar lo que haga falta.</div>' +
      '<div class="acciones"><button class="btn" onclick="IMP.defaults(\'' + id + '\')">Cargar valores por defecto</button></div>';
    else if (!c.trib.length && can('imp.costos')) h += '<div class="ped-msg">Esta operación todavía no tiene tributos ni gastos de nacionalización. Los valores por defecto agregan los tributos y los gastos que falten, sin tocar lo que ya cargaste (flete, seguro, etc.).</div>' +
      '<div class="acciones"><button class="btn" onclick="IMP.defaults(\'' + id + '\')">Cargar valores por defecto</button></div>';
    h += '<div class="sub">Resumen (' + mon + ')</div>' +
      cuadroTotales() +
      cuadroResumen() +
      cuadroCE();
    // tributos
    h += '<div class="sub" style="display:flex;align-items:center;gap:8px"><span style="flex:1">Tributos de importación</span>' +
      (!TE && can('imp.costos') ? '<button class="chip" style="padding:2px 10px;font-size:15px;text-transform:none;margin-left:auto" title="Editar tributos" onclick="IMP.tribEditar()">✎</button>' : '') + '</div>' +
      (TE ? tablaTribEd() : '<div class="tabla-items ajusta"><table><colgroup><col style="width:27%"><col style="width:23%"><col style="width:12%"><col style="width:19%"><col style="width:19%"></colgroup><thead><tr><th>Tributo</th><th>Base</th><th>%</th><th>Costo</th><th>Crédito</th></tr></thead><tbody>' +
      c.trib.map(function (t) {
        return '<tr><td class="d">' + esc(t.tributo) + '<div class="ped-sub">' + esc(BASES[t.base_tipo]) + '</div></td><td class="n">' + fmt(t._base) + '</td><td class="n">' + pct(t.alicuota) +
          '</td><td class="n">' + (t.es_credito ? '' : fmt(t._monto)) + '</td><td class="n">' + (t.es_credito ? fmt(t._monto) : '') +
          '</td></tr>'; }).join('') +
      '</tbody><tfoot><tr><td colspan="3">Total</td><td class="n">' + fmt(r.costoT) + '</td><td class="n">' + fmt(r.credT) + '</td></tr></tfoot></table></div>');
    if (PF.op !== id) { PF.op = id; PF.manual = null; }
    h += '<div id="pfBox" style="margin:8px 0">' + pfHtml() + '</div>';
    if (!COT.d) rest('v_cotizaciones?select=fuente,fecha,compra,venta').then(function (x) { COT.d = x || []; pfRefrescar(); cotPintar(); }).catch(function () {});
    h += tablaGastos('hon') + tablaGastos('log');
    // valor criterio
    var ref = Number(o.valor_criterio_unit || 0) * r.q, gar = ref ? ref - r.fobImp : 0;
    h += '<div class="sub" style="display:flex;align-items:center;gap:8px"><span style="flex:1">Valor criterio y caución</span>' +
      (!VC && can('imp.costos') ? '<button class="chip" style="padding:2px 10px;font-size:15px;text-transform:none;margin-left:auto" title="Editar valor criterio y caución" onclick="IMP.vcEditar(true)">✎</button>' : '') + '</div>' +
      (VC ? dato('cvCrit', 'Valor criterio por unidad (' + mon + ')', o.valor_criterio_unit, 'number') + dato('cvCau', 'Caución (' + mon + ')', o.caucion, 'number') +
        '<div class="acciones" style="margin-top:8px"><button class="btn" onclick="IMP.guardarCriterio(\'' + id + '\')">Guardar</button><button class="btn sec" onclick="IMP.vcEditar(false)">Cancelar</button></div>'
       : fila('Valor criterio por unidad (' + mon + ')', o.valor_criterio_unit != null ? fmt(o.valor_criterio_unit) : '–') + fila('Caución (' + mon + ')', o.caucion != null ? fmt(o.caucion) : '–') +
         fila('Valor de referencia', ref ? fmt(ref) : '–') + fila('Valor a garantizar', ref ? fmt(gar) : '–')) +
      '<div class="acciones" style="margin-top:14px"><button class="btn sec" onclick="cerrarHoja()">Cerrar</button></div>';
    $('hoja').innerHTML = h;
  }
  // ---- Resumen de costos: costo y crédito fiscal por rubro
  function cuadroTotales() {
    var r = CA.r;
    var box = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px';
    return '<div style="' + box + '"><div style="' + tit + '">Totales</div>' + fila('Total FOB', fmt(r.fob)) + fila('Total Costos', fmt(r.gastos)) + fila('Total Créditos Fiscales', fmt(r.cred)) +
      fila('Costo Unitario Promedio', fmt(r.unit)) + fila('Recargo sobre el FOB', r.fob ? pct(r.total / r.fob - 1) : '') + '</div>';
  }
  var TR = false;
  function trEditar(v) { TR = !!v; pintarCalculos(); }
  function trGuardar() {
    var t = ($('trPct').value || '').trim(), v = t === '' ? null : Number(t);
    if (v != null && !(v >= 0)) { toast('Porcentaje inválido'); return; }
    rest('operaciones?id=eq.' + CA.id, { metodo: 'PATCH', cuerpo: { transferencia_pct: v } }).then(function () {
      FI.transferencia_pct = v; bitacora(CA.id, 'cálculo: costo de transferencia', { transferencia_pct: v });
      TR = false; toast('Guardado'); calculos(CA.id);
    }).catch(function (e) { toast(e.message || e); });
  }
  function cuadroResumen() {
    var c = CA, r = c.r, o = c.o;
    var box = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px';
    var sum = function (arr, k) { return arr.reduce(function (t, x) { return t + Number(x[k] || 0); }, 0); };
    var fs = c.obl.filter(function (x) { return x.concepto === 'Flete' || x.concepto === 'Seguro'; });
    var tr = c.obl.filter(function (x) { return x.concepto === 'Costo de transferencia'; });
    var filas = [
      ['Total FOB', r.fob, 0],
      ['Flete + Seg. internacional', r.flete + r.seguro, sum(fs, 'credito_fiscal')],
      ['Impuestos', r.costoT, r.credT],
      ['Despachante', sum(gastosSec('hon'), 'monto'), sum(gastosSec('hon'), 'credito_fiscal')],
      ['Logística y Depósito Nacional', sum(gastosSec('log'), 'monto'), sum(gastosSec('log'), 'credito_fiscal')],
      ['Costo de transferencia' + (c.trInfo ? '<div class="ped-sub" style="margin:0">' + pct(c.trInfo.pct / 100) + ' de ' + fmt(c.trInfo.pagos) + ' pagados</div>' : ''), sum(tr, 'monto'), sum(tr, 'credito_fiscal'), true]
    ];
    var tc = 0, tcr = 0;
    var cuerpo = filas.map(function (f) {
      tc += f[1]; tcr += f[2];
      return '<tr><td class="d">' + (f[3] ? f[0] : esc(f[0])) + '</td><td class="n">' + fmt(f[1]) + '</td><td class="n">' + (f[2] ? fmt(f[2]) : '–') + '</td><td class="n">' + (r.fob ? pct(f[1] / r.fob) : '') + '</td></tr>';
    }).join('');
    var lap = (can('imp.costos') && !TR) ? '<button class="chip" style="padding:1px 8px;font-size:14px;text-transform:none;margin-left:auto" title="Editar % de costo de transferencia" onclick="IMP.trEditar(true)">✎</button>' : '';
    var edTr = TR ? '<div style="margin-top:8px"><div class="ped-sub" style="margin:0 0 2px"><b>Costo de transferencia: % sobre los pagos al proveedor</b></div><input id="trPct" type="number" step="any" min="0" placeholder="vacío = carga manual" value="' + (o.transferencia_pct == null ? '' : esc(o.transferencia_pct)) + '" class="cel" style="width:100%;box-sizing:border-box;margin-bottom:8px"><div style="display:flex;gap:8px"><button class="btn" onclick="IMP.trGuardar()">Guardar</button><button class="btn sec" onclick="IMP.trEditar(false)">Cancelar</button></div></div>' : '';
    return '<div style="' + box + '"><div style="' + tit + ';display:flex;align-items:center;gap:6px">Detalle de costos' + lap + '</div>' +
      '<div class="tabla-items ajusta"><table><colgroup><col style="width:34%"><col style="width:22%"><col style="width:22%"><col style="width:22%"></colgroup><thead><tr><th>Concepto</th><th style="text-align:center">Costo</th><th style="text-align:center">Créd. fiscal</th><th>% s/FOB</th></tr></thead><tbody>' + cuerpo +
      '</tbody><tfoot><tr><td>Total</td><td class="n">' + fmt(tc) + '</td><td class="n">' + fmt(tcr) + '</td><td class="n">' + (r.fob ? pct(tc / r.fob) : '') + '</td></tr></tfoot></table></div>' + edTr + '</div>';
  }
  // ---- FOB imponible, flete y seguro: cada uno con su lápiz
  var CE = false;
  function cuadroCE() {
    var r = CA.r, o = CA.o, inf = CA.segInfo, mon = esc((o.pedido || {}).moneda || 'USD');
    var box = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px;display:flex;align-items:center;gap:6px';
    var lapiz = (can('imp.costos') && !CE) ? '<button class="chip" style="padding:1px 8px;font-size:14px;text-transform:none;margin-left:auto" title="Editar FOB imponible, flete y seguro" onclick="IMP.ceEditar(true)">✎</button>' : '';
    var h = '<div style="' + box + '"><div style="' + tit + '">Base del CIF' + lapiz + '</div>';
    if (CE) {
      var inp = function (id, lab, val, ph) { return '<div style="margin-bottom:8px"><div class="ped-sub" style="margin:0 0 2px"><b>' + lab + '</b></div><input id="' + id + '" type="number" step="any" min="0" placeholder="' + ph + '" value="' + (val == null ? '' : esc(val)) + '" class="cel" style="width:100%;box-sizing:border-box"></div>'; };
      h += inp('ceFob', 'FOB imponible (' + mon + ')', o.fob_imponible, 'vacío = igual al Total FOB (' + fmt(r.fob) + ')') +
        inp('ceFlete', 'Flete (' + mon + ')', r.flete || '', '0,00') +
        inp('ceSegPct', 'Seguro: % del FOB imponible', o.seguro_pct, 'ej. 0,5') +
        inp('ceSegMin', 'Seguro: monto mínimo (' + mon + ')', o.seguro_minimo, 'ej. 50') +
        '<div class="ped-sub" style="margin:0 0 8px">El seguro es ese % del FOB imponible, o el mínimo si el % da menos. Vacío en los dos = sin seguro.</div>' +
        '<div style="display:flex;gap:8px"><button class="btn" onclick="IMP.ceGuardar()">Guardar</button><button class="btn sec" onclick="IMP.ceEditar(false)">Cancelar</button></div>';
    } else {
      var nSeg = inf ? ' (' + (inf.porMin ? 'mínimo' : pct(inf.pct / 100) + ' del FOB imponible') + (inf.pct && inf.min ? ' · ' + (inf.porMin ? pct(inf.pct / 100) + ' daba menos' : 'mínimo ' + fmt(inf.min)) : '') + ')' : '';
      h += fila('FOB imponible', fmt(r.fobImp) + (o.fob_imponible == null ? ' (igual al Total FOB)' : '')) + fila('Flete', fmt(r.flete)) + fila('Seguro', fmt(r.seguro) + nSeg) +
        '<div class="ped-sub" style="border-top:1px solid var(--line,#d5deea);padding-top:4px;margin-top:4px"><b>CIF imponible:</b> <b>' + fmt(r.cif) + '</b></div>';
    }
    return h + '</div>';
  }
  function ceEditar(v) { CE = !!v; pintarCalculos(); }
  function ceGuardar() {
    var c = CA, mon = (c.o.pedido || {}).moneda || 'USD';
    var num = function (id) { var t = ($(id).value || '').trim(); return t === '' ? null : Number(t); };
    var fb = num('ceFob'), fl = num('ceFlete'), pc = num('ceSegPct'), mn = num('ceSegMin');
    if ([fb, fl, pc, mn].some(function (x) { return x != null && !(x >= 0); })) { toast('Hay un importe inválido'); return; }
    var ps = [rest('operaciones?id=eq.' + c.id, { metodo: 'PATCH', cuerpo: { fob_imponible: fb, seguro_pct: pc, seguro_minimo: mn } })];
    // flete: una sola obligación «Flete»
    var ex = c.obl.filter(function (x) { return x.concepto === 'Flete'; }), otros = 0;
    ex.slice(1).forEach(function (x) { otros += Number(x.monto); });
    var m = r2((fl || 0) - otros);
    if (m < 0) { toast('Hay otros cargos de flete que suman más que ese importe'); return; }
    if (ex.length) { if (Math.abs(Number(ex[0].monto) - m) > 0.004) ps.push(rest('obligaciones?id=eq.' + ex[0].id, { metodo: 'PATCH', cuerpo: { monto: m } })); }
    else if (m > 0) ps.push(rest('obligaciones', { metodo: 'POST', cuerpo: { operacion_id: c.id, concepto: 'Flete', moneda: mon, monto: m, credito_fiscal: 0 } }));
    if (pc == null && mn == null && c.segInfo) c.obl.filter(function (x) { return x.concepto === 'Seguro' && x.id; }).forEach(function (x) { ps.push(rest('obligaciones?id=eq.' + x.id, { metodo: 'PATCH', cuerpo: { monto: 0 } })); });
    Promise.all(ps).then(function () {
      FI.fob_imponible = fb; FI.seguro_pct = pc; FI.seguro_minimo = mn;
      bitacora(c.id, 'cálculo: base del CIF', { fob_imponible: fb, flete: fl, seguro_pct: pc, seguro_minimo: mn });
      CE = false; toast('Guardado'); calculos(c.id);
    }).catch(function (e) { toast(e.message || e); });
  }
  // ---- edición de tributos y gastos directamente en la tabla
  var TE = null, GE = null;
  function cp(x) { return JSON.parse(JSON.stringify(x)); }
  function tablaTribEd() {
    return '<div class="tabla-items"><table><thead><tr><th>Tributo</th><th>Se calcula sobre</th><th>Monto base</th><th>%</th><th>Tipo</th><th></th></tr></thead><tbody>' +
      TE.rows.map(function (t, k) {
        if (t._del) return '';
        return '<tr><td><input id="te' + k + 'n" value="' + esc(t.tributo) + '" class="cel" style="width:150px"></td><td><select id="te' + k + 'b" class="cel">' +
          ['cif', 'base_iva'].concat(t.base_tipo === 'fob' || t.base_tipo === 'manual' ? [t.base_tipo] : []).map(function (b) { return '<option value="' + b + '"' + (b === t.base_tipo ? ' selected' : '') + '>' + esc(BASES[b]) + '</option>'; }).join('') + '</select></td>' +
          '<td class="n"><input id="te' + k + 'f" type="number" step="any" value="' + esc(t.base_imponible) + '" class="cel" style="width:80px"></td>' +
          '<td class="n"><input id="te' + k + 'p" type="number" step="any" value="' + Math.round(t.alicuota * 10000) / 100 + '" class="cel" style="width:64px"></td>' +
          '<td><select id="te' + k + 'c" class="cel"><option value="0"' + (t.es_credito ? '' : ' selected') + '>Costo</option><option value="1"' + (t.es_credito ? ' selected' : '') + '>Crédito</option></select></td>' +
          '<td>' + tachoBtn('IMP.tribQuitar(' + k + ')', 'Quitar') + '</td></tr>'; }).join('') +
      '</tbody></table></div>' + (TE.rows.some(function (t) { return !t._del && t.base_tipo === 'manual'; }) ? '<div class="ped-sub">En «Monto fijo» poné el monto base y 100 de %. El monto base solo se usa en «Monto fijo».</div>' : '') +
      '<div class="acciones" style="margin-top:8px"><button class="btn" onclick="IMP.tribGuardar()">Guardar cambios</button><button class="btn sec" onclick="IMP.tribFila()">＋ Fila</button><button class="btn sec" onclick="IMP.tribCancelar()">Cancelar</button></div>';
  }
  function tribEditar() { TE = { rows: cp(CA.trib) }; pintarCalculos(); }
  function leerTE() { TE.rows.forEach(function (t, k) { if (t._del) return; t.tributo = $('te' + k + 'n').value; t.base_tipo = $('te' + k + 'b').value; t.base_imponible = $('te' + k + 'f').value; t.alicuota = Number($('te' + k + 'p').value || 0) / 100; t.es_credito = $('te' + k + 'c').value === '1'; }); }
  function tribFila() { leerTE(); TE.rows.push({ tributo: '', base_tipo: 'base_iva', base_imponible: 0, alicuota: 0, es_credito: false }); pintarCalculos(); }
  function tribQuitar(k) { leerTE(); if (TE.rows[k].id) TE.rows[k]._del = true; else TE.rows.splice(k, 1); pintarCalculos(); }
  function tribCancelar() { TE = null; pintarCalculos(); }
  function tribGuardar() {
    leerTE(); var ps = [], mal = false, mx = 0, orig = {}; CA.trib.forEach(function (t) { orig[t.id] = t; if (t.orden > mx) mx = t.orden; });
    TE.rows.forEach(function (t) {
      if (t._del) { ps.push(delConCopia('tributos_operacion', t.id, CA.id, 'tributo quitado')); return; }
      var c = { tributo: (t.tributo || '').trim(), base_tipo: t.base_tipo, base_imponible: Number(t.base_imponible || 0), alicuota: t.alicuota, es_credito: t.es_credito };
      if (!c.tributo) { mal = true; return; }
      if (!t.id) { c.operacion_id = CA.id; c.orden = ++mx; ps.push(rest('tributos_operacion', { metodo: 'POST', cuerpo: c })); return; }
      var x = orig[t.id];
      if (x.tributo !== c.tributo || x.base_tipo !== c.base_tipo || (c.base_tipo === 'manual' && Number(x.base_imponible) !== c.base_imponible) || Number(x.alicuota) !== c.alicuota || x.es_credito !== c.es_credito) {
        if (c.base_tipo !== 'manual') delete c.base_imponible;
        ps.push(rest('tributos_operacion?id=eq.' + t.id, { metodo: 'PATCH', cuerpo: c }));
      }
    });
    if (mal) { toast('Hay un tributo sin nombre'); return; }
    var n = ps.length; Promise.all(ps).then(function () { if (n) bitacora(CA.id, 'tributos editados', { cambios: n }); TE = null; toast(n ? 'Cambios guardados' : 'Sin cambios'); calculos(CA.id); }).catch(function (e) { toast(e.message || e); });
  }
  var LOG = ['Flete no imponible', 'Almacenaje y manipuleo', 'Transporte nacional'];
  var SEC = { hon: 'Honorarios despachante', log: 'Gastos logística y almacenaje local' };
  function enSec(sec, x) { return (sec === 'log') === (LOG.indexOf(x.concepto) >= 0); }
  function gastosSec(sec) {
    return CA.obl.filter(function (x) { return x.concepto !== 'Impuestos' && x.concepto !== 'Flete' && x.concepto !== 'Seguro' && x.concepto !== 'Costo de transferencia' && CA.r.grupo[x.concepto] && CA.r.grupo[x.concepto] !== 'proveedor' && enSec(sec, x); });
  }
  function tablaGastos(sec) {
    var c = CA, gastos = gastosSec(sec);
    var h = '<div class="sub" style="display:flex;align-items:center;gap:8px"><span style="flex:1">' + SEC[sec] + '</span>' +
      (!GE && can('imp.costos') ? '<button class="chip" style="padding:2px 10px;font-size:15px;text-transform:none;margin-left:auto" title="Editar ' + SEC[sec].toLowerCase() + '" onclick="IMP.gastEditar(\'' + sec + '\')">✎</button>' : '') + '</div>';
    if (GE && GE.sec === sec) return h + tablaGastoEd();
    return h + (gastos.length ? '<div class="tabla-items ajusta"><table><colgroup><col style="width:31%"><col style="width:11%"><col style="width:19%"><col style="width:19%"><col style="width:20%"></colgroup><thead><tr><th>Concepto</th><th>' + (sec === 'log' ? 'Cant./días' : 'Cant.') + '</th><th>Unitario</th><th>Total</th><th>IVA créd.</th></tr></thead><tbody>' +
      gastos.map(function (x) {
        var mu = c.mult[x.concepto];
        return '<tr><td class="d">' + esc(x.concepto) + (x.vencimiento ? '<div class="ped-sub">vence ' + esc(fecha(x.vencimiento)) + '</div>' : '') + '</td><td class="n">' + (mu ? x._q + (x.concepto === 'Almacenaje y manipuleo' ? ' d' : '') : '') +
          '</td><td class="n">' + fmt(mu ? x.monto_unit : x.monto) + '</td><td class="n">' + fmt(x.monto) + '</td><td class="n">' + fmt(x.credito_fiscal) + '</td></tr>'; }).join('') +
      '</tbody><tfoot><tr><td colspan="3">Total</td><td class="n">' + fmt(gastos.reduce(function (t, x) { return t + Number(x.monto); }, 0)) + '</td><td class="n">' + fmt(gastos.reduce(function (t, x) { return t + Number(x.credito_fiscal); }, 0)) + '</td></tr></tfoot></table></div>'
      : '<div class="ped-sub">Todavía no hay conceptos cargados.</div>');
  }
  function tablaGastoEd() {
    var op = CA.conceptos.filter(function (k) { return k.concepto !== 'Impuestos' && k.concepto !== 'Flete' && k.concepto !== 'Seguro' && k.concepto !== 'Costo de transferencia' && GRUPOS[k.grupo] && enSec(GE.sec, k); });
    return (GE.sec === 'hon' ? '<div class="ped-sub" style="display:flex;align-items:center;gap:8px"><b>Cantidad global</b><input id="geGlob" type="number" min="1" step="1" value="' + esc(GE.glob) + '" class="cel" style="width:70px"></div><div class="ped-sub">Se aplica a Digitalización, Gastos operativos, Honorarios por despacho, SEDI y Viáticos y refrigerios en los renglones que no tengan cantidad propia.</div>' : '') +
      '<div class="tabla-items"><table><thead><tr><th>Concepto</th><th>' + (GE.sec === 'log' ? 'Cant. / días' : 'Cant.') + '</th><th>Monto unitario</th><th>IVA crédito unit.</th><th></th></tr></thead><tbody>' +
      GE.rows.map(function (x, k) {
        if (x._del) return '';
        var mu = !!CA.mult[x.concepto];
        return '<tr><td><select id="ge' + k + 'k" class="cel" onchange="IMP.gastCambia()">' + op.map(function (c) { return '<option' + (c.concepto === x.concepto ? ' selected' : '') + '>' + esc(c.concepto) + '</option>'; }).join('') + '</select></td>' +
          '<td class="n">' + (mu ? '<input id="ge' + k + 'q" type="number" min="1" step="1" placeholder="' + (CA.usaG[x.concepto] ? 'global' : '1') + '" value="' + esc(x.cantidad == null ? '' : x.cantidad) + '" class="cel" style="width:64px">' : '<span class="ped-sub">1</span>') + '</td>' +
          '<td class="n"><input id="ge' + k + 'm" type="number" step="any" value="' + esc(x.monto) + '" class="cel" style="width:90px"></td>' +
          '<td class="n"><input id="ge' + k + 'c" type="number" step="any" placeholder="21 %" value="' + esc(x.credito_fiscal) + '" class="cel" style="width:80px"></td>' +
          '<td>' + tachoBtn('IMP.gastQuitar(' + k + ')', 'Quitar') + '</td></tr>'; }).join('') +
      '</tbody></table></div><div class="ped-sub">Cantidad vacía = se usa la global (en almacenaje, 1 día). El monto y el IVA son por unidad; si dejás el IVA vacío se calcula el 21 %.</div>' +
      '<div class="acciones" style="margin-top:8px"><button class="btn" onclick="IMP.gastGuardar()">Guardar cambios</button><button class="btn sec" onclick="IMP.gastFila()">＋ Fila</button><button class="btn sec" onclick="IMP.gastCancelar()">Cancelar</button></div>';
  }
  function gastEditar(sec) {
    GE = { sec: sec || 'hon', glob: CA.gq, rows: cp(gastosSec(sec || 'hon')) };
    GE.rows.forEach(function (x) { if (CA.mult[x.concepto]) { x.monto = x.monto_unit; x.credito_fiscal = x.credito_unit; } });
    pintarCalculos();
  }
  function leerGE() {
    var g = $('geGlob'); if (g) GE.glob = g.value;
    GE.rows.forEach(function (x, k) { if (x._del) return; x.concepto = $('ge' + k + 'k').value; var q = $('ge' + k + 'q'); if (q) x.cantidad = q.value; x.monto = $('ge' + k + 'm').value; x.credito_fiscal = $('ge' + k + 'c').value; });
  }
  function gastCambia() { leerGE(); pintarCalculos(); }
  function gastFila() { leerGE(); GE.rows.push({ concepto: GE.sec === 'log' ? 'Flete no imponible' : 'SEDI', cantidad: null, monto: '', credito_fiscal: '' }); pintarCalculos(); }
  function gastQuitar(k) { leerGE(); if (GE.rows[k].id) GE.rows[k]._del = true; else GE.rows.splice(k, 1); pintarCalculos(); }
  function gastCancelar() { GE = null; pintarCalculos(); }
  function gastGuardar() {
    leerGE(); var ps = [], mal = false, orig = {}; CA.obl.forEach(function (x) { orig[x.id] = x; });
    var glob = GE.sec === 'hon' ? Math.round(Number(GE.glob || 1)) : CA.gq;
    if (!(glob >= 1)) { toast('La cantidad global tiene que ser 1 o más'); return; }
    var nul0 = function (v) { return v == null ? null : Number(v); };
    GE.rows.forEach(function (x) {
      if (x._del) { ps.push(delConCopia('obligaciones', x.id, CA.id, 'gasto quitado')); return; }
      if (x.monto === '' || isNaN(Number(x.monto))) { mal = true; return; }
      var mu = Number(x.monto), cu = x.credito_fiscal === '' || x.credito_fiscal == null ? r2(mu * 0.21) : Number(x.credito_fiscal), c;
      if (CA.mult[x.concepto]) {
        var q = x.cantidad === '' || x.cantidad == null ? null : Math.round(Number(x.cantidad));
        if (q != null && !(q >= 1)) { mal = true; return; }
        var eq = q != null ? q : (CA.usaG[x.concepto] ? glob : 1);
        c = { concepto: x.concepto, cantidad: q, monto_unit: mu, credito_unit: cu, monto: r2(mu * eq), credito_fiscal: r2(cu * eq) };
      } else c = { concepto: x.concepto, cantidad: null, monto_unit: null, credito_unit: null, monto: mu, credito_fiscal: cu };
      if (!x.id) { c.operacion_id = CA.id; c.moneda = (CA.o.pedido || {}).moneda || 'USD'; ps.push(rest('obligaciones', { metodo: 'POST', cuerpo: c })); return; }
      var y = orig[x.id];
      if (y.concepto !== c.concepto || nul0(y.cantidad) !== c.cantidad || nul0(y.monto_unit) !== c.monto_unit || nul0(y.credito_unit) !== c.credito_unit || Number(y.monto) !== c.monto || Number(y.credito_fiscal) !== c.credito_fiscal)
        ps.push(rest('obligaciones?id=eq.' + x.id, { metodo: 'PATCH', cuerpo: c }));
    });
    if (mal) { toast('Revisá los montos y las cantidades'); return; }
    if (GE.sec === 'hon' && glob !== CA.gq) ps.push(rest('operaciones?id=eq.' + CA.id, { metodo: 'PATCH', cuerpo: { gastos_cantidad: glob } }));
    var n = ps.length; Promise.all(ps).then(function () { FI.gastos_cantidad = glob; if (n) bitacora(CA.id, SEC[GE.sec].toLowerCase() + ' editados', { cambios: n, cantidad_global: glob }); GE = null; toast(n ? 'Cambios guardados' : 'Sin cambios'); calculos(CA.id); })
      .catch(function (e) { toast(/foreign|aplicaciones/i.test(e.message) ? 'Un gasto tiene pagos aplicados: no se puede sacar' : (e.message || e)); });
  }

  function defaults(id) {
    rest('rpc/cargar_defaults_calculo', { metodo: 'POST', cuerpo: { p_op: id } }).then(function () { bitacora(id, 'valores por defecto cargados'); toast('Valores cargados'); calculos(id); })
      .catch(function (e) { toast(e.message || e); });
  }
  var VC = false;
  function vcEditar(v) { VC = !!v; pintarCalculos(); }
  function guardarCriterio(id) {
    var v = vv('cvCrit'), cau = vv('cvCau'), ref = Number(v || 0) * CA.r.q;
    rest('operaciones?id=eq.' + id, { metodo: 'PATCH', cuerpo: { valor_criterio_unit: v === '' ? null : Number(v), caucion: cau === '' ? null : Number(cau), valor_garantizar: v === '' ? null : r2(ref - CA.r.fobImp) } })
      .then(function () { FI.valor_criterio_unit = v === '' ? null : Number(v); FI.caucion = cau === '' ? null : Number(cau); VC = false; toast('Guardado'); calculos(id); })
      .catch(function (e) { toast(e.message || e); });
  }
  function editarTributo(tid) {
    var t = CA.trib.filter(function (x) { return x.id === tid; })[0], nuevo = !t;
    if (nuevo) t = { tributo: '', base_tipo: 'base_iva', base_imponible: 0, alicuota: 0, es_credito: false };
    $('hoja').innerHTML = '<h2 class="vt">' + (nuevo ? 'Agregar tributo' : 'Editar tributo') + '</h2>' + dato('trNom', 'Tributo', t.tributo) +
      '<div class="sub">Se calcula sobre</div><select id="trBase">' + Object.keys(BASES).map(function (k) { return '<option value="' + k + '"' + (k === t.base_tipo ? ' selected' : '') + '>' + esc(BASES[k]) + '</option>'; }).join('') + '</select>' +
      dato('trFijo', 'Monto base (solo si es «Monto fijo»)', t.base_imponible, 'number') + dato('trPct', 'Alícuota (%) — en «Monto fijo» poné 100', Math.round(t.alicuota * 10000) / 100, 'number') +
      '<div class="sub">Tipo</div><select id="trCred"><option value="0"' + (t.es_credito ? '' : ' selected') + '>Costo (se paga y suma al costo)</option><option value="1"' + (t.es_credito ? ' selected' : '') + '>Crédito fiscal (se recupera)</option></select>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.guardarTributo(\'' + (nuevo ? '' : tid) + '\')">Guardar</button><button class="btn sec" onclick="IMP.calculos(\'' + CA.id + '\')">Cancelar</button>' +
      (nuevo ? '' : '' + tachoBtn('IMP.borrarTributo(\'' + tid + '\')', 'Quitar', 'margin-left:auto') + '') + '</div>';
  }
  function guardarTributo(tid) {
    var nom = vv('trNom'); if (!nom) { toast('Poné el nombre del tributo'); return; }
    var c = { tributo: nom, base_tipo: $('trBase').value, base_imponible: Number(vv('trFijo') || 0), alicuota: Number(vv('trPct') || 0) / 100, es_credito: $('trCred').value === '1' };
    var mx = 0; CA.trib.forEach(function (x) { if (x.orden > mx) mx = x.orden; });
    var q = tid ? rest('tributos_operacion?id=eq.' + tid, { metodo: 'PATCH', cuerpo: c }) : (c.operacion_id = CA.id, c.orden = mx + 1, rest('tributos_operacion', { metodo: 'POST', cuerpo: c }));
    q.then(function () { bitacora(CA.id, tid ? 'tributo editado' : 'tributo agregado', c); calculos(CA.id); }).catch(function (e) { toast(e.message || e); });
  }
  function borrarTributo(tid) {
    if (!confirm('¿Sacar este tributo?')) return;
    delConCopia('tributos_operacion', tid, CA.id, 'tributo quitado').then(function () { calculos(CA.id); }).catch(function (e) { toast(e.message || e); });
  }
  function editarGasto(gid) {
    var x = CA.obl.filter(function (y) { return y.id === gid; })[0], nuevo = !x;
    if (nuevo) x = { concepto: '', monto: '', credito_fiscal: '', vencimiento: '' };
    var op = CA.conceptos.filter(function (k) { return k.concepto !== 'Impuestos' && GRUPOS[k.grupo]; });
    $('hoja').innerHTML = '<h2 class="vt">' + (nuevo ? 'Agregar gasto' : 'Editar gasto') + '</h2><div class="sub">Concepto</div><select id="gsCon">' +
      op.map(function (k) { return '<option' + (k.concepto === x.concepto ? ' selected' : '') + '>' + esc(k.concepto) + '</option>'; }).join('') + '</select>' +
      dato('gsMon', 'Monto sin IVA', x.monto, 'number') + dato('gsCre', 'IVA crédito fiscal (vacío = 21 % del monto)', x.credito_fiscal, 'number') + dato('gsVen', 'Vencimiento (opcional)', x.vencimiento, 'date') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.guardarGasto(\'' + (nuevo ? '' : gid) + '\')">Guardar</button><button class="btn sec" onclick="IMP.calculos(\'' + CA.id + '\')">Cancelar</button>' +
      (nuevo ? '' : '' + tachoBtn('IMP.borrarGasto(\'' + gid + '\')', 'Quitar', 'margin-left:auto') + '') + '</div>';
  }
  function guardarGasto(gid) {
    if (vv('gsMon') === '') { toast('Poné el monto'); return; }
    var m = Number(vv('gsMon')), c = { concepto: $('gsCon').value, monto: m, credito_fiscal: vv('gsCre') === '' ? r2(m * 0.21) : Number(vv('gsCre')), vencimiento: nul(vv('gsVen')) };
    var q = gid ? rest('obligaciones?id=eq.' + gid, { metodo: 'PATCH', cuerpo: c }) : (c.operacion_id = CA.id, c.moneda = (CA.o.pedido || {}).moneda || 'USD', rest('obligaciones', { metodo: 'POST', cuerpo: c }));
    q.then(function () { bitacora(CA.id, gid ? 'gasto editado' : 'gasto agregado', c); calculos(CA.id); }).catch(function (e) { toast(e.message || e); });
  }
  function borrarGasto(gid) {
    if (!confirm('¿Sacar este gasto?')) return;
    delConCopia('obligaciones', gid, CA.id, 'gasto quitado').then(function () { calculos(CA.id); })
      .catch(function (e) { toast(/foreign|aplicaciones/i.test(e.message) ? 'Tiene pagos aplicados: no se puede sacar' : e.message); });
  }

  /** Saca las fotos del Excel original que quedó guardado y se las pone a los productos que no tienen. */
  var traerBusy = false;
  function traerFotos(opId) {
    if (traerBusy) return; traerBusy = true;
    var b = $('impFotosBtn'), msg = function (t) { if (b) b.textContent = t; }, fuente = '', deFactura = false;
    msg('Buscando el Excel guardado…');
    var buscar = (FI.proforma_path && /\.xlsx$/i.test(FI.proforma_path)) ? Promise.resolve(FI.proforma_path) :
      rest('archivos_a_drive?operacion_id=eq.' + opId + '&tipo=eq.factura_proveedor&select=ruta').then(function (r) {
        var l = (r || []).map(function (x) { return x.ruta; }).filter(function (x) { return /\.xlsx$/i.test(x || ''); }).sort();
        if (!l.length) throw new Error('No hay un Excel guardado en esta operación'); deFactura = true; return l[l.length - 1];
      });
    buscar.then(function (ruta) {
      fuente = ruta; msg('Descargando el Excel…');
      return firmar([ruta]).then(function (m) {
        var u = m[ruta]; if (!u) throw new Error('No pude abrir el Excel guardado');
        return fetch(u).then(function (r) { if (!r.ok) throw new Error('No pude descargar el Excel'); return r.arrayBuffer(); });
      });
    }).then(function (buf) {
      msg('Buscando las fotos…');
      return Proforma.leerProforma(buf).then(function (d) { return Proforma.fotos(buf, d.items).then(function (fs) { return [d, fs]; }); });
    }).then(function (r) {
      var d = r[0], fs = r[1], dir = fuente.replace(/[^\/]+$/, ''), stamp = Date.now();
      var libres = (FI.items || []).filter(function (i) { return !i.foto_path; }), usados = {}, porLinea = {};
      if (deFactura) {   // los renglones de la operación no tienen la misma numeración que el Excel: se emparejan por código
        d.items.forEach(function (n) {
          var m = libres.filter(function (v) { return !usados[v.id] && clave(v.codigo || '') && clave(v.codigo || '') === clave(n.codigo || ''); })[0];
          if (m) { usados[m.id] = true; porLinea[n.linea] = m; }
        });
      } else libres.forEach(function (i) { porLinea[i.linea] = i; });
      var lista = fs.filter(function (x) { return porLinea[x.linea]; }), hechas = 0, falla = 0;
      if (!lista.length) throw new Error('No encontré fotos para estos productos');
      function una() {
        var x = lista.shift(); if (!x) return Promise.resolve();
        var it = porLinea[x.linea], ruta = dir + 'fotos/t' + stamp + '-' + x.linea + '.jpg';
        return achicar(new Blob([x.bytes]), 560).then(function (bl) { return subir(ruta, bl, 'image/jpeg'); })
          .then(function () { return rest('operacion_items?id=eq.' + it.id, { metodo: 'PATCH', cuerpo: { foto_path: ruta } }); })
          .then(function () { msg('Subiendo fotos (' + (++hechas) + ')…'); }).catch(function () { falla++; }).then(una);
      }
      return Promise.all([una(), una(), una(), una()]).then(function () { return [hechas, falla]; });
    }).then(function (r) { traerBusy = false; toast(r[0] + ' fotos cargadas' + (r[1] ? ' · ' + r[1] + ' fallaron' : '')); ficha(opId); })
      .catch(function (e) { traerBusy = false; msg('📷 Traer fotos del Excel guardado'); toast(e.message || e); });
  }

  // ------------------------------------------------------------ pestañas y archivos de Drive
  var CRUZ = '<button class="chip" style="margin-left:auto;padding:2px 11px;font-size:16px;text-transform:none" title="Cerrar" onclick="cerrarHoja()">✕</button>';
  var CARPETA = '<svg width="22" height="18" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" style="vertical-align:middle"><path d="M2 4a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"/></svg>';
  function pestanas(id, act) {
    var it = [['op', 'Operación']].concat(E.perm.dinero ? [['calc', 'Cálculos'], ['precio', 'Precio'], ['pagos', 'Pagos'], ['ret', 'Retiros']] : []);
    var fn = { op: 'ficha', calc: 'calculos', precio: 'precio', pagos: 'pagos', ret: 'retiros' };
    var carp = '<span role="tab" title="Archivos" aria-label="Archivos" aria-selected="' + (act === 'arch') + '" style="flex:0 0 auto;padding:8px 12px;cursor:pointer;margin-bottom:-1px;border-bottom:3px solid ' + (act === 'arch' ? '#1E3A5F' : 'transparent') + ';color:' + (act === 'arch' ? '#1E3A5F' : 'var(--text-secondary,#5b6b80)') + '"' + (act === 'arch' ? '' : ' onclick="IMP.archivos(\'' + id + '\')"') + '>' + CARPETA + '</span>';
    return solapasLinea(it, act, function (k) { return "IMP." + fn[k] + "('" + id + "')"; }, carp);
  }
  function icono(m) {
    m = String(m || '');
    return /pdf/.test(m) ? '📕' : /image/.test(m) ? '🖼️' : /sheet|excel|csv/.test(m) ? '📗' : /word|document|text/.test(m) ? '📘' : /zip|compressed/.test(m) ? '🗜️' : /folder/.test(m) ? '📁' : '📄';
  }
  function tam(b) { b = Number(b || 0); return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : b ? b + ' B' : ''; }
  // documento extra: se guarda en Supabase (bucket privado) y se encola para que el script lo copie a la carpeta de la operación en Drive
  function archSubir(id) {
    var i = document.createElement('input'); i.type = 'file'; i.multiple = true;
    i.onchange = function () { var fs = Array.prototype.slice.call(i.files || []); if (fs.length) archSubirLista(id, fs); };
    i.click();
  }
  function archSubirLista(id, fs) {
    var grande = fs.filter(function (f) { return f.size > 50 * 1024 * 1024; })[0];
    if (grande) { toast('"' + grande.name + '" pesa más de 50 MB'); return; }
    var n = 0, yr = new Date().getFullYear();
    toast('Subiendo ' + fs.length + ' archivo' + (fs.length === 1 ? '' : 's') + '…');
    fs.reduce(function (p, f) {
      return p.then(function () {
        var ext = (String(f.name).match(/\.[A-Za-z0-9]{1,8}$/) || [''])[0].toLowerCase(), ruta = 'documentos/' + yr + '/' + id + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext;
        return subir(ruta, f, f.type || 'application/octet-stream').then(function () {
          return rest('archivos_a_drive', { metodo: 'POST', cuerpo: { operacion_id: id, ruta: ruta, tipo: 'documento_extra', mime: f.type || null, nombre: f.name } });
        }).then(function () { n++; bitacora(id, 'documento subido', { nombre: f.name }); });
      });
    }, Promise.resolve()).then(function () { toast(n + ' documento' + (n === 1 ? '' : 's') + ' subido' + (n === 1 ? '' : 's')); archivos(id); })
      .catch(function (e) { toast(e.message || e); archivos(id); });
  }
  function archivos(id) {
    var o = FI;
    $('hoja').innerHTML = '<div class="vacio">Cargando archivos…</div>';
    Promise.all([rest('documentos?operacion_id=eq.' + id + '&select=id,tipo,nombre,drive_url,carpeta,mime,modificado_en,tamano&order=carpeta.asc.nullsfirst,nombre.asc'),
                 rest('archivos_a_drive?operacion_id=eq.' + id + '&subido_en=is.null&select=id,nombre,mime,ruta,creado_en&order=creado_en').catch(function () { return []; })])
    .then(function (rr) { return firmar((rr[1] || []).map(function (x) { return x.ruta; })).then(function (u) { rr.urls = u; return rr; }); })
    .then(function (rr) {
      var l = rr[0], cola = rr[1] || [], urls = rr.urls || {};
      var grupos = {}, orden = [];
      l.forEach(function (x) { var k = x.carpeta || ''; if (!grupos[k]) { grupos[k] = []; orden.push(k); } grupos[k].push(x); });
      var h = '<h2 style="display:flex;align-items:center;gap:8px">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc((o.pedido || {}).codigo_interno)) + ((o.pedido || {}).proveedor ? ' · ' + esc(o.pedido.proveedor.nombre) : '') + ' · archivos' + CRUZ + '</h2>' + pestanas(id, 'arch');
      if (o.drive_folder_url) h += '<div class="ped-sub">' + (o.drive_sync_en ? 'Actualizado el ' + esc(new Date(o.drive_sync_en).toLocaleString('es-AR')) + ' · se actualiza solo cada 15 minutos.' : '') + '</div>';
      if (can('imp.archivos')) h += '<div class="acciones"><button class="btn" onclick="IMP.archSubir(\'' + id + '\')">＋ Subir documento</button></div>' +
        '<div class="ped-sub">Se guarda en Supabase y se copia a la carpeta de la operación en Drive en los próximos minutos.</div>';
      if (cola.length) h += '<div class="sub">Subiendo a Drive (' + cola.length + ')</div>' + cola.map(function (x) {
        return '<a href="' + esc(urls[x.ruta] || '#') + '" target="_blank" rel="noopener" style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line);color:inherit;text-decoration:none"><span style="font-size:22px">' + icono(x.mime) + '</span><span style="flex:1;min-width:0"><span style="display:block;word-break:break-word">' + esc(x.nombre) + '</span><span class="ped-sub" style="display:block">' + (o.op_numero ? 'En cola: pasa a la carpeta de Drive en unos minutos' : 'Espera: se sube a Drive cuando la operación tenga N° de OP') + '</span></span></a>'; }).join('');
      if (!l.length && !cola.length) h += '<div class="ped-msg">' + (o.drive_folder_url ? 'La carpeta todavía no tiene archivos, o todavía no se actualizó el listado.' :
        (o.op_numero ? 'Todavía no se encontró la carpeta de esta operación en Drive. Aparece sola cuando exista una carpeta con el N° ' + esc(o.op_numero) + ' en el nombre.' :
        'Esta operación todavía no tiene N° de OP: cuando lo tenga, se busca su carpeta en Drive.')) + '</div>';
      orden.forEach(function (k) {
        h += '<div class="sub">' + (k ? '📁 ' + esc(k) : 'Carpeta principal') + ' (' + grupos[k].length + ')</div>' + grupos[k].map(function (x) {
          return '<a href="#" onclick="IMP.docAbrir(\'documentos\',\'' + x.id + '\');return false" style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line);color:inherit;text-decoration:none">' +
            '<span style="font-size:22px">' + icono(x.mime) + '</span><span style="flex:1;min-width:0"><span style="display:block;word-break:break-word">' + esc(x.nombre) + '</span>' +
            '<span class="ped-sub" style="display:block">' + (x.modificado_en ? esc(new Date(x.modificado_en).toLocaleDateString('es-AR')) : '') + (x.tamano ? ' · ' + tam(x.tamano) : '') + '</span></span></a>';
        }).join('');
      });
      h += '<div class="acciones" style="margin-top:14px"><button class="btn sec" onclick="cerrarHoja()">Cerrar</button></div>';
      $('hoja').innerHTML = h;
    }).catch(function (e) { $('hoja').innerHTML = '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }

  // ------------------------------------------------------------ fotos de productos
  /** Reduce la foto (los originales pesan cientos de KB) a una miniatura de buena calidad. */
  function achicar(blob, max) {
    return createImageBitmap(blob).then(function (bm) {
      var k = Math.min(1, max / Math.max(bm.width, bm.height)), c = document.createElement('canvas'), x;
      c.width = Math.max(1, Math.round(bm.width * k)); c.height = Math.max(1, Math.round(bm.height * k));
      x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bm, 0, 0, c.width, c.height);
      return new Promise(function (ok, ko) { c.toBlob(function (b) { b ? ok(b) : ko(new Error('Imagen inválida')); }, 'image/jpeg', 0.8); });
    });
  }
  /** URLs temporales (1 h) para ver las fotos del bucket privado. */
  function firmar(paths) {
    paths = paths.filter(Boolean);
    if (!paths.length) return Promise.resolve({});
    return acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/storage/v1/object/sign/proformas', { method: 'POST',
        headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresIn: 3600, paths: paths }) });
    }).then(function (r) { return r.json(); }).then(function (l) {
      var m = {}; (Array.isArray(l) ? l : []).forEach(function (x) { if (x.signedURL) m[x.path] = CONFIG.supabase_url + '/storage/v1' + x.signedURL; });
      return m;
    }).catch(function () { return {}; });
  }
  /** Trae un archivo de Drive a través de la app (quien lo mira no necesita acceso al Drive) y lo muestra con opción de descargar. */
  function docAbrir(tabla, id) {
    toast('Abriendo…');
    acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/drive-descargar', { method: 'POST',
        headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ tabla: tabla, id: id }) });
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'No pude abrir el archivo'); });
      var nom = decodeURIComponent(r.headers.get('X-Nombre') || 'archivo'), mime = r.headers.get('X-Mime') || '';
      return r.blob().then(function (b) { docVisor(new Blob([b], { type: mime || b.type }), nom, mime || b.type); });
    }).catch(function (e) { toast(e.message || e); });
  }
  function docVisor(blob, nombre, mime) {
    var u = URL.createObjectURL(blob), v = document.createElement('div'), img = /^image\//.test(mime), pdf = /pdf/i.test(mime);
    var cerrar = function () { URL.revokeObjectURL(u); if (v.parentNode) v.parentNode.removeChild(v); };
    v.style.cssText = 'position:fixed;inset:0;background:#2b3442;z-index:99;display:flex;flex-direction:column';
    var bs = 'style="background:#fff;color:#1E3A5F;border-radius:8px;padding:8px 12px;text-decoration:none;font-size:14px;border:0;white-space:nowrap"';
    // la barra respeta la muesca y la hora del celular (si no, los botones quedan tapados)
    v.innerHTML = '<div style="display:flex;gap:8px;align-items:center;color:#fff;background:#1E3A5F;padding:calc(env(safe-area-inset-top,0px) + 44px) 10px 10px">' +
      '<span style="flex:1;min-width:0;word-break:break-word;font-size:14px">' + esc(nombre) + '</span>' +
      '<button ' + bs + ' id="docComp">' + (!img && !pdf ? 'Compartir / guardar' : 'Compartir') + '</button><a ' + bs + ' href="' + u + '" download="' + esc(nombre) + '">Descargar</a><button ' + bs + ' id="docCerrar">Cerrar</button></div>' +
      '<div id="docCuerpo" style="flex:1;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;padding:8px 8px calc(env(safe-area-inset-bottom,0px) + 8px)">' +
      (img ? '<img src="' + u + '" style="width:100%;height:auto;border-radius:6px;background:#fff">' : pdf ? '<div style="color:#fff;text-align:center;padding:20px">Cargando…</div>' :
      '<div style="color:#fff;text-align:center;padding:20px">Este tipo de archivo no se puede ver acá. Tocá <b>Compartir / guardar</b> y elegí <b>Guardar en Archivos</b> o la app para abrirlo (Excel, Word…).</div>') + '</div>';
    document.body.appendChild(v);
    v.querySelector('#docCerrar').onclick = cerrar;
    var comp = v.querySelector('#docComp'), arch = null;
    try { arch = new File([blob], nombre, { type: mime || 'application/octet-stream' }); } catch (e) {}
    if (!(arch && navigator.canShare && navigator.canShare({ files: [arch] }))) comp.style.display = 'none';
    else comp.onclick = function () { navigator.share({ files: [arch], title: nombre }).catch(function () {}); };
    if (!pdf) return;
    var cuerpo = v.querySelector('#docCuerpo');
    // el PDF se dibuja página por página al ancho de la pantalla (el visor propio del celular lo muestra a tamaño real y se corta)
    cargarModulo('pdfvisor').then(function () { return blob.arrayBuffer(); }).then(function (buf) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js?v=01-00';
      return window.pdfjsLib.getDocument({ data: buf }).promise;
    }).then(function (doc) {
      cuerpo.innerHTML = '';
      var ancho = Math.max(200, cuerpo.clientWidth - 16), dpr = Math.min(2, window.devicePixelRatio || 1), p = Promise.resolve();
      for (var n = 1; n <= doc.numPages; n++) (function (n) {
        p = p.then(function () { return doc.getPage(n); }).then(function (pg) {
          var vp1 = pg.getViewport({ scale: 1 }), k = ancho / vp1.width, vp = pg.getViewport({ scale: k * dpr });
          var c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          c.style.cssText = 'width:100%;height:auto;display:block;margin:0 0 8px;background:#fff;border-radius:4px';
          cuerpo.appendChild(c);
          return pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        });
      })(n);
      return p;
    }).catch(function () {
      cuerpo.innerHTML = '<div style="color:#fff;text-align:center;padding:20px">No pude mostrar el PDF acá. Tocá <b>Descargar</b>.</div>';
    });
  }
  function ver(src) {
    var v = document.createElement('div');
    v.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:99;display:flex;align-items:center;justify-content:center;padding:12px';
    v.innerHTML = '<img src="' + src + '" style="max-width:100%;max-height:100%;border-radius:8px">';
    v.onclick = function () { document.body.removeChild(v); };
    document.body.appendChild(v);
  }
  var FOTO_ITEM = null;
  /** Subir o cambiar la foto de un producto (cámara o galería). */
  function elegirFoto(itemId, opId) {
    FOTO_ITEM = { id: itemId, op: opId };
    var i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
    i.onchange = function () {
      var f = i.files && i.files[0]; if (!f) return;
      toast('Subiendo foto…');
      var ruta = new Date().getFullYear() + '/fotos/' + FOTO_ITEM.id + '-' + Date.now() + '.jpg';
      achicar(f, 560).then(function (b) { return subir(ruta, b, 'image/jpeg'); })
        .then(function () { return rest('operacion_items?id=eq.' + FOTO_ITEM.id, { metodo: 'PATCH', cuerpo: { foto_path: ruta } }); })
        .then(function () { toast('Foto guardada'); ficha(FOTO_ITEM.op); })
        .catch(function (e) { toast(e.message || e); });
    };
    i.click();
  }

  /** Cuadro de productos como en el Excel: código, descripción, cantidad, precio, importe y totales. */
  var FL = false, DX = false;
  function datosVer() { DX = !DX; repintar(); }
  function pieFlete(t, o, ed) {
    if (o.flete == null) return '';
    var f = Number(o.flete || 0), x = ed ? '<td></td>' : '', hueco = '<td></td><td></td>';
    var celda = FL
      ? '<input id="impFlete" type="number" step="any" min="0" value="' + esc(f) + '" class="cel" style="width:90px">'
      : fmt(f);
    // Los botones van en una fila propia (ancho completo) para que no se corten en pantallas angostas.
    var botones = FL
      ? '<tr><td colspan="' + (ed ? 8 : 7) + '" style="text-align:right;white-space:normal"><button class="chip" style="padding:6px 14px" onclick="IMP.fleteGuardar(\'' + o.fleteId + '\')">Guardar</button> <button class="chip" style="padding:6px 14px" onclick="IMP.fleteEditar(false)">Cancelar</button></td></tr>'
      : '';
    return '<tr style="color:#5b7fa8"><td colspan="4">Flete interno' + (o.fleteId && !FL && !ed ? ' <button class="chip" style="padding:1px 8px;font-size:14px;text-transform:none" title="Editar flete interno" onclick="IMP.fleteEditar(true)">✎</button>' : '') + '</td>' + hueco + '<td class="n">' + celda + '</td>' + x + '</tr>' + botones +
      '<tr style="color:#5b7fa8"><td colspan="4">TOTAL FOB</td>' + hueco + '<td class="n">' + fmt(t + f) + '</td>' + x + '</tr>';
  }
  function fleteEditar(v) { FL = !!v; repintar(); }
  function fleteGuardar(id) {
    var v = Number($('impFlete').value || 0);
    if (!(v >= 0)) { toast('Importe inválido'); return; }
    rest('operaciones?id=eq.' + id, { metodo: 'PATCH', cuerpo: { flete_interno: v } })
      .then(function () { bitacora(id, 'flete_interno', { importe: v }); FL = false; toast('Flete interno guardado'); ficha(id); })
      .catch(function (e) { toast(e.message || e); });
  }
  function tablaItems(items, moneda, op) {
    var o = op || {}, ed = !!(o.editando && EI), u = 0, t = 0, filas;
    if (ed) {
      filas = EI.rows.map(function (i, k) {
        if (i._del) return '';
        var imp = Math.round(Number(i.cantidad || 0) * Number(i.precio_unit || 0) * 100) / 100; u += Number(i.cantidad || 0); t += imp;
        var src = i.id && o.src ? o.src(i) : '';
        return '<tr><td class="c"><input id="ei' + k + 'l" type="number" value="' + esc(i.linea) + '" class="cel" style="width:44px"></td>' +
          '<td class="f">' + (src ? '<img src="' + src + '" class="mini">' : '') + '</td>' +
          '<td><input id="ei' + k + 'c" value="' + esc(i.codigo || '') + '" class="cel" style="width:90px"></td>' +
          '<td class="d"><input id="ei' + k + 'd" value="' + esc(i.detalle || '') + '" class="cel" style="width:190px"></td>' +
          '<td class="n"><input id="ei' + k + 'q" type="number" value="' + esc(i.cantidad) + '" class="cel" style="width:70px"></td>' +
          '<td class="n"><input id="ei' + k + 'p" type="number" step="any" value="' + esc(i.precio_unit) + '" class="cel" style="width:80px"></td>' +
          '<td class="n">' + fmt(imp) + '</td><td>' + tachoBtn('IMP.itemsQuitar(' + k + ')', 'Quitar') + '</td></tr>';
      }).join('');
    } else filas = items.map(function (i) {
      var imp = Math.round(i.cantidad * i.precio_unit * 100) / 100; u += Number(i.cantidad); t += imp;
      var src = o.src ? o.src(i) : '', foto = src
        ? '<img src="' + src + '" class="mini" onclick="IMP.ver(this.src)">'
        : (o.editar && i.id ? '<button class="mini vacia" onclick="IMP.elegirFoto(\'' + i.id + '\',\'' + o.editar + '\')">＋</button>' : '');
      if (src && o.editar && i.id) foto += '<div><button class="chip" style="padding:1px 8px;font-size:11px" onclick="IMP.elegirFoto(\'' + i.id + '\',\'' + o.editar + '\')">cambiar</button></div>';
      return '<tr><td class="c">' + esc(i.linea) + '</td><td class="f">' + foto + '</td><td>' + esc(i.codigo || '') + '</td><td class="d">' + esc(i.detalle) +
             '</td><td class="n">' + fmt0(i.cantidad) + '</td><td class="n">' + fmt(i.precio_unit) + '</td><td class="n">' + fmt(imp) + '</td></tr>';
    }).join('');
    return '<div class="tabla-items' + (ed ? '' : ' ajusta') + '"><table>' + (ed ? '' : '<colgroup><col style="width:4%"><col style="width:14%"><col style="width:16%"><col style="width:25%"><col style="width:9%"><col style="width:15%"><col style="width:17%"></colgroup>') + '<thead><tr><th>#</th><th>Foto</th><th>Código</th><th style="text-align:left">Descripción</th><th>Cant.</th><th>Precio ' + esc(moneda || 'USD') +
           '</th><th>Importe</th>' + (ed ? '<th></th>' : '') + '</tr></thead><tbody>' + filas + '</tbody><tfoot><tr style="color:#5b7fa8"><td colspan="4">Total</td><td class="n">' + fmt0(u) +
           '</td><td></td><td class="n">' + fmt(t) + '</td>' + (ed ? '<td></td>' : '') + '</tr>' + pieFlete(t, o, ed) + '</tfoot></table></div>';
  }
  // ---- edición de productos directamente en la tabla
  var EI = null, LAST = null;
  function repintar() { pintarFicha.apply(null, LAST); }
  function itemsEditar(opId) { EI = { op: opId, rows: (FI.items || []).map(function (x) { return JSON.parse(JSON.stringify(x)); }) }; repintar(); }
  function leerEI() { EI.rows.forEach(function (r, k) { if (r._del) return; r.linea = $('ei' + k + 'l').value; r.codigo = $('ei' + k + 'c').value; r.detalle = $('ei' + k + 'd').value; r.cantidad = $('ei' + k + 'q').value; r.precio_unit = $('ei' + k + 'p').value; }); }
  function itemsFila() { leerEI(); var mx = 0; EI.rows.forEach(function (r) { if (!r._del && Number(r.linea) > mx) mx = Number(r.linea); }); EI.rows.push({ linea: mx + 1, codigo: '', detalle: '', cantidad: '', precio_unit: '' }); repintar(); }
  function itemsQuitar(k) { leerEI(); if (EI.rows[k].id) EI.rows[k]._del = true; else EI.rows.splice(k, 1); repintar(); }
  function itemsCancelar() { EI = null; repintar(); }
  function itemsGuardar() {
    leerEI();
    var orig = {}, ps = [], mal = false; (FI.items || []).forEach(function (x) { orig[x.id] = x; });
    EI.rows.forEach(function (r) {
      if (r._del) { ps.push(function () { return rest('operacion_items?id=eq.' + r.id, { metodo: 'DELETE' }); }); return; }
      var c = { linea: Number(r.linea), codigo: (r.codigo || '').trim() || null, detalle: (r.detalle || '').trim(), cantidad: Number(r.cantidad), precio_unit: Number(r.precio_unit) };
      if (!c.detalle || !(c.linea > 0) || r.cantidad === '' || r.precio_unit === '' || isNaN(c.cantidad) || isNaN(c.precio_unit)) { mal = true; return; }
      if (!r.id) { c.operacion_id = EI.op; ps.push(function () { return rest('operacion_items', { metodo: 'POST', cuerpo: c }); }); return; }
      var x = orig[r.id];
      if (x.linea !== c.linea || (x.codigo || null) !== c.codigo || x.detalle !== c.detalle || Number(x.cantidad) !== c.cantidad || Number(x.precio_unit) !== c.precio_unit)
        ps.push(function () { return rest('operacion_items?id=eq.' + r.id, { metodo: 'PATCH', cuerpo: c }); });
    });
    if (mal) { toast('Cada producto necesita línea, descripción, cantidad y precio'); return; }
    var quit = EI.rows.filter(function (r) { return r._del && r.id; }).map(function (r) { var x = orig[r.id] || r; return { id: x.id, linea: x.linea, codigo: x.codigo, detalle: x.detalle, cantidad: x.cantidad, precio_unit: x.precio_unit }; });
    if (quit.length) {
      var imp = quit.reduce(function (a, x) { return a + Number(x.cantidad || 0) * Number(x.precio_unit || 0); }, 0);
      var lst = quit.slice(0, 8).map(function (x) { return '· ' + x.linea + ' ' + x.detalle + ' (' + fmt0(x.cantidad) + ' × ' + fmt(x.precio_unit) + ')'; }).join('\n') + (quit.length > 8 ? '\n· y ' + (quit.length - 8) + ' más' : '');
      if (!confirm('Vas a BORRAR ' + quit.length + ' producto' + (quit.length > 1 ? 's' : '') + ' de la operación (' + fmt(imp) + ' de FOB):\n\n' + lst + '\n\nNo se puede deshacer desde la app. ¿Confirmás?')) return;
    }
    var op = EI.op, n = ps.length;
    Promise.all(ps.map(function (f) { return f(); })).then(function () { if (n) bitacora(op, 'productos editados', quit.length ? { cambios: n, quitados: quit } : { cambios: n }); EI = null; toast(n ? 'Cambios guardados' : 'Sin cambios'); ficha(op); })
      .catch(function (e) { toast(e.message || e); });
  }
  function fmt0(n) { return Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 }); }
  function fila(k, v) { return v ? '<div class="ped-sub"><b>' + esc(k) + ':</b> ' + esc(v) + '</div>' : ''; }

  function estado(id, estadoId) {
    rest('operaciones?id=eq.' + id, { metodo: 'PATCH', cuerpo: { estado_id: estadoId } })
      .then(function () {
        rest('eventos', { metodo: 'POST', cuerpo: { operacion_id: id, evento: 'estado cambiado', detalle: { estado_id: estadoId }, usuario: ses && ses.uid } }).catch(function () {});
        toast('Estado actualizado'); abrir();
      }).catch(function (e) { toast(e.message); });
  }
  function editarOp() { var f = $('impOp') && $('impOpFila'); if (!f) return; f.style.display = f.style.display === 'none' ? 'flex' : 'none'; if (f.style.display === 'flex') $('impOp').focus(); }
  function guardarOp(id) {
    var v = ($('impOp').value || '').trim();
    if (!v) { toast('Escribí el N° de OP'); return; }
    rest('operaciones?id=eq.' + id, { metodo: 'PATCH', cuerpo: { op_numero: v } })
      .then(function () { toast('OP guardada'); abrir(); ficha(id); })
      .catch(function (e) { toast(/duplicate|unique/i.test(e.message) ? 'Ese N° de OP ya existe' : e.message); });
  }


  // ------------------------------------------------------------ mail de alta
  function saludo() { var h = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' })) % 24;
    // nunca "buenas noches": de 12 a 17:59 "Buenas tardes"; desde las 18 el mail sale con "Buenos días"
    return (h >= 12 && h < 18) ? 'Buenas tardes' : 'Buenos días'; }
  function rellenar(t, v) { return String(t || '').replace(/\{(\w+)\}/g, function (m, k) { return v[k] != null ? v[k] : m; }); }
  function estadoMail(o) {
    if (o.mail_alta_enviado_en) return '<div class="ped-sub">Enviado el ' + esc(new Date(o.mail_alta_enviado_en).toLocaleString('es-AR')) + '</div>';
    if (o.mail_alta_solicitado_en) return '<div class="ped-sub">En cola: sale en los próximos minutos.</div>';
    if (!o.proforma_liviana_path) return '<div class="ped-sub">Esta operación no tiene proforma cargada desde la app.</div>';
    if (!(o.despachante && o.despachante.envio_activo)) return '<div class="ped-sub">No enviado. El envío está desactivado (⚙ Configuración › Mailing).</div>';
    return '<div class="ped-sub">No enviado.</div>' + (can('imp.mail') ?
      '<div class="acciones"><button class="btn sec" onclick="IMP.pedirMail(\'' + o.id + '\')">Enviar mail de alta</button></div>' : '');
  }
  function pedirMail(id) {
    rest('operaciones?id=eq.' + id + '&mail_alta_enviado_en=is.null', { metodo: 'PATCH', cuerpo: { mail_alta_solicitado_en: new Date().toISOString() } })
      .then(function () { toast('Mail en cola'); ficha(id); }).catch(function (e) { toast(e.message); });
  }

  // ------------------------------------------------------------ alta desde proforma
  var ALTA = null;
  function clave(s) { return norm(s).replace(/[^a-z0-9]/g, ''); }
  function nueva() {
    ALTA = null;
    $('vImport').innerHTML = '<h2 class="vt">Nueva operación</h2>' +
      '<div class="ped-sub">Subí la proforma (Excel o PDF). Vas a revisar los datos antes de confirmar.</div>' +
      '<input type="file" id="impArch" accept=".xlsx,.pdf" onchange="IMP.leerArchivo(this)" style="margin-top:12px">' +
      '<div class="ped-msg" id="impMsg"></div>' +
      '<div class="acciones" style="margin-top:12px"><button class="btn sec" onclick="IMP.abrir(\'imp\')">Volver</button></div>';
  }
  function leerPdf(bytes) {
    var id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()),
        ruta = new Date().getFullYear() + '/' + id + '/proforma.pdf';
    $('impMsg').textContent = 'Subiendo el PDF…';
    return subir(ruta, bytes, 'application/pdf').then(function () {
      $('impMsg').textContent = 'Leyendo el PDF con IA (puede tardar un minuto)…';
      return acceso();
    }).then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/leer-proforma', { method: 'POST',
        headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: ruta }) });
    }).then(function (r) {
      return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'No pude leer el PDF'); ALTA.ruta = ruta; return d; });
    });
  }
  function leerArchivo(inp) {
    var f = inp.files && inp.files[0]; if (!f) return;
    var esPdf = /\.pdf$/i.test(f.name);
    $('impMsg').textContent = 'Leyendo la proforma…';
    Promise.all([f.arrayBuffer(), Promise.all([
      rest('importadores?select=id,nombre&activo=eq.true&order=nombre'), rest('proveedores?select=id,nombre&order=nombre'),
      rest('traders?select=id,nombre&order=nombre'),
      rest('despachantes?select=id,nombre,destinatarios,copia,envio_activo,asunto_plantilla,cuerpo_plantilla&order=nombre')])])
      .then(function (r) {
        ALTA = { buf: new Uint8Array(r[0]), nombre: f.name, tipo: esPdf ? 'pdf' : 'xlsx', imp: r[1][0], prov: r[1][1], tr: r[1][2], desp: r[1][3] };
        return esPdf ? leerPdf(ALTA.buf) : Proforma.leerProforma(ALTA.buf);
      }).then(function (d) {
        ALTA.d = d; ALTA.fotos = {};
        if (esPdf) return;
        $('impMsg').textContent = 'Preparando las fotos de los productos…';
        return Proforma.fotos(ALTA.buf, d.items).then(function (fs) {
          return Promise.all(fs.map(function (x) {
            return achicar(new Blob([x.bytes]), 560).then(function (b) { ALTA.fotos[x.linea] = { blob: b, url: URL.createObjectURL(b) }; }).catch(function () {});
          }));
        }).catch(function () {});
      }).then(function () { formulario(); })
      .catch(function (e) { $('impMsg').textContent = e.message || String(e); });
  }
  function opciones(lista, buscado, nuevoNombre, conVacio) {
    var k = clave(buscado), hit = lista.filter(function (x) { return clave(x.nombre) === k; })[0];
    return (conVacio ? '<option value="">— sin trader —</option>' : '') + lista.map(function (x) {
      return '<option value="' + x.id + '"' + (hit && hit.id === x.id ? ' selected' : '') + '>' + esc(x.nombre) + '</option>'; }).join('') +
      (nuevoNombre ? '<option value="__nuevo"' + (!hit ? ' selected' : '') + '>Crear: ' + esc(nuevoNombre) + '</option>' : '');
  }
  function resumenProducto(items) {
    var vistos = [];
    items.forEach(function (i) { var t = i.detalle.split(',')[0].trim(); if (t && vistos.indexOf(t) < 0) vistos.push(t); });
    return vistos.slice(0, 5).join(', ') + (vistos.length > 5 ? '…' : '');
  }
  function campo(id, tit, val) { return '<div class="sub">' + tit + '</div><input id="' + id + '" value="' + esc(val || '') + '" style="width:100%">'; }
  function formulario() {
    var d = ALTA.d, ds = ALTA.desp[0] || {};
    var h = '<h2 class="vt">Revisá la proforma</h2>' +
      '<div class="ped-sub">' + esc(ALTA.nombre) + '</div>' +
      (ALTA.tipo === 'pdf' ? '<div class="ped-msg">⚠ Leído con IA: revisá bien cada dato y los productos antes de confirmar.</div>' : '') +
      ((d.advertencias || []).length ? '<div class="ped-msg">' + d.advertencias.map(esc).join('<br>') + '</div>' : '') +
      '<div class="ped-msg">' + d.items.length + ' productos · ' + fmt(d.unidades) + ' unidades · total ' + fmt(d.total_calculado) + ' USD' +
      (d.coincide_total === true ? ' ✔ coincide con el total del documento' :
       d.coincide_total === false ? ' ⚠ el documento dice ' + fmt(d.total_documento) + ': revisalo' : '') + '</div>' +
      '<div class="sub">Importador (comprador)</div><select id="impImp">' + opciones(ALTA.imp, d.comprador, d.comprador) + '</select>' +
      '<div class="sub">Proveedor (vendedor)</div><select id="impProv">' + opciones(ALTA.prov, d.vendedor, d.vendedor) + '</select>' +
      '<div class="sub">Trader (si hay)</div><select id="impTr">' + opciones(ALTA.tr, '', '', true) + '</select>' +
      campo('impProd', 'Producto', resumenProducto(d.items)) + campo('impPc', 'Puerto de carga', d.puerto_carga) +
      campo('impPd', 'Puerto de destino', d.puerto_destino) + campo('impPago', 'Forma de pago', d.pago) +
      campo('impInc', 'Incoterm', d.incoterm) + campo('impMon', 'Moneda', d.moneda || 'USD') +
      campo('impFec', 'Fecha de la proforma (AAAA-MM-DD)', d.fecha) + campo('impCom', 'Comentario', '') +
      '<div class="sub">Productos' + (Object.keys(ALTA.fotos || {}).length ? ' (' + Object.keys(ALTA.fotos).length + ' con foto)' : '') + '</div>' +
      tablaItems(d.items, d.moneda, { src: function (i) { return ALTA.fotos && ALTA.fotos[i.linea] ? ALTA.fotos[i.linea].url : ''; } }) +
      '<div class="sub">Mail de alta</div>' + vistaMail(ds, d) +
      '<div class="acciones" style="margin-top:14px"><button class="btn" id="impOk" onclick="IMP.confirmar(this)">Confirmar alta</button>' +
      '<button class="btn sec" onclick="IMP.nueva()">Cancelar</button></div><div class="ped-msg" id="impMsg"></div>';
    $('vImport').innerHTML = h;
  }
  function vistaMail(ds, d) {
    if (!ds.id) return '<div class="ped-sub">No hay despachante cargado.</div>';
    var v = { saludo: saludo(), proveedor: d.vendedor, codigo_interno: 'PED-…' };
    return '<div class="ped-sub"><b>Para:</b> ' + esc((ds.destinatarios || []).join(', ') || '—') + '</div>' +
      '<div class="ped-sub"><b>CC:</b> ' + esc((ds.copia || []).join(', ') || '—') + '</div>' +
      '<div class="ped-sub"><b>Asunto:</b> ' + esc(rellenar(ds.asunto_plantilla, v)) + '</div>' +
      '<div class="ped-sub" style="white-space:pre-wrap">' + esc(rellenar(ds.cuerpo_plantilla, v)) + '</div>' +
      '<div class="ped-sub"><b>Adjunto:</b> ' + (ALTA.tipo === 'pdf' ? 'la proforma en PDF' : 'proforma sin fotos + link a la original en Drive') + '</div>' +
      '<div class="ped-msg">' + (ds.envio_activo ? 'Al confirmar, el mail sale solo.' : 'El envío está desactivado: NO se manda ningún mail. Se puede enviar después desde la ficha.') + '</div>';
  }
  function confirmar(btn) {
    var d = ALTA.d, ds = ALTA.desp[0] || {}, msg = $('impMsg');
    var imp = $('impImp').value, prov = $('impProv').value;
    if (!$('impProd').value.trim()) { msg.textContent = 'Falta el producto'; return; }
    btn.disabled = true; msg.textContent = 'Subiendo la proforma…';
    var id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()),
        base = new Date().getFullYear() + '/' + id + '/', pOrig = base + 'proforma.xlsx', pLite = base + 'proforma-sin-fotos.xlsx';
    var subida = ALTA.tipo === 'pdf'
      ? (pOrig = pLite = ALTA.ruta, Promise.resolve())          // el PDF ya se subió al leerlo
      : Proforma.aliviar(ALTA.buf).then(function (lite) { return subir(pOrig, ALTA.buf).then(function () { return subir(pLite, lite); }); });
    subida
      .then(function () {
        var ls = Object.keys(ALTA.fotos || {}), hechas = 0, rutas = {};
        function una() {
          var l = ls.shift(); if (!l) return Promise.resolve();
          var r = base + 'fotos/' + l + '.jpg';
          return subir(r, ALTA.fotos[l].blob, 'image/jpeg').then(function () { rutas[l] = r; msg.textContent = 'Subiendo fotos (' + (++hechas) + ')…'; }).catch(function () {}).then(una);
        }
        return Promise.all([una(), una(), una(), una()]).then(function () { ALTA.rutas = rutas; });
      }).then(function () {
        msg.textContent = 'Creando el pedido y la operación…';
        return rest('rpc/alta_operacion', { metodo: 'POST', cuerpo: { p: {
          importador_id: imp === '__nuevo' ? '' : imp, importador_nuevo: imp === '__nuevo' ? d.comprador : '',
          proveedor_id: prov === '__nuevo' ? '' : prov, proveedor_nuevo: prov === '__nuevo' ? d.vendedor : '',
          trader_id: $('impTr').value, incoterm: $('impInc').value.trim(), moneda: $('impMon').value.trim(), producto: $('impProd').value.trim(), forma_pago: $('impPago').value.trim(),
          puerto_carga: $('impPc').value.trim(), puerto_destino: $('impPd').value.trim(), fecha_proforma: $('impFec').value.trim(),
          comentario: $('impCom').value.trim(), despachante_id: ds.id, proforma_path: pOrig, proforma_liviana_path: pLite,
          enviar_mail: !!ds.envio_activo, items: d.items.map(function (i) {
            return { linea: i.linea, codigo: i.codigo, detalle: i.detalle, cantidad: i.cantidad, precio_unit: i.precio_unit, foto_path: (ALTA.rutas || {})[i.linea] || '' }; }) } } });
      }).then(function (r) {
        rest('archivos_a_drive', { metodo: 'POST', cuerpo: { operacion_id: r.operacion_id, ruta: pOrig, tipo: 'proforma', mime: ALTA.tipo === 'pdf' ? 'application/pdf' : TIPO_XLSX, nombre: 'Proforma - ' + ALTA.nombre } }).catch(function () {});
        toast('Operación creada: ' + r.codigo_interno); abrir(); ficha(r.operacion_id); })
      .catch(function (e) { btn.disabled = false; msg.textContent = 'No se pudo crear: ' + (e.message || e); });
  }


  // ------------------------------------------------------------ actualizar productos con una factura (PDF o Excel)
  var AF = null;
  function afHoja(h) { $('hoja').innerHTML = h; }
  function actFactura(opId) {
    AF = { op: opId };
    afHoja('<h2 class="vt">Actualizar con factura</h2>' +
      '<div class="ped-sub">Subí la factura (Excel o PDF) de esta operación. Antes de cambiar nada te muestro qué productos se modifican, se agregan o se quitan, y vos confirmás.</div>' +
      '<input type="file" id="afArch" accept=".xlsx,.pdf" onchange="IMP.afLeer(this)" style="margin-top:12px">' +
      '<div class="ped-msg" id="afMsg"></div>' +
      '<div class="acciones" style="margin-top:12px"><button class="btn sec" onclick="IMP.ficha(\'' + opId + '\')">Volver</button></div>');
  }
  function afMsg(t) { var m = $('afMsg'); if (m) m.textContent = t; }
  function afLeer(inp) {
    var f = inp.files && inp.files[0]; if (!f) return;
    var esPdf = /\.pdf$/i.test(f.name), op = AF.op;
    afMsg('Leyendo la factura…');
    f.arrayBuffer().then(function (ab) {
      var buf = new Uint8Array(ab);
      AF.nombre = f.name; AF.tipo = esPdf ? 'pdf' : 'xlsx'; AF.buf = buf;
      AF.ruta = new Date().getFullYear() + '/' + op + '/factura-' + Date.now() + (esPdf ? '.pdf' : '.xlsx');
      if (!esPdf) return Proforma.leerProforma(buf);
      afMsg('Subiendo el PDF…');
      return subir(AF.ruta, buf, 'application/pdf').then(function () {
        afMsg('Leyendo el PDF con IA (puede tardar un minuto)…'); AF.subido = true;
        return acceso();
      }).then(function (tok) {
        return fetch(CONFIG.supabase_url + '/functions/v1/leer-proforma', { method: 'POST',
          headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: AF.ruta }) });
      }).then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'No pude leer el PDF'); return d; }); });
    }).then(function (d) {
      AF.d = d; AF.fotos = {};
      if (esPdf) return;
      afMsg('Preparando las fotos de los productos…');
      return Proforma.fotos(AF.buf, d.items).then(function (fs) {
        return Promise.all(fs.map(function (x) {
          return achicar(new Blob([x.bytes]), 560).then(function (b) { AF.fotos[x.linea] = { blob: b, url: URL.createObjectURL(b) }; }).catch(function () {});
        }));
      }).catch(function () {});
    }).then(function () { afComparar(); })
      .catch(function (e) { afMsg(e.message || String(e)); });
  }
  // empareja cada renglón de la factura con uno de la operación: primero por código, luego por descripción
  function afComparar() {
    var d = AF.d, viejos = (FI && FI.id === AF.op ? FI.items : []) || [], usados = {}, cambios = [], nuevos = [];
    var kc = function (x) { return clave(x.codigo || ''); }, kd = function (x) { return clave(x.detalle || ''); };
    d.items.forEach(function (n) {
      var m = null;
      if (kc(n)) m = viejos.filter(function (v) { return !usados[v.id] && kc(v) === kc(n); })[0];
      if (!m && kd(n)) m = viejos.filter(function (v) { return !usados[v.id] && kd(v) === kd(n); })[0];
      if (!m) { nuevos.push(n); return; }
      usados[m.id] = true;
      var igual = Number(m.cantidad) === Number(n.cantidad) && Number(m.precio_unit) === Number(n.precio_unit) && (m.detalle || '') === (n.detalle || '') && (m.codigo || '') === (n.codigo || '');
      cambios.push({ v: m, n: n, igual: igual });
    });
    var quitados = viejos.filter(function (v) { return !usados[v.id]; });
    AF.cambios = cambios; AF.nuevos = nuevos; AF.quitados = quitados;
    var tot = function (l, a, b) { return l.reduce(function (t, x) { return t + Number(x[a] || 0) * Number(x[b] || 0); }, 0); };
    var antes = tot(viejos, 'cantidad', 'precio_unit'), desp = tot(d.items, 'cantidad', 'precio_unit');
    var mod = cambios.filter(function (c) { return !c.igual; });
    var fl = function (c) { return '<div class="ped-sub" style="margin:2px 0">' + esc(c.n.codigo || c.v.codigo || '') + ' ' + esc(c.n.detalle || c.v.detalle) + '<br>' +
      (Number(c.v.cantidad) !== Number(c.n.cantidad) ? 'cantidad ' + fmt0(c.v.cantidad) + ' → <b>' + fmt0(c.n.cantidad) + '</b> ' : '') +
      (Number(c.v.precio_unit) !== Number(c.n.precio_unit) ? 'precio ' + fmt(c.v.precio_unit) + ' → <b>' + fmt(c.n.precio_unit) + '</b> ' : '') +
      ((c.v.detalle || '') !== (c.n.detalle || '') ? '· descripción distinta ' : '') + '</div>'; };
    var sec = function (tit, html) { return html ? '<div class="sub" style="margin-top:12px">' + tit + '</div>' + html : ''; };
    var h = '<h2 class="vt">Revisá los cambios</h2><div class="ped-sub">' + esc(AF.nombre) + '</div>' +
      (AF.tipo === 'pdf' ? '<div class="ped-msg">⚠ Leído con IA: revisá bien cada dato antes de confirmar.</div>' : '') +
      ((d.advertencias || []).length ? '<div class="ped-msg">' + d.advertencias.map(esc).join('<br>') + '</div>' : '') +
      '<div class="ped-msg">Total FOB: ' + fmt(antes) + ' → <b>' + fmt(desp) + '</b> ' + esc((FI && FI.pedido && FI.pedido.moneda) || 'USD') +
      (d.coincide_total === true ? ' ✔ coincide con el total de la factura' : d.coincide_total === false ? ' ⚠ la factura dice ' + fmt(d.total_documento) + ': revisalo' : '') + '</div>' +
      (FI && FI.fob_imponible != null ? '<div class="ped-msg">⚠ Esta operación tiene un FOB imponible cargado (' + fmt(FI.fob_imponible) + '): no se modifica, revisalo.</div>' : '') +
      '<div class="ped-sub">' + (AF.tipo === 'xlsx' ? Object.keys(AF.fotos || {}).length + ' fotos encontradas en el Excel (se cargan a los productos que no tienen foto y a los nuevos) · ' : 'El PDF no trae fotos · ') + mod.length + ' modificados · ' + nuevos.length + ' nuevos · ' + quitados.length + ' no están en la factura · ' + (cambios.length - mod.length) + ' sin cambios</div>' +
      sec('Modificados', mod.map(fl).join('')) +
      sec('Nuevos (se agregan)', nuevos.map(function (n) { return '<div class="ped-sub" style="margin:2px 0">' + esc(n.codigo || '') + ' ' + esc(n.detalle) + ' · ' + fmt0(n.cantidad) + ' × ' + fmt(n.precio_unit) + '</div>'; }).join('')) +
      sec('No están en la factura (tildados se quitan)', quitados.map(function (v, k) { return '<label class="ped-sub" style="display:flex;gap:8px;align-items:flex-start;margin:2px 0"><input type="checkbox" id="afq' + k + '" checked> <span>' + esc(v.codigo || '') + ' ' + esc(v.detalle) + ' · ' + fmt0(v.cantidad) + ' × ' + fmt(v.precio_unit) + '</span></label>'; }).join('')) +
      '<div class="acciones" style="margin-top:14px"><button class="btn" id="afOk" onclick="IMP.afAplicar(this)">Aplicar cambios</button>' +
      '<button class="btn sec" onclick="IMP.actFactura(\'' + AF.op + '\')">Cambiar archivo</button><button class="btn sec" onclick="IMP.ficha(\'' + AF.op + '\')">Cancelar</button></div><div class="ped-msg" id="afMsg"></div>';
    afHoja(h);
  }
  function afAplicar(btn) {
    var op = AF.op, ps = [], quit = AF.quitados.filter(function (v, k) { var c = $('afq' + k); return c && c.checked; });
    var mod = AF.cambios.filter(function (c) { return !c.igual; });
    var hayFotos = AF.tipo === 'xlsx' && AF.cambios.some(function (c) { return !c.v.foto_path && (AF.fotos || {})[c.n.linea]; });
    if (!mod.length && !AF.nuevos.length && !quit.length && !hayFotos) {
      // nada que cambiar en los productos: igual se guarda la factura y se ofrece mandarla al despachante
      btn.disabled = true; afMsg('Guardando la factura…');
      var af0 = AF;
      (af0.subido ? Promise.resolve() : subir(af0.ruta, af0.buf, af0.tipo === 'pdf' ? 'application/pdf' : undefined).catch(function () { af0.ruta = null; })).then(function () {
        if (af0.ruta) rest('archivos_a_drive', { metodo: 'POST', cuerpo: { operacion_id: op, ruta: af0.ruta, tipo: 'factura_proveedor', mime: af0.tipo === 'pdf' ? 'application/pdf' : TIPO_XLSX,
          nombre: new Date().toISOString().slice(0, 10) + ' - Factura - ' + af0.nombre } }).catch(function () {});
        toast('Los productos ya coincidían con la factura'); AF = null; afOfrecerMail(op, af0);
      });
      return;
    }
    if (quit.length && !confirm('Vas a BORRAR ' + quit.length + ' producto' + (quit.length > 1 ? 's' : '') + ' que no figuran en la factura. ¿Confirmás?')) return;
    btn.disabled = true; afMsg('Aplicando…');
    var antes = (FI.items || []).map(function (x) { return { id: x.id, linea: x.linea, codigo: x.codigo, detalle: x.detalle, cantidad: x.cantidad, precio_unit: x.precio_unit }; });
    var subida = AF.subido ? Promise.resolve() : subir(AF.ruta, AF.buf, AF.tipo === 'pdf' ? 'application/pdf' : undefined).catch(function () { AF.ruta = null; });
    var mx = 0, afCuenta = 0; (FI.items || []).forEach(function (x) { if (Number(x.linea) > mx) mx = Number(x.linea); });
    subida.then(function () {
      return quit.reduce(function (p, v) { return p.then(function () { return rest('operacion_items?id=eq.' + v.id, { metodo: 'DELETE' }); }); }, Promise.resolve());
    }).then(function () {
      return mod.reduce(function (p, c) { return p.then(function () {
        return rest('operacion_items?id=eq.' + c.v.id, { metodo: 'PATCH', cuerpo: { codigo: (c.n.codigo || '').trim() || null, detalle: (c.n.detalle || c.v.detalle || '').trim(), cantidad: Number(c.n.cantidad), precio_unit: Number(c.n.precio_unit) } }); }); }, Promise.resolve());
    }).then(function () {
      var base = new Date().getFullYear() + '/' + op + '/fotos/', stamp = Date.now();
      var subirFoto = function (n) {
        var f = (AF.fotos || {})[n.linea]; if (!f) return Promise.resolve('');
        var r = base + 'f' + stamp + '-' + n.linea + '.jpg';
        return subir(r, f.blob, 'image/jpeg').then(function () { return r; }).catch(function () { return ''; });
      };
      // fotos para los renglones que ya existían y no tienen
      var sinFoto = AF.cambios.filter(function (c) { return !c.v.foto_path; });
      return sinFoto.reduce(function (p, c) { return p.then(function () {
        return subirFoto(c.n).then(function (r) { if (r) { afCuenta++; return rest('operacion_items?id=eq.' + c.v.id, { metodo: 'PATCH', cuerpo: { foto_path: r } }); } }); }); }, Promise.resolve())
      .then(function () {
        return AF.nuevos.reduce(function (p, n) { return p.then(function () {
          return subirFoto(n).then(function (r) {
            if (r) afCuenta++;
            return rest('operacion_items', { metodo: 'POST', cuerpo: { operacion_id: op, linea: ++mx, codigo: (n.codigo || '').trim() || null, detalle: (n.detalle || '').trim(), cantidad: Number(n.cantidad), precio_unit: Number(n.precio_unit), foto_path: r || null } }); }); }); }, Promise.resolve());
      });
    }).then(function () {
      if (AF.ruta) rest('archivos_a_drive', { metodo: 'POST', cuerpo: { operacion_id: op, ruta: AF.ruta, tipo: 'factura_proveedor', mime: AF.tipo === 'pdf' ? 'application/pdf' : TIPO_XLSX,
        nombre: new Date().toISOString().slice(0, 10) + ' - Factura - ' + AF.nombre } }).catch(function () {});   // el Apps Script la copia a la carpeta de la op en Drive
      bitacora(op, 'productos actualizados desde factura', { archivo: AF.nombre, ruta: AF.ruta || null, modificados: mod.length, nuevos: AF.nuevos.length, quitados: quit.length, fotos: afCuenta, antes: antes });
      toast('Operación actualizada con la factura' + (afCuenta ? ' · ' + afCuenta + ' fotos cargadas' : '')); var af = AF; AF = null; abrir(); afOfrecerMail(op, af);
    }).catch(function (e) { btn.disabled = false; afMsg('No se pudo aplicar: ' + (e.message || e) + ' (puede haber quedado a medias: revisá la tabla de productos)'); });
  }

  // Opcional: después de actualizar con una factura, ofrecer mandarla al despachante (nunca se manda sola)
  var AFM = null;
  function afOfrecerMail(op, af) {
    var d = (FI && FI.id === op && FI.despachante) || null;
    if (!af || !af.ruta || !can('imp.productos')) { ficha(op); return; }
    var pintar = function (lista, fijo) {
      AFM = { op: op, ruta: af.ruta, nombre: new Date().toISOString().slice(0, 10) + ' - Factura - ' + af.nombre, elegir: !fijo };
      $('hoja').innerHTML = '<h2 class="vt">Factura cargada</h2>' +
        (fijo ? '<div class="ped-sub">La operación quedó actualizada. Si querés, le mando esta factura a <b>' + esc(fijo.nombre) + '</b> por mail. Es opcional.</div>' :
          '<div class="ped-sub">La operación quedó actualizada y no tiene despachante asignado. Si querés mandarle la factura por mail, elegí a quién; se lo asigno a la operación al enviar. Es opcional.</div>' +
          cb('afmDesp', lista.map(function (x) { return { v: x.id, t: x.nombre }; }), lista[0].id)) +
        '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.afMail(true)">Enviar al despachante</button><button class="btn sec" onclick="IMP.afMail(false)">No enviar</button></div>';
    };
    if (d) { if (d.envio_activo) pintar(null, d); else ficha(op); return; }
    rest('despachantes?envio_activo=eq.true&select=id,nombre&order=nombre').then(function (l) {
      if (!l || !l.length) { ficha(op); return; }
      pintar(l, null);
    }).catch(function () { ficha(op); });
  }
  function afMail(si) {
    var m = AFM; AFM = null; if (!m) return;
    if (!si) { ficha(m.op); return; }
    var dsp = m.elegir ? ($('afmDesp') || {}).value : '';
    if (m.elegir && !dsp) { AFM = m; toast('Elegí el despachante'); return; }
    var previo = m.elegir ? rest('operaciones?id=eq.' + m.op, { metodo: 'PATCH', cuerpo: { despachante_id: dsp } }) : Promise.resolve();
    previo.then(function () {
      return rest('mails_despachante', { metodo: 'POST', cuerpo: { operacion_id: m.op, ruta: m.ruta, nombre: m.nombre, solicitado_por: ses && ses.uid } });
    }).then(function () { bitacora(m.op, 'factura enviada al despachante (en cola)', { archivo: m.nombre, despachante_asignado: !!m.elegir }); toast('Listo: el mail sale en los próximos minutos'); ficha(m.op); })
      .catch(function (e) { toast(e.message || e); ficha(m.op); });
  }

  /** Elimina una operación (solo admin). La base guarda una copia en «operaciones_eliminadas». */
  function eliminar(id) {
    var o = (E.ops || []).filter(function (x) { return x.id === id; })[0] || {}, nom = o.op_numero ? 'OP ' + o.op_numero : ((o.pedido || {}).codigo_interno || 'esta operación');
    if (!confirm('¿Eliminar ' + nom + '? Se borran sus productos, pagos, costos y archivos asociados de la base. Esta acción no se puede deshacer desde la app.')) return;
    rest('rpc/eliminar_operacion', { metodo: 'POST', cuerpo: { p_op: id } })
      .then(function () { toast('Operación eliminada'); abrir(); })
      .catch(function (e) { toast(e.message || e); });
  }


  // ------------------------------------------------------------ solapa Pagos
  function pagos(id) { calculos(id, 'pagos'); }
  // ------------------------------------------------------------ Retiros: lo que se pide al despachante, los despachos de la operación y el cruce entre ambos
  var RT = null;
  function rtNorm(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim(); }
  function rtCuadra(a, b) {
    a = rtNorm(a); b = rtNorm(b); if (!a || !b) return false; if (a === b) return true;
    return (' ' + a + ' ').indexOf(' ' + b + ' ') >= 0 || (' ' + b + ' ').indexOf(' ' + a + ' ') >= 0;
  }
  function rtEtq(c) { var m = /\(([^)]+)\)\s*$/.exec(String(c || '')); return m ? m[1] : String(c || ''); }
  // productos de la operación agrupados por código (Style, código de producto); sin código, por detalle
  function rtGrupos(items) {
    var g = [], ix = {};
    (items || []).forEach(function (i) {
      var k = rtNorm(i.codigo) || ('D ' + rtNorm(i.detalle));
      if (!(k in ix)) { ix[k] = g.length; g.push({ k: k, cod: i.codigo || '', etq: i.codigo ? rtEtq(i.codigo) : String(i.detalle || '').trim(), ids: [], cant: 0, cols: [] }); }
      var x = g[ix[k]]; x.ids.push(i.id); x.cant += Number(i.cantidad || 0);
      if (i.codigo) String(i.detalle || '').split(',').forEach(function (c) { c = c.trim(); if (c && x.cols.indexOf(c) < 0) x.cols.push(c); });
    });
    // etq2: estilo con sus colores, para mostrar (etq, solo el estilo, se usa para comparar y guardar)
    g.forEach(function (x) { x.etq2 = x.cols.length ? x.etq + ' (' + x.cols.join(', ') + ')' : x.etq; });
    return g;
  }
  function rtPropone(gr, cod) {
    for (var i = 0; i < gr.length; i++) if (gr[i].cod && rtCuadra(gr[i].cod, cod)) return i;
    return gr.length === 1 ? 0 : -1;
  }
  function rtGrupoDe(gr, ids) {
    for (var i = 0; i < gr.length; i++) if (ids && ids.length && gr[i].ids.indexOf(ids[0]) >= 0) return i;
    return -1;
  }
  function rtSuma(arr, gr, campo) {
    var t = gr.map(function () { return 0; }), sin = 0;
    arr.forEach(function (x) { var g = rtGrupoDe(gr, x.linea_ids); if (g >= 0) t[g] += Number(x[campo || 'cantidad']); else sin += Number(x[campo || 'cantidad']); });
    return { por: t, sin: sin };
  }
  function retiros(id) {
    $('hoja').innerHTML = '<div class="vacio">Cargando…</div>';
    var o = FI;
    Promise.all([rest('despachos_operacion?operacion_id=eq.' + id + '&order=fecha,creado_en'),
      rest('v_despachos_mulc?operacion_ids=cs.{' + id + '}&select=numero,fecha_oficializacion,importe_fob,saldo&order=fecha_oficializacion').catch(function () { return []; }),
      rest('despacho_items?operacion_id=eq.' + id + '&order=despacho_numero,item').catch(function () { return []; }),
      rest('obligaciones?operacion_id=eq.' + id + '&anulada=is.false&select=concepto,monto,credito_fiscal'),
      rest('retiros?operacion_id=eq.' + id + '&order=numero&select=*,items:retiro_items(*)').catch(function () { return []; }),
      rest('mails_despachante?tipo=eq.retiro&operacion_id=eq.' + id + '&select=id,retiro_id,enviado_en,error').catch(function () { return []; }),
      rest('documentos?operacion_id=eq.' + id + '&drive_file_id=not.is.null&select=id,nombre').catch(function () { return []; }),
      o.despachante_id ? rest('despachantes?id=eq.' + o.despachante_id + '&select=id,nombre,envio_activo').catch(function () { return []; }) : Promise.resolve([]),
      rest('despacho_lecturas_auto?operacion_id=eq.' + id + '&select=despacho_numero,estado,detalle').catch(function () { return []; })])
      .then(function (r) { RT = { id: id, o: o, desp: r[0] || [], mulc: r[1] || [], it: r[2] || [], obl: r[3] || [], ret: (r[4] || []).filter(function (x) { return !x.anulado_en; }), anul: (r[4] || []).filter(function (x) { return x.anulado_en; }), mails: r[5] || [], docs: r[6] || [], dsp: (r[7] || [])[0] || null, lec: r[8] || [], rev: null, nr: null }; rtPintar(); })
      .catch(function (e) { $('hoja').innerHTML = '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }
  function rtPintar() {
    var R = RT, o = R.o, p = o.pedido || {}, id = R.id, gr = R.gr = rtGrupos(o.items);
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;min-width:0;overflow-wrap:anywhere';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px;display:flex;align-items:center;gap:6px';
    var fila = function (k, v) { return '<div style="display:flex;justify-content:space-between;gap:10px;padding:2px 0;font-size:13px"><span style="color:var(--text-secondary,#5b6b80)">' + k + '</span><span style="font-weight:600;text-align:right">' + v + '</span></div>'; };
    var h = '<h2 style="display:flex;align-items:center;gap:8px">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc(p.codigo_interno)) + ' · retiros' + CRUZ + '</h2>' + pestanas(id, 'ret');
    if (R.nr) { $('hoja').innerHTML = h + rtNrHtml(rec, tit); return; }
    if (R.rev) { $('hoja').innerHTML = h + rtRevHtml(rec, tit); return; }
    var totUn = 0, fobOp = 0; (o.items || []).forEach(function (i) { totUn += Number(i.cantidad || 0); fobOp += Number(i.cantidad || 0) * Number(i.precio_unit || 0); });
    var base = o.fob_imponible != null ? Number(o.fob_imponible) : fobOp, baseTxt = o.fob_imponible != null ? 'FOB imponible' : 'FOB de la operación';
    var nums = [];
    R.desp.forEach(function (d) { if (nums.indexOf(d.numero) < 0) nums.push(d.numero); });
    R.mulc.forEach(function (d) { if (nums.indexOf(d.numero) < 0) nums.push(d.numero); });
    R.it.forEach(function (d) { if (nums.indexOf(d.despacho_numero) < 0) nums.push(d.despacho_numero); });
    var fobNac = 0, tribNac = 0;
    nums.forEach(function (n) {
      var d = R.desp.filter(function (x) { return x.numero === n; })[0], m = R.mulc.filter(function (x) { return x.numero === n; })[0];
      fobNac += Number(d ? d.fob_usd : (m ? m.importe_fob : 0) || 0); if (d) tribNac += Number(d.total_usd || 0);
    });
    var sn = rtSuma(R.it, gr), nacG = sn.por, unNac = nacG.reduce(function (a, b) { return a + b; }, 0);
    var todosIt = []; R.ret.forEach(function (r) { (r.items || []).forEach(function (x) { todosIt.push(x); }); });
    var pdG = rtSuma(todosIt, gr).por, sinPedir = 0; gr.forEach(function (g, i) { sinPedir += Math.max(0, g.cant - pdG[i]); });
    var debe = 0; R.obl.forEach(function (x) { if (x.concepto === 'Impuestos') debe += Number(x.monto || 0) + Number(x.credito_fiscal || 0); });
    var hay = R.it.length > 0, pct = hay ? (totUn > 0 ? unNac / totUn : 0) : (base > 0 ? fobNac / base : 0); pct = Math.max(0, Math.min(1, pct));
    h += '<div style="' + rec + '"><div style="' + tit + '">Pendiente de nacionalizar</div>' +
      '<div style="height:8px;background:var(--line,#d5deea);border-radius:4px;overflow:hidden;margin-bottom:6px"><div style="width:' + Math.round(pct * 100) + '%;height:100%;background:#5b7fa8"></div></div>' +
      '<div class="ped-sub" style="margin:0 0 8px">Nacionalizado ' + Math.round(pct * 100) + ' %' + (hay ? ' (' + fmt0(unNac) + ' de ' + fmt0(totUn) + ' u)' : ' del ' + baseTxt.toLowerCase() + ' · faltan las unidades de los despachos') + '</div>' +
      (hay ? fila('Prendas pendientes', fmt0(Math.max(0, totUn - unNac)) + ' u') : '') +
      fila('FOB pendiente (' + baseTxt.toLowerCase() + ')', 'USD ' + fmt(Math.max(0, base - fobNac))) +
      (debe > 0 ? fila('Tributos pendientes (estimado)', 'USD ' + fmt(Math.max(0, debe - tribNac))) : fila('Tributos pendientes', '–')) +
      fila('Sin pedir al despachante', fmt0(sinPedir) + ' u') + '</div>';
    if (gr.length) {
      h += '<div style="' + rec + '"><div style="' + tit + '">Por producto</div><div style="display:grid;grid-template-columns:minmax(0,1fr) 54px 54px 54px 54px;gap:4px;font-size:11px;color:var(--text-secondary,#5b6b80)"><span></span><span style="text-align:right">Op</span><span style="text-align:right">Pedido</span><span style="text-align:right">Nacion.</span><span style="text-align:right">Pend.</span></div>';
      gr.forEach(function (g, i) {
        var pe = Math.max(0, g.cant - nacG[i]);
        h += '<div style="display:grid;grid-template-columns:minmax(0,1fr) 54px 54px 54px 54px;gap:4px;padding:6px 0;border-top:1px solid var(--line,#d5deea);font-size:13px;font-variant-numeric:tabular-nums"><span>' + esc(g.etq2) + '</span><span style="text-align:right">' + fmt0(g.cant) + '</span><span style="text-align:right">' + fmt0(pdG[i]) + '</span><span style="text-align:right">' + fmt0(nacG[i]) + '</span><span style="text-align:right;font-weight:700;' + (pe > 0.01 ? '' : 'color:var(--ok,#2e9d5b)') + '">' + fmt0(pe) + '</span></div>';
      });
      if (sn.sin) h += '<div class="ped-sub" style="margin:6px 0 0;color:var(--bad,#c0392b)">' + fmt0(sn.sin) + ' u de despachos sin asignar a un producto</div>';
      h += '</div>';
    }
    // retiros solicitados
    h += '<div style="' + rec + '"><div style="' + tit + '">Retiros solicitados' + (can('imp.despachos') && gr.length ? '<button class="chip" style="padding:1px 8px;font-size:13px;text-transform:none;margin-left:auto" onclick="IMP.retNuevo()">Nuevo retiro</button>' : '') + '</div>';
    if (!R.ret.length && !(R.anul || []).length) h += '<div class="ped-sub" style="margin:0">Todavía no pediste ningún retiro al despachante.</div>';
    R.ret.forEach(function (r, k) {
      var ml = R.mails.filter(function (m) { return m.retiro_id === r.id; })[0];
      var env = ml ? (ml.enviado_en ? 'enviado' + (R.dsp ? ' a ' + esc(R.dsp.nombre) : '') + ' el ' + esc(fecha(String(ml.enviado_en).slice(0, 10))) : ml.error ? '<span style="color:var(--bad,#c0392b)">el mail falló: ' + esc(ml.error) + '</span>' : 'mail en cola (sale en unos minutos)') : '';
      h += '<div style="' + (k ? 'border-top:1px solid var(--line,#d5deea);margin-top:8px;padding-top:8px' : '') + '"><div style="font-weight:700;font-size:14px">Retiro ' + r.numero + ' · ' + esc(fecha(r.fecha)) + '</div><div class="ped-sub" style="margin:0 0 4px">' + env + '</div>';
      var ped = rtSuma(r.items || [], gr).por, pedTot = ped.reduce(function (a, b) { return a + b; }, 0);
      if (!r.despacho_numero) {
        h += '<div style="font-size:12px;margin-bottom:2px"><b style="color:var(--bad,#c0392b)">Esperando el despacho</b></div><div class="ped-sub" style="margin:0;font-size:12px">' +
          gr.map(function (g, i) { return ped[i] ? esc(g.etq2) + ': ' + fmt0(ped[i]) + ' u' : ''; }).filter(Boolean).join(' · ') + ' · total ' + fmt0(pedTot) + ' u</div>';
      } else {
        var des = rtSuma(R.it.filter(function (x) { return x.despacho_numero === r.despacho_numero; }), gr), okk = true, filas = '';
        gr.forEach(function (g, i) {
          if (!ped[i] && !des.por[i]) return; var df = des.por[i] - ped[i]; if (Math.abs(df) > 0.01) okk = false;
          filas += '<div style="display:grid;grid-template-columns:minmax(0,1fr) 58px 58px 58px;gap:4px;padding:4px 0;border-top:1px solid var(--line,#d5deea);font-size:12px;font-variant-numeric:tabular-nums"><span>' + esc(g.etq2) + '</span><span style="text-align:right">' + fmt0(ped[i]) + '</span><span style="text-align:right">' + fmt0(des.por[i]) + '</span><span style="text-align:right;font-weight:700;color:' + (Math.abs(df) > 0.01 ? 'var(--bad,#c0392b)' : 'var(--ok,#2e9d5b)') + '">' + (df > 0 ? '+' : '') + fmt0(df) + '</span></div>';
        });
        if (des.sin) { okk = false; filas += '<div style="padding:4px 0;border-top:1px solid var(--line,#d5deea);font-size:12px;color:var(--bad,#c0392b)">Sin asignar: ' + fmt0(des.sin) + ' u</div>'; }
        h += '<div style="font-size:12px;margin-bottom:4px"><b style="color:' + (okk ? 'var(--ok,#2e9d5b)' : 'var(--bad,#c0392b)') + '">' + (okk ? 'Conforme' : 'Con diferencias') + '</b> · despacho ' + esc(r.despacho_numero) + '</div>' +
          '<div style="display:grid;grid-template-columns:minmax(0,1fr) 58px 58px 58px;gap:4px;font-size:11px;color:var(--text-secondary,#5b6b80)"><span>Producto</span><span style="text-align:right">Pedido</span><span style="text-align:right">Despach.</span><span style="text-align:right">Dif.</span></div>' + filas;
      }
      h += '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">' + (r.pdf_path ? '<button class="chip" style="padding:3px 10px;font-size:13px;text-transform:none" onclick="IMP.retVerPdf(\'' + r.id + '\')">Ver PDF enviado</button>' : '') +
        (can('imp.despachos') && !r.despacho_numero ? '<button class="chip" style="padding:3px 10px;font-size:13px;text-transform:none;color:var(--bad,#c0392b)" onclick="IMP.retAnular(\'' + r.id + '\')">🗑 Anular retiro</button>' : '') + '</div>';
      h += '</div>';
    });
    (R.anul || []).forEach(function (r, k) {
      var u = 0; (r.items || []).forEach(function (x) { u += Number(x.cantidad || 0); });
      h += '<div style="border-top:1px solid var(--line,#d5deea);margin-top:8px;padding-top:8px;opacity:.65"><div style="font-weight:700;font-size:14px;text-decoration:line-through">Retiro ' + r.numero + ' · ' + esc(fecha(r.fecha)) + '</div>' +
        '<div class="ped-sub" style="margin:0"><b style="color:var(--bad,#c0392b)">Anulado</b> el ' + esc(fecha(String(r.anulado_en).slice(0, 10))) + ' · ' + fmt0(u) + ' u' + (r.pdf_path ? ' · <a href="#" onclick="IMP.retVerPdf(\'' + r.id + '\');return false">ver PDF</a>' : '') + '</div></div>';
    });
    h += '</div>';
    h += '<div style="' + rec + '"><div style="' + tit + '">Despachos' + (can('imp.despachos') ? '<button class="chip" style="padding:1px 8px;font-size:13px;text-transform:none;margin-left:auto" onclick="IMP.retPdf(\'\')">Leer PDF</button>' : '') + '</div>';
    if (!nums.length) h += '<div class="ped-sub" style="margin:0">Todavía no hay despachos.</div>';
    nums.forEach(function (n, k) {
      var d = R.desp.filter(function (x) { return x.numero === n; })[0], m = R.mulc.filter(function (x) { return x.numero === n; })[0], its = R.it.filter(function (x) { return x.despacho_numero === n; });
      var f = d && d.fecha ? d.fecha : (m && m.fecha_oficializacion), rl = R.ret.filter(function (x) { return x.despacho_numero === n; })[0];
      h += '<div style="' + (k ? 'border-top:1px solid var(--line,#d5deea);margin-top:8px;padding-top:8px' : '') + '"><div style="font-weight:700;font-size:14px">' + esc(n) + '</div>' +
        '<div class="ped-sub" style="margin:0 0 4px">' + (f ? esc(fecha(f)) : 'sin fecha') + (d && d.canal ? ' · canal ' + esc(d.canal) : '') + (d && d.bultos ? ' · ' + d.bultos + ' bultos' : '') + (d && d.cotizacion ? ' · cotiz. ' + fmt(d.cotizacion) : '') + (rl ? ' · retiro ' + rl.numero : '') + '</div>' +
        fila('FOB' + (d && (d.flete_usd != null || d.seguro_usd != null) ? ' / flete / seguro' : ''), d ? fmt(d.fob_usd) + (d.flete_usd != null || d.seguro_usd != null ? ' / ' + fmt(d.flete_usd) + ' / ' + fmt(d.seguro_usd) : '') : (m ? fmt(m.importe_fob) : '–')) +
        (d && d.valor_aduana_usd != null ? fila('Valor en aduana', 'USD ' + fmt(d.valor_aduana_usd)) : '') + (d ? fila('Tributos', 'USD ' + fmt(d.total_usd)) : '') + (m ? fila('Saldo MULC', 'USD ' + fmt(m.saldo)) : '');
      var la = (R.lec || []).filter(function (x) { return x.despacho_numero === n; })[0];
      if (la && its.length && la.estado === 'guardado') h += '<div class="ped-sub" style="margin:4px 0 0;font-size:12px">🤖 Leído automáticamente del mail · ' + esc(la.detalle || '') + '</div>';
      else if (la && !its.length && la.estado !== 'guardado') h += '<div class="ped-sub" style="margin:4px 0 0;font-size:12px;color:var(--bad,#c0392b)">' + (la.estado === 'revisar' ? 'La lectura automática necesita tu revisión: ' : 'La lectura automática falló: ') + esc(la.detalle || '') + ' · tocá "Leer del mail"</div>';
      if (its.length) {
        var sx = rtSuma(its, gr);
        h += '<div class="ped-sub" style="margin:4px 0 0;font-size:12px">' + gr.map(function (g, i) { return sx.por[i] ? esc(g.etq2) + ': ' + fmt0(sx.por[i]) + ' u' : ''; }).filter(Boolean).join(' · ') + (sx.sin ? ' · sin asignar: ' + fmt0(sx.sin) + ' u' : '') + '</div>';
      }
      if (can('imp.despachos')) {
        var dc = rtDoc(n);
        h += '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">' + (dc ? '<button class="chip" style="padding:3px 10px;font-size:13px;text-transform:none" onclick="IMP.retDrive(\'' + esc(n) + '\')">' + (its.length ? 'Releer del mail' : 'Leer del mail') + '</button>' : '') +
          '<button class="chip" style="padding:3px 10px;font-size:13px;text-transform:none" onclick="IMP.retPdf(\'' + esc(n) + '\')">' + (its.length ? 'Releer PDF' : 'Cargar PDF') + '</button></div>';
      }
      h += '</div>';
    });
    h += '</div>';
    $('hoja').innerHTML = h;
  }
  // PDF del despacho guardado en la carpeta de la operación (llegó por mail del despachante): el que se llama "<número> - I.pdf", o el primero que lleve el número
  function rtDoc(num) {
    var l = (RT.docs || []).filter(function (d) { return /\.pdf$/i.test(d.nombre || '') && String(d.nombre).toUpperCase().indexOf(String(num).toUpperCase()) >= 0; });
    return l.filter(function (d) { return /\s-\s*I\.pdf$/i.test(d.nombre); })[0] || l[0] || null;
  }
  function retDrive(num) {
    var dc = rtDoc(num); if (!dc) { toast('No encuentro el PDF de ese despacho en los archivos de la operación'); return; }
    toast('Trayendo el PDF del despacho…');
    acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/drive-descargar', { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ tabla: 'documentos', id: dc.id }) });
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'No pude traer el PDF'); });
      return r.blob();
    }).then(function (b) { retLeer(b, num); }).catch(function (e) { toast(e.message || e); });
  }
  function retPdf(num) {
    var i = document.createElement('input'); i.type = 'file'; i.accept = 'application/pdf,.pdf';
    i.onchange = function () { var f = i.files && i.files[0]; if (f) retLeer(f, num); };
    i.click();
  }
  function retLeer(f, num) {
    if (f.size > 20 * 1024 * 1024) { toast('El PDF supera 20 MB'); return; }
    var ruta = 'despachos/' + RT.id + '/' + Date.now() + '.pdf';
    toast('Subiendo el PDF…');
    f.arrayBuffer().then(function (b) { return subir(ruta, new Uint8Array(b), 'application/pdf'); })
      .then(function () { toast('Leyendo el despacho con IA (puede tardar un minuto)…'); return acceso(); })
      .then(function (tok) {
        return fetch(CONFIG.supabase_url + '/functions/v1/leer-despacho', { method: 'POST',
          headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: ruta }) });
      })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'No pude leer el PDF'); return d; }); })
      .then(function (d) {
        var n = num || d.numero;
        if (num && d.numero && d.numero.slice(-9) !== String(num).slice(-9) && !confirm('El PDF es del despacho ' + d.numero + ' y estás cargando el ' + num + '. ¿Seguir igual?')) return;
        if (!n) { toast('No pude leer el número del despacho'); return; }
        var gr = RT.gr || rtGrupos(RT.o.items);
        var ya = RT.ret.filter(function (r) { return r.despacho_numero === n; })[0] || RT.ret.filter(function (r) { return !r.despacho_numero; })[0];
        RT.rev = { num: n, adv: d.advertencias || [], ret: ya ? ya.id : '', items: d.items.map(function (x) { x.g = rtPropone(gr, x.codigo); return x; }) };
        rtPintar();
      }).catch(function (e) { toast(e.message || e); });
  }
  function rtRevHtml(rec, tit) {
    var v = RT.rev, gr = RT.gr, chip = function (on) { return 'border:1px solid ' + (on ? '#1E3A5F' : 'var(--line,#d5deea)') + ';background:' + (on ? '#1E3A5F' : 'transparent') + ';color:' + (on ? '#fff' : 'inherit') + ';border-radius:14px;padding:3px 10px;font-size:12px;cursor:pointer;margin:2px 4px 2px 0'; };
    var h = '<div style="' + rec + '"><div style="' + tit + '">Revisar lectura · despacho ' + esc(v.num) + '</div><div class="ped-sub" style="margin:0">Confirmá a qué producto de la operación corresponde cada ítem del despacho.</div></div>';
    v.items.forEach(function (x, i) {
      h += '<div style="' + rec + '"><div style="font-weight:700;font-size:14px">Ítem ' + x.item + ' · ' + fmt0(x.cantidad) + ' u</div>' +
        '<div class="ped-sub" style="margin:0 0 6px">' + esc(x.posicion) + (x.codigo ? ' · código ' + esc(x.codigo) : ' · sin código') + (x.fob_usd != null ? ' · FOB ' + fmt(x.fob_usd) : '') + '</div><div>' +
        gr.map(function (g, k) { return '<button style="' + chip(x.g === k) + '" onclick="IMP.retAsig(' + i + ',' + k + ')">' + esc(g.etq2) + '</button>'; }).join('') +
        '<button style="' + chip(x.g < 0) + '" onclick="IMP.retAsig(' + i + ',-1)">Sin asignar</button></div></div>';
    });
    var tot = gr.map(function () { return 0; }), sin = 0; v.items.forEach(function (x) { if (x.g >= 0) tot[x.g] += Number(x.cantidad); else sin += Number(x.cantidad); });
    h += '<div style="' + rec + '"><div style="' + tit + '">Unidades de este despacho</div>' + gr.map(function (g, k) { return '<div style="display:flex;justify-content:space-between;font-size:13px;padding:2px 0"><span>' + esc(g.etq2) + '</span><span style="font-weight:600">' + fmt0(tot[k]) + ' u</span></div>'; }).join('') +
      (sin ? '<div style="display:flex;justify-content:space-between;font-size:13px;padding:2px 0;color:var(--bad,#c0392b)"><span>Sin asignar</span><span style="font-weight:600">' + fmt0(sin) + ' u</span></div>' : '') + '</div>';
    if (RT.ret.length) {
      h += '<div style="' + rec + '"><div style="' + tit + '">Retiro al que corresponde</div>' + RT.ret.map(function (r) {
        return '<button style="' + chip(v.ret === r.id) + '" onclick="IMP.retVincular(\'' + r.id + '\')">Retiro ' + r.numero + '</button>'; }).join('') +
        '<button style="' + chip(!v.ret) + '" onclick="IMP.retVincular(\'\')">Ninguno</button></div>';
    }
    h += (v.adv.length ? '<div class="ped-sub" style="color:var(--bad,#c0392b)">' + v.adv.map(esc).join('<br>') + '</div>' : '') +
      '<div class="acciones" style="margin-top:12px"><button class="btn" onclick="IMP.retGuardar()">Guardar</button><button class="btn sec" onclick="IMP.retCancelar()">Cancelar</button></div>';
    return h;
  }
  function retAsig(i, g) { RT.rev.items[i].g = g; rtPintar(); }
  function retVincular(id) { RT.rev.ret = id; rtPintar(); }
  function retCancelar() { RT.rev = null; RT.nr = null; rtPintar(); }
  function retGuardar() {
    var v = RT.rev, op = RT.id, uid = ses && ses.uid, gr = RT.gr;
    var rows = v.items.map(function (x) { return { operacion_id: op, despacho_numero: v.num, item: x.item, posicion: x.posicion, codigo: x.codigo, descripcion: x.descripcion, cantidad: x.cantidad, fob_usd: x.fob_usd, linea_ids: x.g >= 0 ? gr[x.g].ids : [], creado_por: uid }; });
    rest('despacho_items?operacion_id=eq.' + op + '&despacho_numero=eq.' + encodeURIComponent(v.num), { metodo: 'DELETE' })
      .then(function () { return rest('despacho_items', { metodo: 'POST', cuerpo: rows }); })
      .then(function () { return rest('retiros?operacion_id=eq.' + op + '&despacho_numero=eq.' + encodeURIComponent(v.num), { metodo: 'PATCH', cuerpo: { despacho_numero: null } }); })
      .then(function () { return v.ret ? rest('retiros?id=eq.' + v.ret, { metodo: 'PATCH', cuerpo: { despacho_numero: v.num } }) : null; })
      .then(function () { bitacora(op, 'retiros: unidades del despacho cargadas', { despacho: v.num, items: rows.length, retiro: v.ret || null }); toast('Unidades guardadas'); retiros(op); })
      .catch(function (e) { toast(e.message || e); });
  }
  function retAnular(id) {
    var r = RT.ret.filter(function (x) { return x.id === id; })[0]; if (!r) return;
    var ml = RT.mails.filter(function (m) { return m.retiro_id === id; })[0], enviado = ml && ml.enviado_en;
    var u = 0; (r.items || []).forEach(function (x) { u += Number(x.cantidad || 0); });
    if (!confirm('¿Anular el retiro ' + r.numero + ' (' + fmt0(u) + ' unidades)?\n\n' + (enviado ? 'El mail ya salió hacia ' + (RT.dsp ? RT.dsp.nombre : 'el despachante') + ': esto NO les avisa, tenés que avisarles vos.' : 'El mail todavía no salió: se cancela y no se envía.') + '\nLas unidades vuelven a quedar sin pedir.')) return;
    rest('rpc/anular_retiro', { metodo: 'POST', cuerpo: { p_id: id } })
      .then(function (x) { bitacora(RT.id, 'retiro anulado', { numero: r.numero, unidades: u, mail_enviado: !!(x && x.mail_enviado) }); toast('Retiro ' + r.numero + ' anulado' + (x && x.mail_enviado ? ' · avisale al despachante' : '')); retiros(RT.id); })
      .catch(function (e) { toast(e.message || e); });
  }
  function retVerPdf(id) {
    var r = RT.ret.concat(RT.anul || []).filter(function (x) { return x.id === id; })[0]; if (!r || !r.pdf_path) return;
    toast('Abriendo…');
    firmar([r.pdf_path]).then(function (m) {
      var u = m[r.pdf_path]; if (!u) { toast('No pude abrir el PDF'); return; }
      var v = document.createElement('div');
      v.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:99;display:flex;align-items:center;justify-content:center;padding:12px';
      v.innerHTML = '<a href="' + u + '" target="_blank" rel="noopener" class="btn" style="text-decoration:none">Abrir PDF</a>';
      v.onclick = function () { document.body.removeChild(v); };
      document.body.appendChild(v);
    });
  }
  // ---- nuevo retiro: se elige cuánto se retira de cada producto, se genera el PDF y sale por mail al despachante
  function rtSinPedir() {
    var todos = []; RT.ret.forEach(function (r) { (r.items || []).forEach(function (x) { todos.push(x); }); });
    var pd = rtSuma(todos, RT.gr).por; return RT.gr.map(function (g, i) { return Math.max(0, g.cant - pd[i]); });
  }
  function rtProxNum() { var t = RT.ret.concat(RT.anul || []); return t.length ? Math.max.apply(null, t.map(function (r) { return r.numero; })) + 1 : 1; }
  function retNuevo() {
    if (!RT.dsp || !RT.dsp.envio_activo) { toast('La operación no tiene despachante con envío de mails activo'); return; }
    var sp = rtSinPedir(); if (!sp.some(function (x) { return x > 0; })) { toast('Ya pediste todas las unidades de la operación'); return; }
    RT.nr = { sp: sp, v: sp.map(function () { return ''; }) }; rtPintar();
  }
  function rtNrHtml(rec, tit) {
    var nr = RT.nr, gr = RT.gr, n = rtProxNum();
    var h = '<div style="' + rec + '"><div style="' + tit + '">Nuevo retiro n.º ' + n + '</div><div style="display:grid;grid-template-columns:minmax(0,1fr) 62px 84px;gap:6px;font-size:12px;color:var(--text-secondary,#5b6b80);margin-bottom:4px"><span>Producto</span><span style="text-align:right">Sin pedir</span><span style="text-align:right">A retirar</span></div>';
    gr.forEach(function (g, i) {
      h += '<div style="display:grid;grid-template-columns:minmax(0,1fr) 62px 84px;gap:6px;align-items:center;padding:4px 0;border-top:1px solid var(--line,#d5deea)"><span>' + esc(g.etq2) + '</span><span style="text-align:right">' + fmt0(nr.sp[i]) + '</span>' +
        (nr.sp[i] > 0 ? '<input id="rtNr' + i + '" type="text" inputmode="numeric" value="' + esc(nr.v[i]) + '" placeholder="0" style="text-align:right;width:84px;box-sizing:border-box" oninput="IMP.retNrTot()">' : '<span style="text-align:right;color:var(--text-secondary,#5b6b80)">–</span>') + '</div>';
    });
    h += '<div style="display:flex;justify-content:space-between;padding:8px 0 2px;border-top:1px solid var(--line,#d5deea);margin-top:4px"><span style="color:var(--text-secondary,#5b6b80)">Total a retirar</span><b id="rtNrTot">0 u</b></div>' +
      '<div class="ped-sub" style="margin:6px 0 0">Se genera un PDF y se envía por mail a ' + esc(RT.dsp ? RT.dsp.nombre : '') + ' (despachante de la operación).</div></div>' +
      '<div class="acciones" style="margin-top:12px"><button class="btn" onclick="IMP.retNrOk()">Confirmar y enviar</button><button class="btn sec" onclick="IMP.retCancelar()">Cancelar</button></div>';
    return h;
  }
  function rtNrLee() {
    var nr = RT.nr, tot = 0, vals = nr.sp.map(function (sp, i) { var e = $('rtNr' + i); var t = e ? String(e.value || '').replace(/\./g, '').replace(',', '.').trim() : ''; var n = t === '' ? 0 : Number(t); nr.v[i] = e ? e.value : ''; tot += isNaN(n) ? 0 : n; return n; });
    return { vals: vals, tot: tot };
  }
  function retNrTot() { var l = rtNrLee(), e = $('rtNrTot'); if (e) e.textContent = fmt0(l.tot) + ' u'; }
  function retNrOk() {
    var l = rtNrLee(), nr = RT.nr, gr = RT.gr, o = RT.o, op = RT.id, uid = ses && ses.uid, mal = '';
    l.vals.forEach(function (v, i) { if (isNaN(v) || v < 0 || Math.floor(v) !== v) mal = 'Las unidades tienen que ser números enteros'; else if (v > nr.sp[i] + 0.001) mal = 'De ' + gr[i].etq + ' solo quedan ' + fmt0(nr.sp[i]) + ' sin pedir'; });
    if (!mal && !(l.tot > 0)) mal = 'Cargá las unidades de al menos un producto';
    if (mal) { toast(mal); return; }
    var n = rtProxNum();
    var lineas = []; l.vals.forEach(function (v, i) { if (v > 0) lineas.push({ g: gr[i], c: v }); });
    if (!confirm('¿Enviar el retiro ' + n + ' (' + fmt0(l.tot) + ' unidades) a ' + (RT.dsp ? RT.dsp.nombre : 'el despachante') + '? El mail sale solo.')) return;
    var p = o.pedido || {}, ref = (o.op_numero ? 'OP ' + o.op_numero : (p.codigo_interno || 'operación')), prov = (p.proveedor || {}).nombre || '';
    toast('Generando el PDF…');
    var rid, mailOk = false;
    rest('retiros', { metodo: 'POST', devolver: true, cuerpo: { operacion_id: op, numero: n, creado_por: uid } })
      .then(function (r) { rid = r[0].id; return rest('retiro_items', { metodo: 'POST', cuerpo: lineas.map(function (x) { return { retiro_id: rid, etiqueta: x.g.etq, codigo: x.g.cod || null, linea_ids: x.g.ids, cantidad: x.c }; }) }); })
      .then(function () { return cargarModulo('pdf'); })
      .then(function () {
        var d = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' }), W = 595, M = 40, y = 50;
        function t(x, yy, tx, b, sz, col, op2) { d.setFont('helvetica', b ? 'bold' : 'normal'); d.setFontSize(sz || 10); d.setTextColor(col || 20, col ? col : 20, col ? col : 20); d.text(String(tx), x, yy, op2 || {}); }
        t(M, y, 'RETIRO N.º ' + n + ' · ' + ref, true, 16); y += 8; d.setDrawColor(30, 58, 95); d.setLineWidth(1.2); d.line(M, y, W - M, y); y += 20;
        [['Operación', ref], ['Producto', p.producto], ['Proveedor', String(prov).toUpperCase()], ['Importadora', (p.importador || {}).nombre], ['Despachante', RT.dsp && RT.dsp.nombre], ['Fecha', fecha(new Date().toISOString().slice(0, 10))]].forEach(function (q) {
          if (!q[1]) return; t(M, y, q[0] + ':', true, 10, 90); t(M + 100, y, q[1], false, 10); y += 15;
        });
        y += 10; t(M, y, 'UNIDADES A RETIRAR', true, 11, 60); y += 6; d.setDrawColor(200, 208, 220); d.setLineWidth(0.5); d.line(M, y, W - M, y); y += 16;
        t(M, y, 'Producto', true, 9.5, 90); t(M + 280, y, 'Código', true, 9.5, 90); t(W - M, y, 'Unidades', true, 9.5, 90, { align: 'right' }); y += 6; d.line(M, y, W - M, y); y += 15;
        lineas.forEach(function (x) { d.setFont('helvetica', 'normal'); d.setFontSize(11); var ls = d.splitTextToSize ? d.splitTextToSize(String(x.g.etq2), 265) : [String(x.g.etq2)]; ls.forEach(function (ln, q) { t(M, y + q * 13, ln, false, 11); }); t(M + 280, y, x.g.cod || '', false, 9.5, 90); t(W - M, y, fmt0(x.c), true, 11, null, { align: 'right' }); y += 18 + (ls.length - 1) * 13; });
        d.setDrawColor(30, 58, 95); d.setLineWidth(1); d.line(M, y, W - M, y); y += 18; t(M, y, 'TOTAL', true, 12); t(W - M, y, fmt0(l.tot) + (l.tot === 1 ? ' unidad' : ' unidades'), true, 12, null, { align: 'right' });
        t(M, 820, 'Solicitamos que el despacho se oficialice con estas cantidades.', false, 8, 120);
        return d.output('blob');
      })
      .then(function (blob) {
        var ruta = 'retiros/' + op + '/retiro-' + n + '-' + Date.now() + '.pdf';
        return subir(ruta, blob, 'application/pdf').then(function () { return ruta; });
      })
      .then(function (ruta) {
        var nom = 'Retiro ' + n + ' - ' + ref + '.pdf';
        var cuerpo = 'Les enviamos el detalle del retiro ' + n + ' de la operación ' + ref + (p.producto ? ' (' + p.producto + ')' : '') + ':\n\n' + lineas.map(function (x) { return '- ' + x.g.etq2 + ': ' + fmt0(x.c) + (x.c === 1 ? ' unidad' : ' unidades'); }).join('\n') + '\n\nTotal: ' + fmt0(l.tot) + (l.tot === 1 ? ' unidad' : ' unidades') + '. Adjuntamos el detalle en PDF.\nSolicitamos que el despacho se oficialice con estas cantidades.';
        return rest('retiros?id=eq.' + rid, { metodo: 'PATCH', cuerpo: { pdf_path: ruta } })
          .then(function () { return rest('mails_despachante', { metodo: 'POST', devolver: true, cuerpo: { operacion_id: op, ruta: ruta, nombre: nom, tipo: 'retiro', asunto: 'Retiro ' + n + ' - ' + ref + (prov ? ' - ' + prov : ''), cuerpo: cuerpo, retiro_id: rid, solicitado_por: uid } }); })
          .then(function (m) { mailOk = true; return rest('retiros?id=eq.' + rid, { metodo: 'PATCH', cuerpo: { mail_id: m[0].id } }); });
      })
      .then(function () { bitacora(op, 'retiro solicitado al despachante', { numero: n, unidades: l.tot }); toast('Listo: el mail sale en los próximos minutos'); retiros(op); })
      .catch(function (e) { toast(e.message || e); (rid && !mailOk ? rest('retiros?id=eq.' + rid, { metodo: 'DELETE' }).catch(function () {}) : Promise.resolve()).then(function () { retiros(op); }); });
  }
  // Obligaciones para nacionalizar: 5 renglones, cada uno suma los conceptos que le corresponden
  var NAC = [
    ['impuestos', 'Derechos, tasas e impuestos', ['Impuestos']],
    ['honorarios', 'Honorarios despachante', ['Despachante', 'Honorarios por despacho', 'Honorarios por intervenciones', 'Digitalización', 'Gastos operativos', 'SEDI', 'Viáticos y refrigerios', 'Otros costos', 'Gastos de caución']],
    ['transp_int', 'Transporte internacional', ['Flete', 'Flete no imponible', 'Seguro']],
    ['deposito', 'Depósito fiscal', ['Depósito fiscal', 'Almacenaje y manipuleo']],
    ['transp_nac', 'Transporte nacional', ['Transporte nacional']]
  ];
  var OKMARCA = '<span title="Pagado" style="color:#2e9d5b;font-weight:800;font-size:16px">✓</span>';
  var NACST = { debe: {} }, NACX = {};   // NACX: conceptos desplegados
  function nacVer(grupo) { NACX[grupo] = !NACX[grupo]; pintarPagos(FI, FI._obl, FI._fact); }
  function fmtP(n) { return Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 }); }
  function pagosPintar() {
    var o = CA.o, id = CA.id;
    Promise.all([rest('pagos_operacion?operacion_id=eq.' + id + '&order=fecha,creado_en'), rest('obligaciones?operacion_id=eq.' + id + '&anulada=is.false&select=id,concepto,monto,credito_fiscal,moneda'),
                 rest('facturas_nacionalizacion?operacion_id=eq.' + id + '&order=creado_en'),
                 rest('despachos_operacion?operacion_id=eq.' + id + '&order=fecha,creado_en'),
                 rest('bcra_cancelaciones?operacion_id=eq.' + id + '&select=fecha,importe_usd,nota,envio:envios_mulc(referencia_swift,beneficiario)&order=fecha,creado_en').catch(function () { return []; })]).then(function (r) {
      o._pagos = r[0]; if (LAST) LAST[3] = r[0]; o._fact = r[2]; o._obl = r[1]; o._desp = r[3] || []; o._bcra = r[4] || [];
      pintarPagos(o, r[1], r[2]);
    }).catch(function (e) { $('hoja').innerHTML = '<div class="vacio">' + esc(e.message || e) + '</div>'; });
  }
  function pintarPagos(o, obl, fact) {
    var p = o.pedido || {}, tot = 0, pg = 0, id = o.id;
    (o.items || []).forEach(function (i) { tot += i.cantidad * i.precio_unit; });
    o._pagos.forEach(function (x) { pg += Number(x.monto); });
    var totF = tot + Number(o.flete_interno || 0);
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;min-width:0;overflow-wrap:anywhere';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px;display:flex;align-items:center;gap:6px';
    var h = '<h2 style="display:flex;align-items:center;gap:8px">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : esc(p.codigo_interno)) + ' · pagos' + CRUZ + '</h2>' + pestanas(id, 'pagos');
    h += '<div style="' + rec + '"><div style="' + tit + '">Saldo con el proveedor</div><div style="font-size:18px;font-weight:800">' + fmt(totF - pg) + ' ' + esc(p.moneda || 'USD') + '</div>' +
      '<div class="ped-sub" style="margin:2px 0 0">Total ' + fmt(totF) + ' · pagado ' + fmt(pg) + '</div>' +
      '<div style="' + tit + ';margin-top:10px">Pagos al proveedor' + (can('imp.pagos') ?
        '<button class="chip" style="padding:1px 8px;font-size:14px;text-transform:none;margin-left:auto" title="Registrar pago" onclick="IMP.editarPago(\'' + id + '\',\'\')">＋</button>' : '') + '</div>' +
      (o._pagos.length ? o._pagos.map(function (x) {
        return '<div class="ped-sub" style="display:flex;align-items:center;gap:6px;margin:0 0 4px"><span style="flex:1"><b>' + esc(x.concepto) + '</b> · ' + esc(fecha(x.fecha)) + ' · ' + fmt(x.monto) + ' ' + esc(x.moneda) +
          (x.comentario ? ' · ' + esc(x.comentario) : '') + '</span>' + (can('imp.pagos') ? '<button class="chip" style="padding:2px 9px" onclick="IMP.editarPago(\'' + id + '\',\'' + x.id + '\')">✎</button>' : '') + '</div>';
      }).join('') : '<div class="ped-sub" style="margin:0">Todavía no hay pagos.</div>') + '</div>';
    // cancelaciones para el BCRA: transferencias al exterior que cancelan (total o parcialmente) la deuda de esta operación
    var bcs = o._bcra || [], canc = 0; bcs.forEach(function (x) { canc += Number(x.importe_usd || 0); });
    var altaB = o.fob_imponible != null ? Number(o.fob_imponible) : tot, restoB = altaB - canc;
    h += '<div style="' + rec + '"><div style="' + tit + '">Cancelaciones BCRA</div>' + (bcs.length ?
      '<div style="font-size:15px;font-weight:800">' + (restoB <= 0.01 ? 'Cancelada total' : 'Cancelada parcial') + '</div>' +
      '<div class="ped-sub" style="margin:2px 0 6px">' + fmt(canc) + ' de ' + fmt(altaB) + ' (' + (o.fob_imponible != null ? 'FOB imponible' : 'total FOB') + ') · resta ' + fmt(Math.max(0, restoB)) + '</div>' +
      bcs.map(function (x) { var e = x.envio || {};
        return '<div class="ped-sub" style="margin:0 0 4px"><b>' + esc(fecha(x.fecha)) + '</b> · ' + fmt(x.importe_usd) + ' USD' + (e.referencia_swift ? ' · swift ' + esc(e.referencia_swift) : '') + (e.beneficiario ? ' · ' + esc(e.beneficiario) : '') + (x.nota && !e.referencia_swift ? ' · ' + esc(x.nota) : '') + '</div>'; }).join('')
      : '<div class="ped-sub" style="margin:0">Sin cancelaciones informadas.</div>') + '</div>';
    var ed = can('fact.cargar'), td = 0, tu = 0, tpe = 0, tsal = 0, filas = '';
    var GR = 'display:grid;grid-template-columns:minmax(0,1fr) 92px 78px;gap:6px;align-items:center;padding:7px 0;border-top:1px solid var(--line,#d5deea)';
    var SUB = 'font-size:12px;color:#5b7fa8', NUM = 'text-align:right;font-variant-numeric:tabular-nums;font-size:13px';
    var cel = function (u, a, sal, malo) { return '<div style="' + NUM + '">' + u + '<br><span style="' + SUB + '">' + a + '</span></div><div style="' + NUM + ';' + (malo ? 'font-weight:700' : '') + '">' + sal + '</div>'; };
    var tg = function (cl, txt, js) { return '<button style="border:0;background:none;padding:0;font:inherit;font-size:12px;color:#5b7fa8;cursor:pointer;text-align:left" onclick="' + js + '">' + txt + '</button>'; };
    NACST.debe = {}; NACST.op = o.id;
    NAC.forEach(function (g) {
      var debe = 0, fs = fact.filter(function (f) { return f.grupo === g[0]; }), ars = 0, pag = 0;
      obl.forEach(function (x) { if (g[2].indexOf(x.concepto) >= 0) debe += Number(x.monto) + Number(x.credito_fiscal); });
      fs.forEach(function (f) { ars += Number(f.importe_ars || 0); if (f.pagado) pag += Number(f.importe_usd || 0); });
      var ds = g[0] === 'impuestos' ? (o._desp || []) : [], real = 0, realArs = 0;
      ds.forEach(function (d) { real += Number(d.total_usd || 0); realArs += Number(d.total_usd || 0) * Number(d.cotizacion || 0); });
      if (ds.length) pag = real;   // los despachos se consideran pagados desde que llegan
      var impG = debe > 0 ? debe : fs.reduce(function (a, f) { return a + Number(f.importe_usd || 0); }, 0);   // importe en USD del renglón (sin obligación cargada, el de las facturas)
      var sal = Math.max(0, impG - pag); NACST.debe[g[0]] = debe;   // saldo = importe en USD - lo ya pagado en USD
      td += debe; tu += ars; tsal += sal;
      var n = fs.length + ds.length, abierto = !!NACX[g[0]], pagado = (debe || fs.length) && sal <= 0.01;
      var det = tg('', (n ? n + (n === 1 ? ' comprobante' : ' comprobantes') : 'Sin comprobantes') + (abierto ? ' ▲' : ' ▼'), 'IMP.nacVer(\'' + g[0] + '\')');
      filas += '<div style="' + GR + '"><div><b style="font-size:14px">' + esc(g[1]) + '</b>' + (pagado ? ' ' + OKMARCA : '') + '<br>' + det + '</div>' +
        cel(debe ? fmt(debe) : '–', ars ? fmtP(ars) : '–', (debe || fs.length) ? fmt(sal) : '–', (debe || fs.length) && sal > 0.01) + '</div>';
      if (!abierto) return;
      var fondo = 'background:var(--card-2,#f3f8ff);margin:0 -6px;padding-left:6px;padding-right:6px';
      ds.forEach(function (d) {
        var ab = NACX['d' + d.id];
        filas += '<div style="' + GR + ';' + fondo + '"><div style="font-size:12px"><b>Despacho real</b> ' + esc(String(d.numero).slice(-9)) + (d.fecha ? ' · ' + esc(fecha(d.fecha)) : '') + ' ' + OKMARCA + '<br>' + tg('', ab ? 'Ocultar tributos ▲' : 'Ver tributos ▼', 'IMP.nacVer(\'d' + d.id + '\')') + '</div>' +
          cel(fmt(d.total_usd), d.cotizacion ? fmtP(Number(d.total_usd) * Number(d.cotizacion)) : '–', '–', false) + '</div>';
        if (ab) {
          (d.tributos || []).forEach(function (t) {
            filas += '<div style="' + GR + ';' + fondo + ';padding-top:4px;padding-bottom:4px"><div style="font-size:12px;padding-left:10px">' + esc(t.concepto) + '</div>' +
              cel(fmt(t.importe), d.cotizacion ? fmtP(Number(t.importe) * Number(d.cotizacion)) : '–', '', false) + '</div>';
          });
          filas += '<div style="' + fondo + ';padding:4px 6px;font-size:12px;color:#5b7fa8;border-top:1px solid var(--line,#d5deea)">FOB ' + fmt(d.fob_usd) + ' · aduana ' + fmt(d.valor_aduana_usd) + ' · cotiz. ' + esc(String(d.cotizacion || '–')) + (d.canal ? ' · canal ' + esc(d.canal) : '') + '</div>';
        }
      });
      if (ds.length) {
        var fobNac = 0; ds.forEach(function (d) { fobNac += Number(d.fob_usd || 0); });
        var cob = tot > 0 ? Math.min(1, fobNac / tot) : 1, dif = real - debe * cob;
        if (cob < 0.995) filas += '<div style="' + fondo + ';padding:4px 6px;font-size:12px;color:#5b7fa8;border-top:1px solid var(--line,#d5deea)">Nacionalizado: FOB ' + fmt(fobNac) + ' de ' + fmt(tot) + ' (' + Math.round(cob * 100) + '%) · parcial</div>';
        filas += '<div style="' + fondo + ';display:flex;justify-content:space-between;padding:4px 6px;font-size:12px;color:#5b7fa8;border-top:1px solid var(--line,#d5deea)"><span>Real vs. estimado' + (cob < 0.995 ? ' (proporcional)' : '') + '</span><b style="color:' + (dif > 0.005 ? '#e5484d' : '#2e9d5b') + '">' + (dif > 0 ? '+' : '') + fmt(dif) + '</b></div>';
      }
      fs.forEach(function (f) {
        filas += '<div style="' + GR + ';' + fondo + '"><div style="font-size:12px">' + (f.pagado ? OKMARCA + ' ' : '') + esc(f.descripcion || 'Factura') + (f.fecha_pago ? ' · ' + esc(fecha(f.fecha_pago)) : '') +
          (ed ? ' <button class="chip" style="padding:0 6px;font-size:12px" title="Editar factura" onclick="IMP.nacFactura(\'' + o.id + '\',\'' + g[0] + '\',\'' + f.id + '\')">✎</button>' : '') + '</div>' +
          cel(fmt(f.importe_usd), f.importe_ars != null ? fmtP(f.importe_ars) : '–', fmt(f.pagado ? 0 : f.importe_usd), !f.pagado && Number(f.importe_usd) > 0.01) + '</div>';
      });
      if (ed) filas += '<div style="' + fondo + ';padding:6px;border-top:1px solid var(--line,#d5deea)"><button class="chip" style="text-transform:none" onclick="IMP.nacFactura(\'' + o.id + '\',\'' + g[0] + '\',\'\')">＋ Agregar comprobante</button></div>';
    });
    var kp = 'flex:1;min-width:0;background:var(--card-2,#f3f8ff);border:1px solid var(--line,#d5deea);border-radius:10px;padding:8px 10px';
    h += '<div style="' + rec + '"><div style="' + tit + '">Obligaciones para nacionalizar</div>' +
      '<div style="display:flex;gap:8px;margin-bottom:8px"><div style="' + kp + '"><div style="' + SUB + '">Total U$S</div><div style="font-size:18px;font-weight:800">' + fmt(td) + '</div><div style="' + SUB + '">' + (tu ? '$ ' + fmtP(tu) : '') + '</div></div>' +
      '<div style="' + kp + '"><div style="' + SUB + '">Saldo U$S</div><div style="font-size:18px;font-weight:800;color:' + (tsal > 0.01 ? 'inherit' : '#2e9d5b') + '">' + fmt(tsal) + '</div></div></div>' +
      '<div style="display:grid;grid-template-columns:minmax(0,1fr) 92px 78px;gap:6px;font-size:12px;color:#5b7fa8;padding-bottom:4px"><span>Concepto</span><span style="text-align:right">U$S / $</span><span style="text-align:right">Saldo</span></div>' +
      filas + '</div>';
    $('hoja').innerHTML = h;
  }

  // ---- facturas de cada concepto de nacionalización
  function hoyIso() { return new Date().toISOString().slice(0, 10); }
  function nacFactura(opId, grupo, fid) {
    var o = FI, f = (o._fact || []).filter(function (x) { return x.id === fid; })[0], nuevo = !f, nom = '';
    NAC.forEach(function (g) { if (g[0] === grupo) nom = g[1]; });
    var cot = (f && f.cotizacion) || ((o._fact || []).filter(function (x) { return x.cotizacion; }).slice(-1)[0] || {}).cotizacion || o.precio_cotizacion || 1650;
    if (nuevo) f = { descripcion: '', importe_usd: '', cotizacion: cot, importe_ars: '', pagado: false, fecha_pago: '' };
    $('hoja').innerHTML = '<h2 class="vt">' + (nuevo ? 'Agregar factura' : 'Editar factura') + ' · ' + esc(nom) + '</h2>' +
      dato('nfDes', 'N° de factura / detalle', f.descripcion) + dato('nfUsd', 'Importe U$S', f.importe_usd, 'number') +
      dato('nfCot', 'Cotización ($ por U$S)', f.cotizacion || cot, 'number') + dato('nfArs', 'Importe $ (vacío = U$S × cotización)', f.importe_ars, 'number') +
      '<div class="ped-sub">El pago se registra en Proveedores, con la orden de pago.</div>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.nacGuardar(\'' + opId + '\',\'' + grupo + '\',\'' + (nuevo ? '' : fid) + '\')">Guardar</button>' +
      '<button class="btn sec" onclick="IMP.pagos(\'' + opId + '\')">Cancelar</button>' +
      (nuevo ? '' : '' + tachoBtn('IMP.nacBorrar(\'' + opId + '\',\'' + fid + '\')', 'Quitar', 'margin-left:auto') + '') + '</div>';
  }
  function nacGuardar(opId, grupo, fid) {
    var usd = Number(vv('nfUsd')), cot = vv('nfCot') === '' ? null : Number(vv('nfCot')), ars = vv('nfArs') === '' ? null : Number(vv('nfArs'));
    if (!(usd >= 0) || vv('nfUsd') === '') { toast('Poné el importe en U$S'); return; }
    if (ars == null && cot) ars = Math.round(usd * cot * 100) / 100;
    if (ars != null && !cot && usd > 0) cot = Math.round(ars / usd * 10000) / 10000;
    var c = { grupo: grupo, descripcion: nul(vv('nfDes')), importe_usd: usd, cotizacion: cot, importe_ars: ars };
    if (!fid) c.pagado = false;
    var q = fid ? rest('facturas_nacionalizacion?id=eq.' + fid, { metodo: 'PATCH', cuerpo: c }) : (c.operacion_id = opId, c.creado_por = ses && ses.uid, rest('facturas_nacionalizacion', { metodo: 'POST', cuerpo: c }));
    q.then(function () { bitacora(opId, fid ? 'factura editada' : 'factura agregada', { grupo: grupo, importe_usd: usd }); toast('Factura guardada'); NACX[grupo] = true; pagos(opId); }).catch(function (e) { toast(e.message || e); });
  }
  function nacBorrar(opId, fid) {
    if (!confirm('¿Sacar esta factura?')) return;
    delConCopia('facturas_nacionalizacion', fid, opId, 'factura quitada').then(function () { pagos(opId); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ pagos al proveedor
  function editarPago(opId, pid) {
    var x = (FI._pagos || []).filter(function (y) { return y.id === pid; })[0], nuevo = !x;
    if (nuevo) x = { concepto: FI._pagos.length ? 'Pago' : 'Seña', fecha: new Date().toISOString().slice(0, 10), monto: '', comentario: '' };
    $('hoja').innerHTML = '<h2 class="vt">' + (nuevo ? 'Registrar pago al proveedor' : 'Editar pago') + '</h2><div class="sub">Tipo</div><select id="pgCon">' +
      ['Seña', 'Pago', 'Saldo'].map(function (k) { return '<option' + (k === x.concepto ? ' selected' : '') + '>' + k + '</option>'; }).join('') + '</select>' +
      dato('pgFec', 'Fecha del pago', x.fecha, 'date') + dato('pgMon', 'Monto (' + esc((FI.pedido || {}).moneda || 'USD') + ')', x.monto, 'number') + dato('pgCom', 'Comentario', x.comentario) +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.guardarPago(\'' + opId + '\',\'' + (nuevo ? '' : pid) + '\')">Guardar</button><button class="btn sec" onclick="IMP.pagos(\'' + opId + '\')">Cancelar</button>' +
      (nuevo ? '' : '' + tachoBtn('IMP.borrarPago(\'' + opId + '\',\'' + pid + '\')', 'Quitar', 'margin-left:auto') + '') + '</div>';
  }
  function guardarPago(opId, pid) {
    var m = Number(vv('pgMon')); if (!(m > 0) || !vv('pgFec')) { toast('Poné fecha y un monto mayor a cero'); return; }
    var c = { concepto: $('pgCon').value, fecha: vv('pgFec'), monto: m, comentario: nul(vv('pgCom')) };
    var q = pid ? rest('pagos_operacion?id=eq.' + pid, { metodo: 'PATCH', cuerpo: c })
                : (c.operacion_id = opId, c.moneda = (FI.pedido || {}).moneda || 'USD', c.creado_por = ses && ses.uid, rest('pagos_operacion', { metodo: 'POST', cuerpo: c }));
    q.then(function () { bitacora(opId, pid ? 'pago editado' : 'pago registrado', c); toast('Pago guardado'); pagos(opId); }).catch(function (e) { toast(e.message || e); });
  }
  function borrarPago(opId, pid) {
    if (!confirm('¿Sacar este pago?')) return;
    delConCopia('pagos_operacion', pid, opId, 'pago quitado').then(function () { pagos(opId); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ valores por defecto del cálculo (admin)
  var DEF = null;
  function valoresDefecto() {
    Promise.all([rest('tributos_default?order=orden'), rest('gastos_default?order=orden'), rest('costos_conceptos?order=concepto')]).then(function (r) {
      DEF = { t: r[0], g: r[1], c: r[2].filter(function (k) { return k.concepto !== 'Impuestos' && GRUPOS[k.grupo]; }) };
      pintarDef();
      $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
    }).catch(function (e) { toast(e.message || e); });
  }
  function leerDef() {
    DEF.t.forEach(function (t, i) { t.tributo = $('dt' + i + 'n').value; t.base_tipo = $('dt' + i + 'b').value; if ($('dt' + i + 'f')) t.base_fija = $('dt' + i + 'f').value === '' ? null : Number($('dt' + i + 'f').value);
      t.alicuota = Number($('dt' + i + 'p').value || 0) / 100; t.es_credito = $('dt' + i + 'c').value === '1'; });
    DEF.g.forEach(function (g, i) { g.concepto = $('dg' + i + 'k').value; g.monto = Number($('dg' + i + 'm').value || 0); g.credito_pct = Number($('dg' + i + 'c').value || 0) / 100; });
  }
  function pintarDef() {
    var caja = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:10px 0';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:8px;display:flex;align-items:center;gap:6px';
    var item = 'background:var(--card-2,#f3f6fa);border-radius:10px;padding:10px;margin-bottom:8px';
    var lab = function (t) { return '<div class="ped-sub" style="margin:6px 0 2px"><b>' + t + '</b></div>'; };
    var x = function (tipo, i) { return tachoBtn('IMP.quitarDef(\'' + tipo + '\',' + i + ')', 'Quitar', 'margin-left:auto'); };
    var h = '<h2 style="display:flex;align-items:center;gap:8px">Parámetros' + CRUZ + '</h2>' +
      '<div class="ped-sub">Tributos y gastos que se cargan al tocar «Cargar valores por defecto» en una operación nueva. Las operaciones que ya los cargaron no cambian.</div>' +
      '<div style="' + caja + '"><div style="' + tit + '">Tributos</div>' +
      DEF.t.map(function (t, i) {
        var bases = ['cif', 'base_iva'].concat(['cif', 'base_iva'].indexOf(t.base_tipo) < 0 ? [t.base_tipo] : []);
        return '<div style="' + item + '"><div style="display:flex;align-items:center;gap:6px">' + lab('Tributo').replace('margin:6px 0 2px', 'margin:0;flex:1') + x('t', i) + '</div>' +
          '<input id="dt' + i + 'n" value="' + esc(t.tributo) + '" style="width:100%;box-sizing:border-box">' +
          lab('Se calcula sobre') + '<select id="dt' + i + 'b" style="width:100%">' + bases.map(function (k) { return '<option value="' + k + '"' + (k === t.base_tipo ? ' selected' : '') + '>' + esc(BASES[k] || k) + '</option>'; }).join('') + '</select>' +
          '<div style="display:flex;gap:8px"><div style="flex:1;min-width:0">' + lab('Porcentaje') + '<input id="dt' + i + 'p" type="number" step="any" placeholder="%" value="' + Math.round(t.alicuota * 10000) / 100 + '" style="width:100%;box-sizing:border-box"></div>' +
          '<div style="flex:1;min-width:0">' + lab('Tipo') + '<select id="dt' + i + 'c" style="width:100%"><option value="0"' + (t.es_credito ? '' : ' selected') + '>Costo</option><option value="1"' + (t.es_credito ? ' selected' : '') + '>Crédito fiscal</option></select></div></div>' +
          (t.base_tipo === 'manual' ? lab('Monto base') + '<input id="dt' + i + 'f" type="number" step="any" placeholder="monto base" value="' + (t.base_fija == null ? '' : t.base_fija) + '" style="width:100%;box-sizing:border-box">' : '') + '</div>'; }).join('') +
      '<div class="acciones"><button class="btn sec" onclick="IMP.agregarDef(\'t\')">＋ Tributo</button></div></div>' +
      '<div style="' + caja + '"><div style="' + tit + '">Gastos</div>' +
      DEF.g.map(function (g, i) {
        return '<div style="' + item + '"><div style="display:flex;align-items:center;gap:6px">' + lab('Concepto').replace('margin:6px 0 2px', 'margin:0;flex:1') + x('g', i) + '</div>' +
          '<select id="dg' + i + 'k" style="width:100%">' + DEF.c.map(function (k) { return '<option' + (k.concepto === g.concepto ? ' selected' : '') + '>' + esc(k.concepto) + '</option>'; }).join('') + '</select>' +
          '<div style="display:flex;gap:8px"><div style="flex:1;min-width:0">' + lab('Monto') + '<input id="dg' + i + 'm" type="number" step="any" placeholder="monto" value="' + g.monto + '" style="width:100%;box-sizing:border-box"></div>' +
          '<div style="flex:1;min-width:0">' + lab('IVA crédito (%)') + '<input id="dg' + i + 'c" type="number" step="any" placeholder="% IVA" value="' + Math.round(g.credito_pct * 10000) / 100 + '" style="width:100%;box-sizing:border-box"></div></div></div>'; }).join('') +
      '<div class="acciones"><button class="btn sec" onclick="IMP.agregarDef(\'g\')">＋ Gasto</button></div></div>' +
      '<div class="acciones" style="margin-top:6px"><button class="btn" style="flex:1" onclick="IMP.guardarDef()">Guardar</button></div>';
    $('hoja').innerHTML = h;
  }
  function agregarDef(k) {
    leerDef();
    if (k === 't') DEF.t.push({ tributo: 'Nuevo tributo', base_tipo: 'base_iva', base_fija: null, alicuota: 0, es_credito: false });
    else DEF.g.push({ concepto: DEF.c[0].concepto, monto: 0, credito_pct: 0.21 });
    pintarDef();
  }
  function quitarDef(k, i) { leerDef(); DEF[k].splice(i, 1); pintarDef(); }
  /** Reemplaza las plantillas completas (son pocas filas): borra y vuelve a cargar con el orden de la pantalla. */
  function guardarDef() {
    leerDef();
    var t = DEF.t.map(function (x, i) { return { orden: i + 1, tributo: x.tributo, base_tipo: x.base_tipo, base_fija: x.base_tipo === 'manual' ? x.base_fija : null, alicuota: x.alicuota, es_credito: x.es_credito }; });
    var g = DEF.g.map(function (x, i) { return { orden: i + 1, concepto: x.concepto, monto: x.monto, credito_pct: x.credito_pct }; });
    if (t.some(function (x) { return !x.tributo; })) { toast('Hay un tributo sin nombre'); return; }
    rest('tributos_default?orden=gt.0', { metodo: 'DELETE' }).then(function () { return rest('gastos_default?orden=gt.0', { metodo: 'DELETE' }); })
      .then(function () { return t.length ? rest('tributos_default', { metodo: 'POST', cuerpo: t }) : null; })
      .then(function () { return g.length ? rest('gastos_default', { metodo: 'POST', cuerpo: g }) : null; })
      .then(function () { toast('Valores por defecto guardados'); cerrarHoja(); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ despachante (admin)
  function menu() {
    var op = 'display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:12px 4px;border:0;border-top:1px solid var(--line,#d5deea);background:transparent;font-size:15px;font-weight:700;color:var(--accent,#3f5a80);cursor:pointer';
    var pant = [['dash', '▦', 'Informes', 'Dashboards de operaciones, BCRA y MULC'], ['imp', '📦', 'Importaciones', 'Operaciones y su seguimiento'], ['mulc', '🏦', 'Mulc', 'Despachos y pagos del MULC'],
      ['caja', '💲', 'Caja', 'Movimientos y saldos de las cajas'], ['aut', '✅', 'Autorizaciones', 'Envíos, facturas y despachos por confirmar'], ['ord', '📝', 'Órdenes de pedido', 'Pedidos pendientes de aprobación'], ['prov', '🧾', 'Facturas', 'Facturas de proveedores de servicios: pagadas y pendientes'], ['req', '📑', 'Requerimientos', 'Notificaciones de Aduana y documentación pedida'], ['pext', '🌏', 'Proveedores del exterior', 'Contacto, tax ID y domicilio']].filter(function (k) { return solOk(k[0]); });
    var act = E.sol || 'dash';
    var h = '<h2 class="vt" style="display:flex;align-items:center;gap:8px">Menú' + CRUZ + '</h2>' + pant.map(function (k) {
      var on = k[0] === act;
      return '<button style="' + op + (on ? ';background:var(--card-2,#eaf2fc);border-radius:10px' : '') + '" onclick="cerrarHoja();IMP.solapa(\'' + k[0] + '\')"><span style="font-size:18px;width:22px;text-align:center">' + k[1] + '</span><span style="flex:1">' + k[2] +
        '<div class="ped-sub" style="font-weight:400;margin:0">' + k[3] + '</div></span>' + (on ? '<span style="color:var(--accent,#3f5a80)">●</span>' : '<span style="color:#8aa0bd">›</span>') + '</button>'; }).join('');
    if (E.perm.admin) h += '<div class="ped-sub" style="margin:14px 0 2px;text-transform:uppercase;letter-spacing:.04em;font-size:11px">Administración</div>' +
      '<button style="' + op + '" onclick="cerrarHoja();IMP.menuIr(\'mail\')"><span style="font-size:18px;width:22px;text-align:center">✉</span><span style="flex:1">Mailing<div class="ped-sub" style="font-weight:400;margin:0">Despachante, destinatarios y texto del mail</div></span><span style="color:#8aa0bd">›</span></button>' +
      '<button style="' + op + '" onclick="cerrarHoja();IMP.menuIr(\'par\')"><span style="font-size:18px;width:22px;text-align:center">☰</span><span style="flex:1">Parámetros<div class="ped-sub" style="font-weight:400;margin:0">Tributos y gastos por defecto de los cálculos</div></span><span style="color:#8aa0bd">›</span></button>';
    $('hoja').innerHTML = h;
    $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
  }
  function menuIr(k) { setTimeout(function () { if (k === 'mail') despachante(); else valoresDefecto(); }, 60); }
  function despachante() {
    rest('despachantes?select=*&order=nombre').then(function (l) {
      var x = l[0]; if (!x) { toast('No hay despachante'); return; }
      $('hoja').innerHTML = '<h2 style="display:flex;align-items:center;gap:8px">Mailing' + CRUZ + '</h2><div class="ped-sub">Despachante: ' + esc(x.nombre) + '</div>' +
        '<div class="sub">Para (uno por línea)</div><textarea id="dsPara" rows="3" style="width:100%">' + esc((x.destinatarios || []).join('\n')) + '</textarea>' +
        '<div class="sub">CC (uno por línea)</div><textarea id="dsCc" rows="3" style="width:100%">' + esc((x.copia || []).join('\n')) + '</textarea>' +
        '<div class="sub">Asunto</div><input id="dsAsu" value="' + esc(x.asunto_plantilla || '') + '" style="width:100%">' +
        '<div class="sub">Texto ({saludo}, {proveedor} y {codigo_interno} se completan solos)</div>' +
        '<textarea id="dsCue" rows="6" style="width:100%">' + esc(x.cuerpo_plantilla || '') + '</textarea>' +
        '<label style="display:block;margin-top:12px"><input type="checkbox" id="dsAct"' + (x.envio_activo ? ' checked' : '') +
        '> Envío de mails activado</label><div class="ped-sub">Apagado = el sistema no manda ningún mail.</div>' +
        '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.guardarDespachante(\'' + x.id + '\')">Guardar</button>' +
        '<button class="btn sec" onclick="cerrarHoja()">Cerrar</button></div>';
      $('velo').style.display = 'block';
      requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
    }).catch(function (e) { toast(e.message); });
  }
  var RE_MAIL = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)*\.[A-Za-z]{2,}$/;
  function mails(t) { return String(t || '').split(/[\s,;]+/).filter(function (m) { return m; }); }
  function guardarDespachante(id) {
    var malas = mails($('dsPara').value).concat(mails($('dsCc').value)).filter(function (m) { return !RE_MAIL.test(m); });
    if (malas.length) { toast('Revisá estas direcciones: ' + malas.join(', ')); return; }
    rest('despachantes?id=eq.' + id, { metodo: 'PATCH', cuerpo: { destinatarios: mails($('dsPara').value), copia: mails($('dsCc').value),
      asunto_plantilla: $('dsAsu').value, cuerpo_plantilla: $('dsCue').value, envio_activo: $('dsAct').checked } })
      .then(function () { toast('Guardado'); cerrarHoja(); }).catch(function (e) { toast(e.message); });
  }

  // ------------------------------------------------------------ caja (cuentas y movimientos en USD)
  var CJ = { cuentas: [], saldos: {}, cuenta: null, movs: [], mes: '', q: '', n: 80, op: null };
  var CJ_TIPOS = [['ingreso', 'Ingreso'], ['egreso', 'Egreso'], ['comision', 'Comisión'], ['ajuste', 'Ajuste']];
  function cajaOp(id) { return id ? (E.ops || []).filter(function (o) { return o.id === id; })[0] : null; }
  function cajaOpTxt(o) { return o ? (o.op_numero ? 'OP ' + o.op_numero : ('Sin OP' + ((o.pedido || {}).codigo_interno ? ' · ' + o.pedido.codigo_interno : ''))) : ''; }
  function caja() {
    $('vImport').innerHTML = '<div class="vacio">Cargando caja…</div>';
    var ops = (E.ops && E.ops.length) ? Promise.resolve(E.ops)
      : rest('operaciones?select=id,op_numero,estado_id,estado:estados(nombre,es_final),pedido:pedidos(codigo_interno,producto,trader_id)&order=creado_en.desc').then(function (r) { E.ops = r; return r; });
    Promise.all([rest('cuentas?select=id,nombre,tipo,moneda&activa=is.true&order=nombre'), rest('v_saldo_cuentas?select=id,saldo'), ops]).then(function (r) {
      CJ.cuentas = r[0]; CJ.saldos = {}; r[1].forEach(function (s) { CJ.saldos[s.id] = Number(s.saldo); });
      if (!CJ.cuenta || !CJ.cuentas.some(function (x) { return x.id === CJ.cuenta; })) {
        var lm = CJ.cuentas.filter(function (x) { return x.nombre === 'Caja Importaciones'; })[0];
        CJ.cuenta = lm ? lm.id : (CJ.cuentas.length ? CJ.cuentas[0].id : null);
      }
      return cajaCargar();
    }).catch(function (e) { $('vImport').innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion' ? 'Cerrá sesión y volvé a entrar para conectar Comex.' : e.message) + '</div>'; });
  }
  function cajaCargar() {
    if (!CJ.cuenta) { cajaPintar(); return Promise.resolve(); }
    return rest('caja_movimientos?cuenta_id=eq.' + CJ.cuenta + '&select=id,cuenta_id,fecha,tipo,detalle,importe,tipo_cambio,importe_ars,operacion_id,pago_id,grupo,comprobante_url,fila,creado_en&order=fecha.desc,fila.desc.nullslast,creado_en.desc&limit=3000')
      .then(function (m) { return cajaEnvios().then(cajaPend).then(function () { CJ.movs = m; CJ.n = 80; cajaPintar(); }); });
  }
  // por cada envío al MULC: qué operación paga y qué operación cancela para el BCRA
  function cajaEnvios() {
    var ref = function (t) { var m = /TRB[0-9-]+/.exec(t || ''); return m ? m[0] : null; };
    return Promise.all([rest('envios_mulc?select=referencia_swift,destino&limit=2000'),
      rest('pagos_operacion?select=operacion_id,concepto,monto,comentario&comentario=ilike.*TRB*&limit=2000'),
      rest('bcra_cancelaciones?select=operacion_id,importe_usd,envio:envios_mulc(referencia_swift)&limit=2000')]).then(function (r) {
      var e = {};
      r[0].forEach(function (x) { e[x.referencia_swift] = { destino: x.destino, pagos: [], bcra: [] }; });
      r[1].forEach(function (p) { var k = ref(p.comentario); if (k && e[k]) e[k].pagos.push(p); });
      r[2].forEach(function (b) { var k = b.envio && b.envio.referencia_swift; if (k && e[k]) e[k].bcra.push(b); });
      CJ.env = e;
    }).catch(function () { CJ.env = {}; });
  }
  function cajaEnvInfo(g) {
    var e = (CJ.env || {})[g]; if (!e) return '';
    var rojo = 'color:var(--bad,#e5484d)', ln = function (t, txt, mal) { return '<div class="ped-sub" style="margin:2px 2px 0;' + (mal ? rojo : '') + '"><b>' + t + '</b> ' + txt + '</div>'; };
    var pg = e.destino === 'trader' ? ln('Paga:', 'ninguna operación (envío a la trade)', false)
      : e.pagos.length ? ln('Paga:', e.pagos.map(function (p) { return esc(cajaOpTxt(cajaOp(p.operacion_id)) + ' · ' + p.concepto + ' ' + fmt(p.monto)); }).join(' · '), false) : ln('Paga:', 'sin asignar', true);
    var bc = e.bcra.length ? ln('Cancela BCRA:', e.bcra.map(function (b) { return esc(cajaOpTxt(cajaOp(b.operacion_id)) + ' · ' + fmt(b.importe_usd)); }).join(' · '), false) : ln('Cancela BCRA:', 'sin asignar', true);
    return pg + bc;
  }

  // ------------------------------------------------------------ solapa Proveedores: facturas locales (nacionalización) con su estado de pago
  var PROV = { ordAb: {}, vista: 'fact', oq: '', d: null, q: '', est: 'pend', g: '', sel: {}, ord: {}, pdf: null };
  var PVG = { impuestos: 'Impuestos', honorarios: 'Honorarios despachante', transp_int: 'Transporte internacional', deposito: 'Depósito fiscal', transp_nac: 'Transporte nacional' };
  function pvEmisor(f) { var m = String(f.descripcion || '').match(/^(.*?)\s+FA\b/i); return m && m[1].trim() ? m[1].trim() : (PVG[f.grupo] || f.grupo || ''); }
  // datos del documento a partir del texto de la factura: "Canal Verde FA 0001-00010989 · 02/12/2026 · despacho 26017IC99000157G"
  function pvDoc(f) {
    var t = String(f.descripcion || ''), fa = t.match(/\bFA\s+((?:[A-C]\s+)?\d{4}-\d{8})/i), de = t.match(/despacho\s+([0-9A-Za-z]{6,})/i), fe = t.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
    var resto = t.replace(/^.*?\bFA\s+(?:[A-C]\s+)?\d{4}-\d{8}/i, '').replace(/\b\d{2}\/\d{2}\/\d{4}\b/, '').replace(/despacho\s+[0-9A-Za-z]{6,}/i, '').replace(/^[\s·\-–,]+|[\s·\-–,]+$/g, '').replace(/\s*·\s*·\s*/g, ' · ');
    return { fa: fa ? fa[1].replace(/\s+/g, ' ') : '', desp: de ? de[1] : '', fec: fe ? fe[1] : '', resto: fa ? resto : t };
  }
  function prov() {
    E.sol = 'prov'; PROV.sel = {};
    $('vImport').innerHTML = '<div class="vacio">Cargando facturas…</div>';
    Promise.all([rest('facturas_nacionalizacion?select=id,operacion_id,grupo,descripcion,importe_usd,importe_ars,pagado,fecha_pago,orden_pago_id,interno,creado_en&order=creado_en.desc&limit=5000'),
                 rest('ordenes_pago?select=id,numero,fecha,total_ars,total_usd,detalle&order=numero.desc&limit=1000').catch(function () { return []; })])
      .then(function (r) { PROV.d = r[0]; PROV.ord = {}; r[1].forEach(function (x) { PROV.ord[x.id] = x; }); provPintar(); })
      .catch(function (e) { $('vImport').innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion' ? 'Cerrá sesión y volvé a entrar para conectar Comex.' : (e.message || e)) + '</div>'; });
  }
  function provBuscar(v) { PROV.q = v; provPintar(true); }
  function provEst(v) { PROV.est = v; provPintar(); }
  function provGrupo(v) { PROV.g = v; provPintar(); }
  // la selección no paga nada: solo se arma la lista; "Confirmar selección" registra la fecha de pago y genera la orden de pago
  function provSel(fid, marcar) { if (marcar) PROV.sel[fid] = true; else delete PROV.sel[fid]; provBarra(); }
  function provLimpiar() { PROV.sel = {}; provPintar(true); }
  function provSelTot() {
    var n = 0, ars = 0, usd = 0;
    (PROV.d || []).forEach(function (f) { if (PROV.sel[f.id] && !f.pagado) { n++; if (f.importe_ars != null) ars += Number(f.importe_ars); else usd += Number(f.importe_usd || 0); } });
    return { n: n, ars: ars, usd: usd };
  }
  function provBarra() {
    var b = $('pvBarra'); if (!b) return;
    var t = provSelTot();
    b.innerHTML = t.n ? '<div style="background:#1E3A5F;color:#fff;border-radius:14px;padding:10px 12px;display:flex;align-items:center;gap:8px;box-shadow:0 4px 14px rgba(0,0,0,.25)">' +
      '<div style="flex:1;min-width:0;font-size:13px"><b>' + t.n + ' seleccionada' + (t.n === 1 ? '' : 's') + '</b><br>' + (t.ars ? '$ ' + fmt(t.ars) : '') + (t.ars && t.usd ? ' · ' : '') + (t.usd ? 'U$S ' + fmt(t.usd) : '') + '</div>' +
      '<button class="chip" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.4)" onclick="IMP.provLimpiar()">Limpiar</button>' +
      '<button class="btn" style="margin:0;padding:8px 12px" onclick="IMP.provConfirmar()">Confirmar selección</button></div>' : '';
  }
  function provConfirmar() {
    var ids = [], items = [], ops = {}; (E.ops || []).forEach(function (o) { ops[o.id] = o; });
    (PROV.d || []).forEach(function (f) {
      if (!PROV.sel[f.id] || f.pagado) return;
      var o = ops[f.operacion_id] || {}, p = o.pedido || {}, dc = pvDoc(f);
      ids.push(f.id);
      items.push({ id: f.id, emisor: pvEmisor(f), factura: dc.fa, fecha_doc: dc.fec, despacho: dc.desp, detalle: dc.resto, op: o.op_numero || '', producto: p.producto || '', concepto: PVG[f.grupo] || f.grupo || '', importe_ars: f.importe_ars, importe_usd: f.importe_usd });
    });
    if (!ids.length) { toast('No hay comprobantes seleccionados'); return; }
    var t = provSelTot();
    if (!confirm('Vas a confirmar el pago de ' + ids.length + ' comprobante' + (ids.length === 1 ? '' : 's') + ' por ' + (t.ars ? '$ ' + fmt(t.ars) : '') + (t.ars && t.usd ? ' y ' : '') + (t.usd ? 'U$S ' + fmt(t.usd) : '') + '. Se registra la fecha de pago de hoy y se genera la orden de pago. ¿Confirmás?')) return;
    rest('rpc/confirmar_orden_pago', { metodo: 'POST', cuerpo: { p_ids: ids, p_detalle: items } })
      .then(function (r) {
        var ord = { id: r.id, numero: r.numero, fecha: r.fecha, total_ars: t.ars, total_usd: t.usd, detalle: items };
        PROV.sel = {}; PROV.ord[ord.id] = ord;
        (PROV.d || []).forEach(function (f) { if (ids.indexOf(f.id) >= 0) { f.pagado = true; f.fecha_pago = r.fecha; f.orden_pago_id = r.id; } });
        items.forEach(function () {});
        provResultado(ord);
      }).catch(function (e) { toast(e.message || e); });
  }
  function provOrdenPdf(oid) { PROV.vista = 'ord'; var o = (PROV.ord || {})[oid]; if (o) provResultado(o); }
  function provResultado(ord) {
    var tit = 'Orden de pago N° ' + pdfNum(ord.numero);
    $('vImport').innerHTML = cabComex('', provTabs()) + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">' + tit + '</div>' +
      '<div class="ped-sub" style="margin:0 2px 8px">' + esc(fecha(ord.fecha)) + ' · ' + (ord.detalle || []).length + ' comprobante' + ((ord.detalle || []).length === 1 ? '' : 's') + ' · ' + (Number(ord.total_ars) ? '$ ' + fmt(ord.total_ars) : '') + (Number(ord.total_ars) && Number(ord.total_usd) ? ' · ' : '') + (Number(ord.total_usd) ? 'U$S ' + fmt(ord.total_usd) : '') + '</div>' +
      '<div id="pvPdf" class="ped-sub">Armando el PDF…</div>' +
      '<div class="acciones" style="margin-top:12px"><button class="btn sec" onclick="IMP.prov()">Volver a Facturas</button></div>';
    ordenPdf(ord).then(function (bytes) {
      PROV.pdf = { bytes: bytes, nombre: 'Orden de pago ' + pdfNum(ord.numero) + '.pdf' };
      if ($('pvPdf')) $('pvPdf').innerHTML = '<div class="acciones"><button class="btn" onclick="IMP.provPdfMandar(true)">Compartir PDF</button><button class="btn sec" onclick="IMP.provPdfMandar(false)">Descargar</button></div>';
    }).catch(function (e) { if ($('pvPdf')) $('pvPdf').innerHTML = '<span style="color:var(--bad,#e5484d)">' + esc(e.message || e) + '</span>'; });
  }
  function pdfNum(n) { return ('000000' + n).slice(-6); }
  function pdfLib() {
    if (window.PDFLib) return Promise.resolve();
    return new Promise(function (ok, no) {
      var sc = document.createElement('script'); sc.src = 'vendor/pdf-lib.min.js?v=01-00'; sc.onload = ok;
      sc.onerror = function () { no(new Error('No pude bajar el armado de PDF: revisá la conexión')); }; document.head.appendChild(sc);
    });
  }
  function pdfAscii(t) { return String(t == null ? '' : t).replace(/[^\x20-\x7E -ÿ]/g, '?'); }
  function ordenPdf(ord) {
    return pdfLib().then(function () {
      var L = window.PDFLib, items = ord.detalle || [];
      return L.PDFDocument.create().then(function (doc) {
        return Promise.all([doc.embedFont(L.StandardFonts.Helvetica), doc.embedFont(L.StandardFonts.HelveticaBold)]).then(function (fs) {
          var f = fs[0], fb = fs[1], W = 595, H = 842, M = 40, pag = null, y = 0, gris = L.rgb(0.35, 0.4, 0.47), azul = L.rgb(0.12, 0.23, 0.37), linea = L.rgb(0.82, 0.86, 0.92);
          var corta = function (t, font, size, max) { t = pdfAscii(t); if (font.widthOfTextAtSize(t, size) <= max) return t; while (t.length > 1 && font.widthOfTextAtSize(t + '...', size) > max) t = t.slice(0, -1); return t + '...'; };
          var der = function (t, font, size, yy, color) { t = pdfAscii(t); pag.drawText(t, { x: W - M - font.widthOfTextAtSize(t, size), y: yy, size: size, font: font, color: color || L.rgb(0, 0, 0) }); };
          var nueva = function (primera) {
            pag = doc.addPage([W, H]); y = H - M;
            if (primera) {
              pag.drawText('ORDEN DE PAGO', { x: M, y: y - 16, size: 20, font: fb, color: azul });
              der('N° ' + pdfNum(ord.numero), fb, 16, y - 16, azul);
              pag.drawText('Fecha: ' + fecha(ord.fecha), { x: M, y: y - 36, size: 10, font: f, color: gris });
              der(items.length + ' comprobante' + (items.length === 1 ? '' : 's'), f, 10, y - 36, gris);
              y -= 54;
            } else { pag.drawText('Orden de pago N° ' + pdfNum(ord.numero) + ' (continuación)', { x: M, y: y - 10, size: 10, font: fb, color: azul }); y -= 28; }
            pag.drawLine({ start: { x: M, y: y }, end: { x: W - M, y: y }, thickness: 1, color: azul }); y -= 6;
          };
          nueva(true);
          items.forEach(function (x) {
            if (y < 110) nueva(false);
            var imp = x.importe_ars != null ? '$ ' + fmt(x.importe_ars) : 'U$S ' + fmt(x.importe_usd);
            pag.drawText(corta(x.emisor, fb, 10, W - 2 * M - 120), { x: M, y: y - 14, size: 10, font: fb });
            der(imp, fb, 10, y - 14);
            var l2 = [x.factura ? 'Factura ' + x.factura : '', x.fecha_doc || '', x.despacho ? 'Despacho ' + x.despacho : '', x.detalle || ''].filter(Boolean).join(' · ');
            if (l2) pag.drawText(corta(l2, f, 8.5, W - 2 * M), { x: M, y: y - 27, size: 8.5, font: f, color: gris });
            var l3 = [x.op ? 'OP ' + x.op : 'Sin OP', x.producto, x.concepto].filter(Boolean).join(' · ');
            pag.drawText(corta(l3, f, 8.5, W - 2 * M), { x: M, y: y - 39, size: 8.5, font: f, color: gris });
            y -= 48; pag.drawLine({ start: { x: M, y: y }, end: { x: W - M, y: y }, thickness: 0.5, color: linea });
          });
          if (y < 170) nueva(false);
          y -= 18;
          if (Number(ord.total_ars)) { pag.drawText('Total en pesos', { x: M, y: y, size: 11, font: fb }); der('$ ' + fmt(ord.total_ars), fb, 11, y); y -= 16; }
          if (Number(ord.total_usd)) { pag.drawText('Total en dólares', { x: M, y: y, size: 11, font: fb }); der('U$S ' + fmt(ord.total_usd), fb, 11, y); y -= 16; }
          y -= 60;
          [['Elaboró', M, M + 150], ['Autorizó', M + 190, M + 340]].forEach(function (s) {
            pag.drawLine({ start: { x: s[1], y: y }, end: { x: s[2], y: y }, thickness: 0.7, color: gris });
            pag.drawText(s[0], { x: s[1], y: y - 12, size: 9, font: f, color: gris });
          });
          return doc.save();
        });
      });
    });
  }
  function provPdfMandar(compartir) {
    if (!PROV.pdf) return;
    var blob = new Blob([PROV.pdf.bytes], { type: 'application/pdf' }), file = null;
    try { file = new File([blob], PROV.pdf.nombre, { type: 'application/pdf' }); } catch (e) { /* navegador viejo */ }
    if (compartir && file && navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: PROV.pdf.nombre }).catch(function () { /* canceló */ }); return; }
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = PROV.pdf.nombre; a.rel = 'noopener'; document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  // modificar o anular un pago ya confirmado
  function provPago(fid) {
    var f = (PROV.d || []).filter(function (x) { return x.id === fid; })[0]; if (!f) return;
    var o = (E.ops || []).filter(function (x) { return x.id === f.operacion_id; })[0] || {}, p = o.pedido || {}, dc = pvDoc(f), ord = f.orden_pago_id ? (PROV.ord || {})[f.orden_pago_id] : null;
    $('vImport').innerHTML = cabComex('') + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">Modificar pago</div>' +
      '<div style="background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;overflow-wrap:anywhere">' +
      '<div style="display:flex;justify-content:space-between;gap:8px"><b>' + esc(pvEmisor(f)) + '</b><b style="white-space:nowrap">' + (f.importe_ars != null ? '$ ' + fmt(f.importe_ars) : 'U$S ' + fmt(f.importe_usd)) + '</b></div>' +
      (dc.fa ? '<div class="ped-sub" style="margin:1px 0 0">Factura <b>' + esc(dc.fa) + '</b>' + (dc.fec ? ' · ' + esc(dc.fec) : '') + '</div>' : '') +
      (dc.desp ? '<div class="ped-sub" style="margin:1px 0 0">Despacho <b>' + esc(dc.desp) + '</b></div>' : '') +
      '<div class="ped-sub" style="margin:1px 0 0">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : 'Sin OP') + (p.producto ? ' · ' + esc(p.producto) : '') + ' · ' + esc(PVG[f.grupo] || f.grupo || '') + '</div>' +
      (ord ? '<div class="ped-sub" style="margin:1px 0 0">Orden de pago N° ' + pdfNum(ord.numero) + '</div>' : '') + '</div>' +
      dato('ppFec', 'Fecha de pago', f.fecha_pago, 'date') +
      '<div class="acciones" style="margin-top:12px"><button class="btn" onclick="IMP.provFecha(\'' + fid + '\')">Guardar fecha</button><button class="btn sec" onclick="IMP.provPintar()">Volver</button></div>' +
      '<div class="ped-sub" style="margin:16px 2px 6px">Si el pago no corresponde, el comprobante vuelve a Pendientes' + (ord ? ' y se saca de la orden de pago N° ' + pdfNum(ord.numero) : '') + '.</div>' +
      '<div class="acciones"><button class="btn sec" style="color:#e5484d;border-color:#e5484d" onclick="IMP.provAnular(\'' + fid + '\')">Anular pago</button></div>';
  }
  function provFecha(fid) {
    var f = (PROV.d || []).filter(function (x) { return x.id === fid; })[0], v = vv('ppFec'); if (!f) return;
    if (!v) { toast('Poné la fecha de pago'); return; }
    rest('facturas_nacionalizacion?id=eq.' + fid, { metodo: 'PATCH', cuerpo: { fecha_pago: v } })
      .then(function () { var antes = f.fecha_pago; f.fecha_pago = v; bitacora(f.operacion_id, 'fecha de pago modificada', { id: fid, antes: antes, ahora: v }); toast('Fecha guardada'); provPintar(); })
      .catch(function (e) { toast(e.message || e); });
  }
  function provAnular(fid) {
    var f = (PROV.d || []).filter(function (x) { return x.id === fid; })[0]; if (!f) return;
    if (!confirm('¿Anular este pago? El comprobante vuelve a Pendientes' + (f.orden_pago_id ? ' y se saca de su orden de pago' : '') + '.')) return;
    rest('rpc/anular_pago', { metodo: 'POST', cuerpo: { p_id: fid } })
      .then(function () { toast('Pago anulado'); prov(); }).catch(function (e) { toast(e.message || e); });
  }
  function provPintar(soloLista) {
    if (PROV.vista === 'ord') { provOrdPintar(soloLista); return; }
    var ops = {}; (E.ops || []).forEach(function (o) { ops[o.id] = o; });
    var q = norm(PROV.q), d = PROV.d || [], ed = can('fact.cargar');
    var l = d.filter(function (f) {
      if (PROV.est === 'pend' && f.pagado) return false;
      if (PROV.est === 'pag' && !f.pagado) return false;
      if (PROV.g && f.grupo !== PROV.g) return false;
      if (!q) return true;
      var o = ops[f.operacion_id] || {};
      return norm([pvEmisor(f), f.descripcion, o.op_numero, (o.pedido || {}).producto, PVG[f.grupo]].join(' ')).indexOf(q) >= 0;
    });
    var pend = 0, pendU = 0, nPend = 0, pag = 0; d.forEach(function (f) { if (f.pagado) pag++; else { nPend++; if (f.importe_ars != null) pend += Number(f.importe_ars); else pendU += Number(f.importe_usd || 0); } });
    var lista = l.slice(0, 200).map(function (f) {
      var o = ops[f.operacion_id] || {}, p = o.pedido || {}, dc = pvDoc(f), ord = f.orden_pago_id ? (PROV.ord || {})[f.orden_pago_id] : null;
      return '<div style="padding:9px 0;border-top:1px solid var(--line,#d5deea);display:flex;gap:10px;align-items:flex-start">' +
        (f.pagado ? '<span style="width:22px;flex:none;text-align:center;margin-top:1px">' + OKMARCA + '</span>' :
          '<input type="checkbox" style="width:22px;height:22px;margin-top:2px;flex:none"' + (PROV.sel[f.id] ? ' checked' : '') + (ed ? ' onchange="IMP.provSel(\'' + f.id + '\',this.checked)"' : ' disabled') + '>') +
        '<div style="flex:1;min-width:0;overflow-wrap:anywhere"><div style="display:flex;justify-content:space-between;gap:8px"><b>' + esc(pvEmisor(f)) + '</b><b style="white-space:nowrap">' + (f.importe_ars != null ? '$ ' + fmt(f.importe_ars) : 'U$S ' + fmt(f.importe_usd)) + '</b></div>' +
        (dc.fa ? '<div class="ped-sub" style="margin:1px 0 0">Factura <b>' + esc(dc.fa) + '</b>' + (dc.fec ? ' · ' + esc(dc.fec) : '') + '</div>' : '') +
        (dc.desp ? '<div class="ped-sub" style="margin:1px 0 0">Despacho <b>' + esc(dc.desp) + '</b></div>' : '') +
        (dc.resto ? '<div class="ped-sub" style="margin:1px 0 0">' + esc(dc.resto) + '</div>' : '') +
        '<div class="ped-sub" style="margin:1px 0 0;cursor:pointer" onclick="IMP.ficha(\'' + f.operacion_id + '\')">' + (o.op_numero ? 'OP ' + esc(o.op_numero) : 'Sin OP') + (p.producto ? ' · ' + esc(p.producto) : '') + ' · ' + esc(PVG[f.grupo] || f.grupo || '') +
        ' · <b style="color:' + (f.pagado ? 'var(--ok,#2e9e5b)' : 'var(--bad)') + '">' + (f.pagado ? 'Pagada' + (f.fecha_pago ? ' ' + esc(fecha(f.fecha_pago)) : '') : 'Pendiente') + '</b></div>' +
        (ord ? '<div class="ped-sub" style="margin:1px 0 0"><a href="#" style="color:#1E3A5F;font-weight:700" onclick="IMP.provOrdenPdf(\'' + ord.id + '\');return false">Orden de pago N° ' + pdfNum(ord.numero) + ' · ver PDF</a></div>' : '') + '</div>' +
        (f.pagado && ed ? '<button class="chip" style="flex:none;align-self:center;padding:3px 10px" onclick="IMP.provPago(\'' + f.id + '\')">Modificar</button>' : '') + '</div>';
    }).join('') + (l.length > 200 ? '<div class="ped-sub" style="padding:8px 0">Mostrando 200 de ' + l.length + '. Afiná la búsqueda.</div>' : '') + (l.length ? '' : '<div class="vacio">No hay facturas con ese filtro.</div>');
    if (soloLista && $('pvLista')) { $('pvLista').innerHTML = lista; provBarra(); return; }
    var sel = 'width:100%;margin:0 0 8px';
    $('vImport').innerHTML = cabComex('', provTabs()) + '<div style="display:flex;align-items:center;gap:8px;margin:4px 2px 2px"><div style="font-size:18px;font-weight:800;flex:1">Facturas</div>' +
      (ed ? '<button class="chip" style="padding:2px 11px;font-size:16px;text-transform:none" title="Agregar factura" aria-label="Agregar factura" onclick="IMP.provNueva()">＋</button>' : '') + '</div>' +
      '<div class="ped-sub" style="margin:0 2px 8px">' + nPend + ' pendiente' + (nPend === 1 ? '' : 's') + ' (' + (pend ? '$ ' + fmt(pend) : '') + (pend && pendU ? ' · ' : '') + (pendU ? 'U$S ' + fmt(pendU) : '') + (pend || pendU ? '' : '–') + ') · ' + pag + ' pagada' + (pag === 1 ? '' : 's') + '</div>' +
      '<input class="buscar" placeholder="Buscar proveedor, factura, OP o producto" value="' + esc(PROV.q) + '" oninput="IMP.provBuscar(this.value)" id="pvQ">' +
      '<div style="display:flex;gap:8px"><select style="' + sel + ';flex:1" onchange="IMP.provEst(this.value)"><option value="pend"' + (PROV.est === 'pend' ? ' selected' : '') + '>Pendientes</option><option value="pag"' + (PROV.est === 'pag' ? ' selected' : '') + '>Pagadas</option><option value="todas"' + (PROV.est === 'todas' ? ' selected' : '') + '>Todas</option></select>' +
      '<select style="' + sel + ';flex:1" onchange="IMP.provGrupo(this.value)"><option value="">Todos los conceptos</option>' + Object.keys(PVG).map(function (k) { return '<option value="' + k + '"' + (PROV.g === k ? ' selected' : '') + '>' + esc(PVG[k]) + '</option>'; }).join('') + '</select></div>' +
      '<div id="pvLista">' + lista + '</div><div id="pvBarra" style="position:sticky;bottom:8px;z-index:3;margin-top:8px"></div>';
    provBarra();
  }
  // sub-solapas de Facturas: Facturas | Órdenes de pago
  function provTabs() {
    return solapasLinea([['fact', 'Facturas'], ['ord', 'Órdenes de pago']], PROV.vista, function (k) { return "IMP.provVista('" + k + "')"; });
  }
  function provOrdAbrir(id) { PROV.ordAb[id] = !PROV.ordAb[id]; provOrdPintar(true); }
  function provVista(v) { PROV.vista = v; provPintar(); }
  function provOrdBuscar(v) { PROV.oq = v; provOrdPintar(true); }
  function provOrdLista() {
    var q = norm(PROV.oq), ops = {}; (E.ops || []).forEach(function (o) { ops[o.id] = o; });
    var l = Object.keys(PROV.ord || {}).map(function (k) { return PROV.ord[k]; }).sort(function (a, b) { return b.numero - a.numero; }).filter(function (o) {
      if (!q) return true;
      return norm(pdfNum(o.numero) + ' ' + o.numero + ' ' + fecha(o.fecha) + ' ' + (o.detalle || []).map(function (x) { return [x.emisor, x.factura, x.op, x.concepto, x.producto, x.detalle].join(' '); }).join(' ')).indexOf(q) >= 0;
    });
    return l.length ? l.map(function (o) {
      var d = o.detalle || [], tot = (Number(o.total_ars) ? '$ ' + fmt(o.total_ars) : '') + (Number(o.total_ars) && Number(o.total_usd) ? ' · ' : '') + (Number(o.total_usd) ? 'U$S ' + fmt(o.total_usd) : '');
      return '<div style="padding:10px 0;border-top:1px solid var(--line,#d5deea)"><div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">' +
        '<div style="min-width:0"><b>Orden de pago N° ' + pdfNum(o.numero) + '</b><div class="ped-sub" style="margin:1px 0 0">' + esc(fecha(o.fecha)) + ' · ' + d.length + ' comprobante' + (d.length === 1 ? '' : 's') + '</div></div>' +
        '<div style="text-align:right;flex:none"><b style="white-space:nowrap">' + tot + '</b><div style="margin-top:4px"><button class="chip" style="padding:3px 10px" onclick="IMP.provOrdenPdf(\'' + o.id + '\')">Ver PDF</button></div></div></div>' +
        (d.length ? '<div class="ped-sub" style="margin:6px 0 0;color:var(--accent,#3f5a80);cursor:pointer;font-weight:700" onclick="IMP.provOrdAbrir(\'' + o.id + '\')">' + d.length + ' comprobante' + (d.length === 1 ? '' : 's') + (PROV.ordAb[o.id] ? ' ▲' : ' ▼') + '</div>' : '') +
        (!PROV.ordAb[o.id] ? '' : d.map(function (x) {
          var imp = Number(x.importe_ars) ? '$ ' + fmt(x.importe_ars) : 'U$S ' + fmt(x.importe_usd);
          return '<div class="ped-sub" style="margin:3px 0 0;display:flex;justify-content:space-between;gap:8px;overflow-wrap:anywhere"><span>' + esc([x.emisor, x.factura ? 'FA ' + x.factura : '', x.op ? 'OP ' + x.op : '', x.concepto].filter(Boolean).join(' · ')) + '</span><span style="white-space:nowrap">' + imp + '</span></div>';
        }).join('')) + '</div>';
    }).join('') : '<div class="vacio">No hay órdenes de pago' + (q ? ' con ese filtro' : ' todavía') + '.</div>';
  }
  function provOrdPintar(soloLista) {
    if (soloLista && $('poLista')) { $('poLista').innerHTML = provOrdLista(); return; }
    var n = Object.keys(PROV.ord || {}).length;
    $('vImport').innerHTML = cabComex('', provTabs()) + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">Órdenes de pago</div>' +
      '<div class="ped-sub" style="margin:0 2px 8px">' + n + ' orden' + (n === 1 ? '' : 'es') + ' de pago</div>' +
      '<input class="buscar" placeholder="Buscar N° de orden, proveedor, factura u OP" value="' + esc(PROV.oq) + '" oninput="IMP.provOrdBuscar(this.value)" id="poQ">' +
      '<div id="poLista">' + provOrdLista() + '</div>';
  }
  // alta manual de una factura desde la solapa Facturas (operación con buscador, concepto, emisor, N°, fecha, detalle e importe)
  var PN = { op: null };
  function provNueva() {
    PN.op = null;
    var hoy = new Date().toISOString().slice(0, 10);
    $('vImport').innerHTML = cabComex('') + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">Agregar factura</div>' +
      '<div class="sub">Operación</div><div id="pnOpSel"></div><input id="pnOpQ" type="search" autocomplete="off" placeholder="Escribí número, producto, proveedor o código…" oninput="IMP.provNuevaOp()" style="width:100%"><div id="pnOpLista"></div>' +
      '<div class="sub">Concepto</div><select id="pnGrupo" style="width:100%">' + Object.keys(PVG).map(function (k) { return '<option value="' + k + '"' + (k === 'deposito' ? ' selected' : '') + '>' + esc(PVG[k]) + '</option>'; }).join('') + '</select>' +
      dato('pnEmi', 'Emisor (ej. Cám. Com. Ext.)', '') + dato('pnNro', 'N° de factura (ej. C 0013-00079766)', '') + dato('pnFec', 'Fecha de la factura', hoy, 'date') +
      dato('pnDet', 'Detalle (ej. almacenaje, conoc. UY184620261518)', '') +
      '<div class="sub">Moneda del importe</div><select id="pnMon" style="width:100%"><option value="ars">Pesos ($)</option><option value="usd">Dólares (U$S)</option></select>' +
      dato('pnImp', 'Importe', '', 'number') + dato('pnCot', 'Cotización ($ por U$S, solo si es en dólares)', '', 'number') +
      '<div class="ped-sub">El pago se registra después, desde esta misma solapa, con la orden de pago.</div>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.provNuevaGuardar()">Guardar</button><button class="btn sec" onclick="IMP.prov()">Cancelar</button></div>';
    provNuevaOp();
  }
  function provNuevaOp() {
    var inp = $('pnOpQ'), t = norm(inp ? inp.value : '').split(/\s+/).filter(Boolean), sel = $('pnOpSel'), lis = $('pnOpLista'); if (!sel || !lis) return;
    var o = cajaOp(PN.op);
    sel.innerHTML = o ? '<div class="ped-sub" style="margin:4px 0"><b>' + esc(cajaOpTxt(o) + ((o.pedido || {}).producto ? ' · ' + o.pedido.producto : '')) + '</b> <a href="#" onclick="IMP.provNuevaElegir(\'\');return false" style="margin-left:8px">quitar</a></div>' : '';
    var vig = function (k) { return !(k.estado && k.estado.es_final); };
    var r = (E.ops || []).filter(function (k) {
      if (!t.length) return vig(k);
      var h = norm(cajaOpTxt(k) + ' ' + (k.op_numero || '') + ' ' + ((k.pedido || {}).producto || '') + ' ' + ((k.pedido || {}).codigo_interno || '') + ' ' + (((k.pedido || {}).proveedor || {}).nombre || ''));
      return t.every(function (w) { return h.indexOf(w) >= 0; });
    }).sort(function (a, b) {
      if (t.length && vig(a) !== vig(b)) return vig(a) ? -1 : 1;
      return String(b.op_numero || '').localeCompare(String(a.op_numero || ''), 'es', { numeric: true });
    });
    var tot = r.length; r = r.slice(0, t.length ? 8 : 12);
    lis.innerHTML = r.length ? r.map(function (k) {
      return '<div class="ped" style="padding:8px 10px;cursor:pointer" onclick="IMP.provNuevaElegir(\'' + k.id + '\')">' + esc(cajaOpTxt(k) + ((k.pedido || {}).producto ? ' · ' + k.pedido.producto : '') + (((k.pedido || {}).proveedor || {}).nombre ? ' · ' + k.pedido.proveedor.nombre : '')) +
        (k.estado && k.estado.nombre ? ' <span class="ped-sub" style="margin:0">· ' + esc(k.estado.nombre) + '</span>' : '') + '</div>';
    }).join('') + (tot > r.length ? '<div class="ped-sub" style="margin:4px 0">Hay ' + (tot - r.length) + ' más: escribí para filtrar</div>' : '') : '<div class="ped-sub" style="margin:6px 0">Sin coincidencias</div>';
  }
  function provNuevaElegir(id) { PN.op = id || null; var i = $('pnOpQ'); if (i) i.value = ''; provNuevaOp(); }
  function provNuevaGuardar() {
    if (!PN.op) { toast('Elegí la operación'); return; }
    var imp = Number(vv('pnImp')); if (!(imp > 0)) { toast('Poné el importe'); return; }
    var usd = vv('pnMon') === 'usd', cot = vv('pnCot') === '' ? null : Number(vv('pnCot'));
    if (usd && !(cot > 0)) { toast('Poné la cotización para pasar los dólares a pesos'); return; }
    var fe = vv('pnFec'), fx = fe ? fe.slice(8, 10) + '/' + fe.slice(5, 7) + '/' + fe.slice(0, 4) : '', nro = (vv('pnNro') || '').trim(), emi = (vv('pnEmi') || '').trim(), det = (vv('pnDet') || '').trim();
    var desc = [((emi ? emi + ' ' : '') + (nro ? 'FA ' + nro : '')).trim(), fx, det].filter(Boolean).join(' · ') || 'Factura';
    var c = { operacion_id: PN.op, grupo: vv('pnGrupo'), descripcion: desc, pagado: false, creado_por: ses && ses.uid,
      importe_usd: usd ? imp : 0, cotizacion: usd ? cot : null, importe_ars: usd ? Math.round(imp * cot * 100) / 100 : imp };
    rest('facturas_nacionalizacion', { metodo: 'POST', cuerpo: c })
      .then(function () { bitacora(PN.op, 'factura agregada', { grupo: c.grupo, descripcion: desc }); toast('Factura guardada'); prov(); })
      .catch(function (e) { toast(e.message || e); });
  }
  // solapa Proveedores del exterior: datos de contacto de cada proveedor de la mercadería
  var PX = { d: null, q: '' };
  var PXC = [['pais', 'País'], ['contacto', 'Contacto'], ['email', 'Email'], ['telefono', 'Teléfono'], ['tax_id', 'Tax ID'], ['domicilio', 'Domicilio'], ['web', 'Web'], ['notas', 'Notas']];
  function pext() {
    E.sol = 'pext'; PX.q = '';
    $('vImport').innerHTML = '<div class="vacio">Cargando proveedores…</div>';
    rest('proveedores?select=id,nombre,pais,contacto,email,telefono,tax_id,domicilio,web,notas&order=nombre&limit=2000')
      .then(function (r) { PX.d = r || []; pextPintar(); })
      .catch(function (e) { $('vImport').innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion' ? 'Cerrá sesión y volvé a entrar para conectar Comex.' : (e.message || e)) + '</div>'; });
  }
  function pextBuscar(v) { PX.q = v; pextPintar(true); }
  function pextLista() {
    var q = norm(PX.q), ed = !!can('prov.editar');
    var l = (PX.d || []).filter(function (x) { return !q || norm(PXC.map(function (c) { return x[c[0]]; }).concat([x.nombre]).join(' ')).indexOf(q) >= 0; });
    return (l.length ? l.map(function (x) {
      var lin = PXC.filter(function (c) { return x[c[0]]; }).map(function (c) {
        return '<div class="ped-sub" style="margin:1px 0 0"><span style="color:#5b7fa8">' + c[1] + ':</span> ' + esc(x[c[0]]) + '</div>'; }).join('');
      return '<div style="padding:10px 0;border-top:1px solid var(--line,#d5deea);display:flex;gap:8px;align-items:flex-start"><div style="flex:1;min-width:0;overflow-wrap:anywhere"><b>' + esc(x.nombre) + '</b>' +
        (lin || '<div class="ped-sub" style="margin:1px 0 0;font-style:italic">Sin datos cargados</div>') + '</div>' +
        '<button class="chip" style="flex:none;padding:3px 10px" title="Compartir contacto" aria-label="Compartir contacto" onclick="IMP.pextCompartir(\'' + x.id + '\')">⇪</button>' +
        (ed ? '<button class="chip" style="flex:none;padding:3px 10px" title="Editar" aria-label="Editar" onclick="IMP.pextEditar(\'' + x.id + '\')">✎</button>' : '') + '</div>';
    }).join('') : '<div class="vacio">No hay proveedores con ese filtro.</div>');
  }
  function pextPintar(soloLista) {
    if (soloLista && $('pxLista')) { $('pxLista').innerHTML = pextLista(); return; }
    var sin = (PX.d || []).filter(function (x) { return !x.tax_id || !x.domicilio; }).length;
    $('vImport').innerHTML = cabComex('') + '<div style="display:flex;align-items:center;gap:8px;margin:4px 2px 2px"><div style="font-size:18px;font-weight:800;flex:1">Proveedores del exterior</div>' +
      (can('prov.editar') ? '<button class="chip" style="padding:2px 11px;font-size:16px;text-transform:none" title="Agregar proveedor" aria-label="Agregar proveedor" onclick="IMP.pextEditar(\'\')">＋</button>' : '') + '</div>' +
      '<div class="ped-sub" style="margin:0 2px 8px">' + (PX.d || []).length + ' proveedores · ' + sin + ' sin tax ID o domicilio</div>' +
      '<input class="buscar" placeholder="Buscar proveedor, país, tax ID o contacto" value="' + esc(PX.q) + '" oninput="IMP.pextBuscar(this.value)" id="pxQ">' +
      '<div id="pxLista">' + pextLista() + '</div>';
  }
  // compartir el contacto del proveedor (hoja de compartir del teléfono; si no existe, se copia al portapapeles)
  function pextCompartir(id) {
    var x = (PX.d || []).filter(function (p) { return p.id === id; })[0]; if (!x) return;
    var txt = x.nombre + '\n' + PXC.filter(function (c) { return x[c[0]] && c[0] !== 'notas'; }).map(function (c) { return c[1] + ': ' + x[c[0]]; }).join('\n');
    var copiar = function () {
      var ok = function () { toast('Contacto copiado'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(ok, function () { toast('No se pudo copiar'); });
      else { var t = document.createElement('textarea'); t.value = txt; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); ok(); } catch (e) { toast('No se pudo copiar'); } document.body.removeChild(t); }
    };
    if (navigator.share) navigator.share({ title: x.nombre, text: txt }).catch(function (e) { if (e && e.name !== 'AbortError') copiar(); });
    else copiar();
  }
  function pextEditar(id) {
    var x = (PX.d || []).filter(function (p) { return p.id === id; })[0], nuevo = !x; if (nuevo) x = {};
    $('vImport').innerHTML = cabComex('') + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">' + (nuevo ? 'Nuevo proveedor' : 'Editar proveedor') + '</div>' +
      dato('pxNom', 'Nombre', x.nombre) + PXC.map(function (c) {
        return c[0] === 'notas' ? '<div class="sub">Notas</div><textarea id="px_notas" rows="3" style="width:100%">' + esc(x.notas || '') + '</textarea>' : dato('px_' + c[0], c[1], x[c[0]]);
      }).join('') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.pextGuardar(\'' + id + '\')">Guardar</button><button class="btn sec" onclick="IMP.pextPintar()">Cancelar</button></div>';
  }
  function pextGuardar(id) {
    var nom = (vv('pxNom') || '').toUpperCase(); if (!nom) { toast('Poné el nombre del proveedor'); return; }
    var c = { nombre: nom }; PXC.forEach(function (k) { c[k[0]] = nul(vv('px_' + k[0])); });
    var q = id ? rest('proveedores?id=eq.' + id, { metodo: 'PATCH', cuerpo: c }) : rest('proveedores', { metodo: 'POST', cuerpo: c });
    q.then(function () { toast('Guardado'); pext(); }).catch(function (e) { toast(e.message || e); });
  }
  // ------------------------------------------------------------ solapa Requerimientos (Aduana): notificaciones, documentación pedida y respuestas
  var RQ = { d: null, ds: null, tab: 'abiertos', id: null, arch: null };
  var RQ_DOCS = [['lista_precios', 'Lista de precios'], ['detalle', 'Detalle técnico'], ['export_permit', 'Export permit'], ['factura_proveedor', 'Factura proveedor'], ['transferencia', 'Transferencia bancaria'],
    ['lista_empaque', 'Lista de empaque'], ['factura_flete', 'Factura de flete'], ['seguro', 'Seguro'], ['despacho_importacion', 'Despacho de importación']];
  function reqDias(f) { if (!f) return null; var p = f.split('-'); return Math.round((new Date(+p[0], +p[1] - 1, +p[2]) - new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate())) / 86400000); }
  function reqNom(r) { return 'Requerimiento ' + r.numero + (r.etiqueta ? ' (' + r.etiqueta + ')' : ''); }
  function req() {
    E.sol = 'req'; RQ.id = null;
    $('vImport').innerHTML = '<div class="vacio">Cargando requerimientos…</div>';
    Promise.all([rest('requerimientos?select=*&order=numero.desc,etiqueta.desc.nullsfirst&limit=500'), rest('requerimiento_despachos?select=*&order=despacho_numero&limit=2000')])
      .then(function (r) { RQ.d = r[0] || []; RQ.ds = r[1] || []; reqPintar(); })
      .catch(function (e) { $('vImport').innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion' ? 'Cerrá sesión y volvé a entrar para conectar Comex.' : (e.message || e)) + '</div>'; });
  }
  function reqTab(t) { RQ.tab = t; reqPintar(); }
  function reqDocsListos(d) { var n = 0, t = 0; if (!d.docs) return null; RQ_DOCS.forEach(function (k) { if (d.docs[k[0]]) { t++; if (d.docs[k[0]] === 'OK') n++; } }); return [n, t]; }
  function reqEtq(txt, tono) {
    var c = tono === 'r' ? ['#fdecec', '#9b2c2c'] : tono === 'a' ? ['#fff4dc', '#8a5a00'] : tono === 'v' ? ['#e6f4ea', '#1e6b3a'] : ['#eef2f7', '#5b6b80'];
    return '<span style="font-size:12px;background:' + c[0] + ';color:' + c[1] + ';padding:2px 8px;border-radius:8px;white-space:nowrap">' + txt + '</span>';
  }
  function reqVencEtq(r) {
    if (r.estado !== 'abierto') return reqEtq('respondido', 'v');
    var n = reqDias(r.vencimiento); if (n === null) return reqEtq('sin vencimiento', 'a');
    return n < 0 ? reqEtq('vencido hace ' + (-n) + ' d', 'r') : reqEtq(n === 0 ? 'vence hoy' : 'vence en ' + n + ' d', n <= 5 ? 'r' : 'a');
  }
  function reqPintar() {
    if (RQ.id) { reqFicha(); return; }
    var abiertos = RQ.d.filter(function (r) { return r.estado === 'abierto'; }), resp = RQ.d.filter(function (r) { return r.estado !== 'abierto'; });
    var items = [['abiertos', 'Abiertos (' + abiertos.length + ')'], ['respondidos', 'Respondidos (' + resp.length + ')'], ['todos', 'Todos'], ['docs', 'Documentación']];
    var h = cabComex('') + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">Requerimientos de Aduana</div>' + solapasLinea(items, RQ.tab, function (k) { return "IMP.reqTab('" + k + "')"; });
    if (RQ.tab === 'docs') {
      var l = RQ.ds.filter(function (d) { return d.docs; });
      h += '<div class="ped-sub" style="margin:0 2px 8px">Control de la planilla: lo que falta presentar por despacho</div>' + (l.length ? l.map(function (d) {
        var c = reqDocsListos(d), falta = RQ_DOCS.filter(function (k) { return d.docs[k[0]] && d.docs[k[0]] !== 'OK'; }).map(function (k) { return k[1] + (d.docs[k[0]] === 'VER' ? ' (ver)' : ''); });
        return '<div style="padding:10px 0;border-top:1px solid var(--line,#d5deea)"><div style="display:flex;gap:8px;justify-content:space-between"><b>' + esc(d.despacho_numero) + '</b>' + reqEtq(c[0] + ' de ' + c[1] + ' listos', c[0] === c[1] ? 'v' : 'a') + '</div>' +
          '<div class="ped-sub" style="margin:2px 0 0">' + (d.op_texto ? 'OP ' + esc(d.op_texto) + ' · ' : '') + esc(d.descripcion || '') + '</div>' +
          (falta.length ? '<div class="ped-sub" style="margin:2px 0 0;color:#9b2c2c">Falta: ' + esc(falta.join(', ')) + '</div>' : '') + '</div>';
      }).join('') : '<div class="vacio">Sin datos de documentación.</div>');
    } else {
      var lista = RQ.tab === 'abiertos' ? abiertos : RQ.tab === 'respondidos' ? resp : RQ.d;
      h += lista.length ? lista.map(function (r) {
        var ds = RQ.ds.filter(function (d) { return d.requerimiento_id === r.id; });
        return '<div onclick="IMP.reqAbrir(\'' + r.id + '\')" style="padding:10px 0;border-top:1px solid var(--line,#d5deea);cursor:pointer"><div style="display:flex;gap:8px;justify-content:space-between;align-items:center"><b>' + esc(reqNom(r)) + '</b>' + reqVencEtq(r) + '</div>' +
          '<div class="ped-sub" style="margin:2px 0 0">' + (r.notificado ? 'Cargado el ' + fecha(r.notificado) + ' · ' : '') + ds.length + ' despacho' + (ds.length === 1 ? '' : 's') + '</div>' +
          (ds.length ? '<div class="ped-sub" style="margin:2px 0 0;overflow-wrap:anywhere">' + ds.map(function (d) { return esc(d.despacho_numero); }).join(' · ') + '</div>' : '') + '</div>';
      }).join('') : '<div class="vacio">No hay requerimientos en esta lista.</div>';
    }
    $('vImport').innerHTML = h;
  }
  function reqAbrir(id) { RQ.id = id; RQ.arch = null; reqFicha(); reqArchivos(); }
  function reqVolver() { RQ.id = null; reqPintar(); }
  function reqFicha() {
    var r = RQ.d.filter(function (x) { return x.id === RQ.id; })[0]; if (!r) { reqVolver(); return; }
    var ed = can('imp.archivos'), ds = RQ.ds.filter(function (d) { return d.requerimiento_id === r.id; });
    var fila = function (a, b) { return '<div style="display:flex;justify-content:space-between;gap:10px;padding:3px 0;font-size:14px"><span class="ped-sub" style="margin:0">' + a + '</span><span style="text-align:right">' + b + '</span></div>'; };
    var h = cabComex('') + '<div style="display:flex;align-items:center;gap:8px;margin:4px 2px"><button class="chip" style="padding:3px 10px" onclick="IMP.reqVolver()" aria-label="Volver">‹</button><div style="font-size:18px;font-weight:800;flex:1">' + esc(reqNom(r)) + '</div>' + reqVencEtq(r) + '</div>' +
      '<div style="padding:6px 2px">' + fila('Cargado en Drive', r.notificado ? fecha(r.notificado) : '—') +
      fila('Vencimiento', ed ? '<input type="date" id="rqVenc" value="' + esc(r.vencimiento || '') + '" onchange="IMP.reqGuardar(\'vencimiento\',this.value)" style="width:auto">' : (r.vencimiento ? fecha(r.vencimiento) : '—')) +
      fila('Estado', ed ? '<button class="chip" onclick="IMP.reqEstado()">' + (r.estado === 'abierto' ? 'Abierto · marcar respondido' : 'Respondido · reabrir') + '</button>' : esc(r.estado)) + '</div>' +
      '<div class="sub">Notas</div>' + (ed ? '<textarea id="rqNotas" rows="2" style="width:100%" onchange="IMP.reqGuardar(\'notas\',this.value)">' + esc(r.notas || '') + '</textarea>' : '<div class="ped-sub">' + esc(r.notas || '—') + '</div>') +
      '<div class="sub" style="margin-top:10px">Archivos</div><div id="rqArch"><div class="vacio">Cargando archivos…</div></div>' +
      (ed ? '<div class="acciones" style="margin-top:8px"><button class="btn sec" onclick="IMP.reqSubir()">Subir respuesta</button></div><input type="file" id="rqFile" style="display:none" onchange="IMP.reqSubido(this)">' : '') +
      (ds.length ? '<div class="sub" style="margin-top:12px">Despachos</div>' + ds.map(function (d) {
        var c = reqDocsListos(d);
        return '<div style="padding:7px 0;border-top:1px solid var(--line,#d5deea)"><b>' + esc(d.despacho_numero) + '</b>' + (d.op_texto ? ' · OP ' + esc(d.op_texto) : '') + (c ? ' ' + reqEtq(c[0] + ' de ' + c[1], c[0] === c[1] ? 'v' : 'a') : '') + '</div>'; }).join('') : '');
    $('vImport').innerHTML = h; reqArchPintar();
  }
  function reqArchivos() {
    var id = RQ.id;
    acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/requerimientos-archivos', { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'listar', requerimiento_id: id }) });
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'No pude traer los archivos'); return j; }); })
      .then(function (j) { if (RQ.id === id) { RQ.arch = j.archivos || []; reqArchPintar(); } })
      .catch(function (e) { if (RQ.id === id) { RQ.arch = { error: e.message || String(e) }; reqArchPintar(); } });
  }
  function reqArchPintar() {
    var c = $('rqArch'); if (!c) return;
    if (!RQ.arch) { c.innerHTML = '<div class="vacio">Cargando archivos…</div>'; return; }
    if (RQ.arch.error) { c.innerHTML = '<div class="vacio">' + esc(RQ.arch.error) + '</div>'; return; }
    c.innerHTML = RQ.arch.length ? RQ.arch.map(function (a, i) {
      return '<a href="#" onclick="IMP.reqArchivo(' + i + ');return false" style="display:flex;gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--line,#d5deea);color:inherit;text-decoration:none"><span style="flex:1;min-width:0;overflow-wrap:anywhere">' + esc(a.nombre) +
        (a.despacho ? '<div class="ped-sub" style="margin:0">Despacho ' + esc(a.despacho) + '</div>' : '') + '</span><span style="color:var(--accent,#3f5a80)">Ver ›</span></a>'; }).join('') : '<div class="ped-sub">La carpeta no tiene archivos.</div>';
  }
  function reqArchivo(i) {
    var a = RQ.arch && RQ.arch[i]; if (!a || !RQ.id) return;
    toast('Abriendo…'); var id = RQ.id;
    acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/requerimientos-archivos', { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'descargar', requerimiento_id: id, file_id: a.id }) });
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'No pude abrir el archivo'); });
      var nom = decodeURIComponent(r.headers.get('X-Nombre') || a.nombre), mime = r.headers.get('X-Mime') || a.mime || '';
      return r.blob().then(function (b) { docVisor(new Blob([b], { type: mime || b.type }), nom, mime || b.type); });
    }).catch(function (e) { toast(e.message || e); });
  }
  function reqSubir() { var f = $('rqFile'); if (f) f.click(); }
  function reqSubido(inp) {
    var f = inp.files && inp.files[0]; if (!f || !RQ.id) return;
    if (f.size > 12 * 1024 * 1024) { toast('El archivo supera los 12 MB'); inp.value = ''; return; }
    toast('Subiendo…'); var id = RQ.id, rd = new FileReader();
    rd.onload = function () {
      var b64 = String(rd.result).split(',')[1] || '';
      acceso().then(function (tok) {
        return fetch(CONFIG.supabase_url + '/functions/v1/requerimientos-archivos', { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
          body: JSON.stringify({ accion: 'subir', requerimiento_id: id, nombre: f.name, mime: f.type, b64: b64 }) });
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'No se pudo subir'); }); })
        .then(function () { toast('Archivo subido'); inp.value = ''; RQ.arch = null; reqArchPintar(); reqArchivos(); })
        .catch(function (e) { toast(e.message || e); inp.value = ''; });
    };
    rd.readAsDataURL(f);
  }
  function reqGuardar(campo, valor) {
    var r = RQ.d.filter(function (x) { return x.id === RQ.id; })[0]; if (!r) return;
    var c = {}; c[campo] = valor === '' ? null : valor; c.actualizado_en = new Date().toISOString();
    rest('requerimientos?id=eq.' + r.id, { metodo: 'PATCH', cuerpo: c }).then(function () { r[campo] = c[campo]; toast('Guardado'); }).catch(function (e) { toast(e.message || e); });
  }
  function reqEstado() {
    var r = RQ.d.filter(function (x) { return x.id === RQ.id; })[0]; if (!r) return;
    var nuevo = r.estado === 'abierto' ? 'respondido' : 'abierto';
    rest('requerimientos?id=eq.' + r.id, { metodo: 'PATCH', cuerpo: { estado: nuevo, respondido_en: nuevo === 'respondido' ? new Date().toISOString().slice(0, 10) : null, actualizado_en: new Date().toISOString() } })
      .then(function () { r.estado = nuevo; toast(nuevo === 'respondido' ? 'Marcado como respondido' : 'Reabierto'); reqFicha(); reqArchPintar(); }).catch(function (e) { toast(e.message || e); });
  }
  // solapa Autorizaciones: todo lo que llegó por mail y espera confirmación (envíos al exterior, facturas y despachos)
  function aut() { E.sol = 'aut'; $('vImport').innerHTML = '<div class="vacio">Cargando autorizaciones…</div>'; caja(); }
  function autPintar() {
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;min-width:0;overflow-wrap:anywhere';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px';
    var n = (CJ.pend || []).length + (CJ.fpend || []).length + (DPEND || []).length + (CJ.vista || []).length;
    var h = cabComex('') + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">Autorizaciones</div>' +
      '<div class="ped-sub" style="margin:0 2px 6px">' + (n ? n + ' pendiente' + (n === 1 ? '' : 's') + ' de confirmar' : 'Todo al día') + '</div>' + pendHtml(rec, tit);
    if (!n) h += '<div class="vacio">No hay envíos, facturas ni despachos por confirmar.</div>';
    $('vImport').innerHTML = h;
  }
  function cajaCuenta(id) { CJ.cuenta = id; CJ.mes = ''; CJ.q = ''; cajaCargar().catch(function (e) { toast(e.message || e); }); }
  function cajaMes(v) { CJ.mes = v; CJ.n = 80; cajaPintar(); }
  function cajaBuscar(v) { CJ.q = v; CJ.n = 80; cajaPintar(); }
  function cajaMas() { CJ.n += 80; cajaPintar(); }
  function cajaPintar() {
    if (E.sol === 'aut') return autPintar();
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;min-width:0;overflow-wrap:anywhere';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px';
    var cu = CJ.cuentas.filter(function (x) { return x.id === CJ.cuenta; })[0] || {};
    var meses = {}, saldo = 0;
    CJ.movs.forEach(function (m) { meses[m.fecha.slice(0, 7)] = 1; saldo += Number(m.importe); });
    var q = norm(CJ.q);
    var lista = CJ.movs.filter(function (m) {
      if (CJ.mes && m.fecha.slice(0, 7) !== CJ.mes) return false;
      if (!q) return true;
      var o = cajaOp(m.operacion_id);
      return norm(m.detalle + ' ' + cajaOpTxt(o) + ' ' + (o && o.pedido ? o.pedido.producto || '' : '')).indexOf(q) >= 0;
    });
    var t = { ingreso: 0, egreso: 0, comision: 0, ajuste: 0 };
    lista.forEach(function (m) { t[m.tipo] = (t[m.tipo] || 0) + Number(m.importe); });
    E.sol = 'caja';
    var bt = 'background:var(--card,#fff);color:#1E3A5F;border:1px solid var(--line,#d5deea);border-radius:8px;padding:4px 12px;cursor:pointer;line-height:1.2';
    var acc = (E.perm.dinero ? '<button type="button" title="Generar un PDF de la caja en un período" aria-label="PDF" style="' + bt + ';font-size:13px;font-weight:700" onclick="IMP.cajaPdf()">PDF</button>' : '') +
        (can('caja.mover') ? '<button type="button" title="Nuevo movimiento" aria-label="Nuevo movimiento" style="' + bt + ';font-size:22px;padding:0 12px" onclick="IMP.cajaEditar(\'\')">＋</button>' : '');
    var h = cabComex('') + solapas('caja');
    h += '<div style="' + rec + '"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px"><div style="' + tit + ';margin:0">Cuenta</div><div style="display:flex;gap:6px">' + acc + '</div></div>' +
      cb('cjCuS', CJ.cuentas.map(function (c) { return { v: c.id, t: c.nombre + ' · ' + fmt(CJ.saldos[c.id] || 0) + ' ' + c.moneda }; }), CJ.cuenta, "IMP.cajaCuenta(document.getElementById('cjCuS').value)") +
      '<div style="font-size:22px;font-weight:800;margin-top:8px;color:' + (saldo < 0 ? 'var(--bad,#e5484d)' : 'inherit') + '">' + fmt(saldo) + ' ' + esc(cu.moneda || 'USD') + '</div>' +
      '<div class="ped-sub" style="margin:2px 0 0">Saldo de la cuenta · ' + CJ.movs.length + ' movimientos</div></div>';
    h += '<input class="buscar" placeholder="Buscar detalle, OP o producto" value="' + esc(CJ.q) + '" oninput="IMP.cajaBuscar(this.value)" id="cjQ">' +
      '<select style="width:100%;margin:6px 0" onchange="IMP.cajaMes(this.value)"><option value="">Todos los meses</option>' +
      Object.keys(meses).sort().reverse().map(function (k) { return '<option value="' + k + '"' + (CJ.mes === k ? ' selected' : '') + '>' + k.slice(5) + '/' + k.slice(0, 4) + '</option>'; }).join('') + '</select>' +
      '<div class="ped-sub" style="margin:0 0 6px">' + (CJ.mes || q ? 'En este filtro: ' : 'Totales: ') + 'ingresos ' + fmt(t.ingreso) + ' · egresos ' + fmt(-t.egreso) + ' · comisiones ' + fmt(-t.comision) + (t.ajuste ? ' · ajustes ' + fmt(t.ajuste) : '') + '</div>';
    // los movimientos nuevos de un mismo envío (ingreso, pago, gastos) se muestran juntos; los relevados del Excel quedan sueltos
    var fila = function (m, dentro) {
      var v = Number(m.importe), o = cajaOp(m.operacion_id);
      return '<div class="pedido" onclick="IMP.cajaEditar(\'' + m.id + '\')" style="cursor:pointer' + (dentro ? ';margin:4px 0' : '') + '">' +
        '<div class="ped-top"><span class="ped-nom" style="font-size:14px">' + esc(m.detalle) + '</span>' +
        '<span style="font-weight:800;white-space:nowrap;color:' + (v < 0 ? 'var(--bad,#e5484d)' : 'var(--ok,#2e9e5b)') + '">' + (v > 0 ? '+' : '') + fmt(v) + '</span></div>' +
        '<div class="ped-sub">' + esc(fecha(m.fecha)) + ' · ' + esc((CJ_TIPOS.filter(function (k) { return k[0] === m.tipo; })[0] || ['', m.tipo])[1]) +
        (o ? ' · <b>' + esc(cajaOpTxt(o)) + '</b>' : '') + (m.pago_id ? ' · pago' : '') + (m.tipo_cambio ? ' · TC ' + fmt(m.tipo_cambio) : '') + (m.comprobante_url ? ' · <span role="button" title="Ver comprobante" aria-label="Ver comprobante" onclick="event.stopPropagation();IMP.cajaVerComp(\'' + m.comprobante_url + '\')" style="cursor:pointer">📎</span>' : '') + '</div></div>';
    };
    var items = [], gi = {}, ORDT = { ingreso: 0, egreso: 1, comision: 2, ajuste: 3 };
    lista.forEach(function (m) { if (m.grupo) { if (gi[m.grupo] == null) { gi[m.grupo] = items.length; items.push({ g: m.grupo, ms: [] }); } items[gi[m.grupo]].ms.push(m); } else items.push({ ms: [m] }); });
    h += items.length ? items.slice(0, CJ.n).map(function (it) {
      if (!it.g) return fila(it.ms[0], false);
      var ms = it.ms.slice().sort(function (a, b) { return (ORDT[a.tipo] || 0) - (ORDT[b.tipo] || 0); }), net = 0; ms.forEach(function (m) { net += Number(m.importe); });
      return '<div style="border:1px solid var(--line,#d5deea);border-radius:12px;padding:6px 8px;margin:8px 0;background:var(--card-2,#f3f8ff)"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;padding:0 2px"><b style="font-size:13px;overflow-wrap:anywhere">Envío · ' + esc(it.g) + '</b><span class="ped-sub" style="margin:0;white-space:nowrap">' + esc(fecha(ms[0].fecha)) + ' · neto <b style="color:' + (net < -0.005 ? 'var(--bad,#e5484d)' : 'inherit') + '">' + fmt(net) + '</b></span></div>' + cajaEnvInfo(it.g) + ms.map(function (m) { return fila(m, true); }).join('') + '</div>';
    }).join('') + (items.length > CJ.n ? '<button class="btn sec" style="width:100%;margin:8px 0" onclick="IMP.cajaMas()">Ver más (' + (items.length - CJ.n) + ')</button>' : '')
      : '<div class="vacio">No hay movimientos para este filtro.</div>';
    $('vImport').innerHTML = h;
    var i = $('cjQ'); if (i && CJ.q) { i.focus(); i.setSelectionRange(CJ.q.length, CJ.q.length); }
  }
  // ---- envíos que llegaron por mail (swift + liquidación del banco) y esperan confirmación
  function cajaPend() {
    if (!E.perm.dinero) { CJ.pend = []; CJ.fpend = []; return Promise.resolve(); }
    return Promise.all([rest('envios_pendientes?estado=in.(incompleto,listo)&order=creado_en&select=*'),
      CJ.provs || rest('proveedores?select=id,nombre&order=nombre'), CJ.trs || rest('traders?select=id,nombre&order=nombre'),
      rest('facturas_pendientes?estado=eq.pendiente&order=creado_en&select=*').catch(function () { return []; }),
      rest('v_despachos_mulc?select=id,numero,fecha_oficializacion,proveedor,trader_app,op_texto,operacion_ids,saldo&saldo=gt.0.005&order=fecha_oficializacion.asc,numero&limit=1500').catch(function () { return []; }),
      despCargar(), CJ.imps || rest('importadores?select=id,nombre&activo=eq.true&order=nombre').catch(function () { return []; }),
      rest('v_pagos_vista_pendientes?order=fecha').catch(function () { return []; })]).then(function (r) {
      CJ.imps = r[6]; CJ.vista = r[7] || [];
      CJ.desp = r[4] || []; CJ.fpend = r[3]; CJ.pend = r[0]; CJ.provs = r[1]; CJ.trs = r[2]; CJ.pf = CJ.pf || {};
      r[0].forEach(function (p) { if (!CJ.pf[p.id]) CJ.pf[p.id] = pfDeSug(p); });
    }).catch(function () { CJ.pend = []; });
  }
  function pfDeSug(p) {
    var s = p.sugerencia || {}, imp = Number(p.importe_usd || 0);
    var f = { destino: s.destino || '', proveedor_id: s.proveedor_id || '', trader_id: s.trader_id || '', avisos: s.avisos || [],
      pagos: (s.pagos || []).map(function (x) { return { operacion_id: x.operacion_id, concepto: x.concepto, monto: x.monto }; }),
      bcra: (s.bcra || []).map(function (x) { return { operacion_id: x.operacion_id, importe: x.importe }; }) };
    if (!f.pagos.length) f.pagos = [{ operacion_id: '', concepto: 'Pago', monto: imp }];
    if (!f.bcra.length) f.bcra = [{ operacion_id: '', importe: imp }];
    return f;
  }
  // despachos MULC con saldo que corresponden al destino del envío (proveedor directo o trade), del más viejo al más nuevo
  function despDelGrupo(f) {
    var nom = '';
    if (f.destino === 'proveedor') nom = ((CJ.provs || []).filter(function (x) { return x.id === f.proveedor_id; })[0] || {}).nombre;
    else if (f.destino === 'trader') nom = ((CJ.trs || []).filter(function (x) { return x.id === f.trader_id; })[0] || {}).nombre;
    if (!nom) return [];
    var c = mulcCanon(nom);
    return (CJ.desp || []).filter(function (d) {
      return f.destino === 'trader' ? (d.trader_app && mulcCanon(d.trader_app) === c) : (!d.trader_app && mulcCanon(d.proveedor) === c);
    });
  }
  // despachos con saldo de las operaciones que cancela el BCRA: la baja del MULC y la del BCRA van atadas a la misma op
  function despDeOps(f) {
    var usado = {}, out = [];
    (f.bcra || []).forEach(function (b) {
      var resto = Number(b.importe) || 0; if (!b.operacion_id) return;
      (CJ.desp || []).forEach(function (d) {
        if (resto <= 0.005 || (d.operacion_ids || []).indexOf(b.operacion_id) < 0) return;
        var libre = Number(d.saldo) - (usado[d.id] || 0); if (libre <= 0.005) return;
        var a = Math.min(resto, libre); usado[d.id] = (usado[d.id] || 0) + a; resto -= a;
        out.push({ despacho_id: d.id, importe: Math.round(a * 100) / 100 });
      });
    });
    return out;
  }
  function bcraSum(f) { var t = 0; (f.bcra || []).forEach(function (b) { if (b.operacion_id) t += Number(b.importe) || 0; }); return t; }
  function despSug(f, imp) {
    var resto = Number(imp) || 0, out = [];
    despDelGrupo(f).forEach(function (d) {
      if (resto <= 0.005) return;
      var a = Math.min(resto, Number(d.saldo)); out.push({ despacho_id: d.id, importe: Math.round(a * 100) / 100 }); resto -= a;
    });
    return out;
  }
  function despOpts(f, sel) {
    var g = despDelGrupo(f), ids = {}, ops = {}; (f.bcra || []).forEach(function (b) { if (b.operacion_id) ops[b.operacion_id] = 1; });
    var go = (CJ.desp || []).filter(function (d) { return (d.operacion_ids || []).some(function (i) { return ops[i]; }); });
    go.forEach(function (d) { ids[d.id] = 1; }); g = g.filter(function (d) { return !ids[d.id]; }); g.forEach(function (d) { ids[d.id] = 1; });
    var op = function (gr) { return function (d) { return { v: d.id, g: gr, t: d.numero + ' · ' + fecha(d.fecha_oficializacion) + ' · ' + (d.trader_app || d.proveedor || '') + ' · saldo ' + fmt(d.saldo) }; }; };
    return go.map(op('De la operación que cancela el BCRA')).concat(g.map(op('De este ' + (f.destino === 'trader' ? 'trade' : 'proveedor'))),
      (CJ.desp || []).filter(function (d) { return !ids[d.id]; }).map(op('Otros despachos con saldo')));
  }
  function pendOpsD() {
    return (E.ops || []).map(function (o) {
      return { v: o.id, t: cajaOpTxt(o) + ' · ' + String((o.pedido || {}).producto || '').slice(0, 30) + ((o.pedido || {}).proveedor ? ' · ' + String(o.pedido.proveedor.nombre || '').slice(0, 24) : '') };
    });
  }
  function pendOps(sel) {
    return '<option value="">— elegir operación —</option>' + (E.ops || []).map(function (o) {
      return '<option value="' + o.id + '"' + (o.id === sel ? ' selected' : '') + '>' + esc(cajaOpTxt(o) + ' · ' + String((o.pedido || {}).producto || '').slice(0, 30) + ((o.pedido || {}).proveedor ? ' · ' + String(o.pedido.proveedor.nombre || '').slice(0, 24) : '')) + '</option>'; }).join('');
  }
  // Selector con búsqueda en el mismo campo: se escribe ahí mismo y la lista se filtra. Criterio para TODOS los selectores de la app.
  var CB = {};
  function cb(id, opts, sel, onch, st) {
    CB[id] = { o: opts, on: onch || '' };
    var cur = opts.filter(function (o) { return o.v === sel; })[0];
    return '<div style="position:relative;' + (st || 'width:100%;margin:2px 0') + '"><input type="hidden" id="' + id + '" value="' + esc(sel || '') + '">' +
      '<input id="' + id + '_t" autocomplete="off" placeholder="Escribí para buscar…" value="' + esc(cur ? cur.t : '') + '" onfocus="IMP.cbAbrir(\'' + id + '\',this)" oninput="IMP.cbFiltrar(\'' + id + '\',this)" onblur="IMP.cbCerrar(\'' + id + '\')" style="width:100%;box-sizing:border-box">' +
      '<div id="' + id + '_l" style="display:none;position:absolute;z-index:30;left:0;right:0;top:100%;max-height:220px;overflow:auto;background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.18)"></div></div>';
  }
  function cbLista(id, q) {
    var c = CB[id], l = $(id + '_l'); if (!c || !l) return;
    var toks = norm(q || '').split(' ').filter(Boolean), cur = ($(id) || {}).value, g = null, n = 0, h = '';
    c.o.forEach(function (o) {
      if (n >= 60) return;
      var t = norm(o.t); if (toks.some(function (k) { return t.indexOf(k) < 0; })) return;
      if (o.g && o.g !== g) { g = o.g; h += '<div style="padding:4px 10px;font-size:11px;font-weight:700;color:var(--mut,#5b6b82);background:var(--bg2,#eef2f8)">' + esc(g) + '</div>'; }
      h += '<div onclick="IMP.cbPick(\'' + id + '\',\'' + o.v + '\')" style="padding:9px 10px;font-size:14px;border-top:1px solid var(--line,#e3e9f2)' + (o.v === cur ? ';font-weight:700' : '') + '">' + esc(o.t) + '</div>'; n++;
    });
    l.innerHTML = h || '<div style="padding:9px 10px;font-size:13px;color:var(--mut,#5b6b82)">Sin resultados</div>';
    l.style.display = 'block';
  }
  function cbAbrir(id, inp) { try { inp.select(); } catch (e) { } cbLista(id, ''); }
  function cbFiltrar(id, inp) { cbLista(id, inp.value); }
  function cbPick(id, v) {
    var c = CB[id], h = $(id), t = $(id + '_t'), l = $(id + '_l'); if (!c || !h) return;
    var o = c.o.filter(function (x) { return x.v === v; })[0];
    h.value = v; if (t) t.value = o ? o.t : ''; if (l) l.style.display = 'none';
    if (c.on) (new Function(c.on))();
  }
  function cbCerrar(id) {
    setTimeout(function () {
      var c = CB[id], h = $(id), t = $(id + '_t'), l = $(id + '_l'); if (!c || !h || !t) return;
      if (l) l.style.display = 'none';
      if (!t.value.trim() && h.value) { h.value = ''; if (c.on) (new Function(c.on))(); return; }
      var o = c.o.filter(function (x) { return x.v === h.value; })[0]; t.value = o ? o.t : '';
    }, 220);
  }
  function pendHtml(rec, tit) { return pendHtmlEnv(rec, tit) + vistaHtml(rec, tit) + factHtml(rec, tit) + despHtml(rec, tit); }
  // pagos a la vista (swift ya cargado, sin op ni despacho todavía): se asignan acá cuando sale el despacho
  function vistaHtml(rec, tit) {
    if (!E.perm.dinero || !can('imp.pagos') || !(CJ.vista || []).length) return '';
    var h = '<div style="' + rec + ';border-color:#e0a030"><div style="' + tit + ';color:#b7791f">Pagos a la vista por imputar (' + CJ.vista.length + ')</div>';
    CJ.vista.forEach(function (x) {
      var id = x.cancelacion_id;
      h += '<div style="border-top:1px solid var(--line,#d5deea);padding:8px 0"><b>' + esc(x.referencia_swift || '') + '</b> · ' + esc(fecha(x.fecha)) + ' · <b>' + fmt(x.importe_usd) + ' USD</b>' +
        '<div class="ped-sub" style="margin:2px 0">' + esc(x.contraparte || '') + ' · ' + esc(x.importador || '') + ' · ' + x.dias_sin_imputar + ' días sin imputar</div>' +
        cb('pvo_' + id, pendOpsD(), '', '', 'width:100%;margin:2px 0') +
        cb('pvd_' + id, (CJ.desp || []).map(function (d) { return { v: d.id, t: d.numero + ' · ' + fecha(d.fecha_oficializacion) + ' · ' + (d.trader_app || d.proveedor || '') + ' · saldo ' + fmt(d.saldo) }; }), '', '', 'width:100%;margin:2px 0') +
        '<div class="ped-sub" style="margin:1px 0 4px">Elegí la operación y, si ya hay, el despacho al que se aplica (opcional).</div>' +
        '<button class="btn" onclick="IMP.vistaOk(\'' + id + '\')">Imputar</button></div>';
    });
    return h + '</div>';
  }
  function vistaOk(id) {
    var o = $('pvo_' + id), d = $('pvd_' + id);
    if (!o || !o.value) { toast('Elegí la operación'); return; }
    if (!confirm('¿Imputar este pago a la vista a la operación elegida' + (d && d.value ? ' y bajar el saldo del despacho' : '') + '?')) return;
    rest('rpc/bcra_imputar_pago_vista', { metodo: 'POST', cuerpo: { p_cancelacion: id, p_operacion: o.value, p_despacho: (d && d.value) || null } })
      .then(function () { toast('Pago imputado'); caja(); }).catch(function (e) { toast(e.message || e); });
  }
  // despachos IC que llegaron por mail: se confirman acá y se cargan en la op y en el MULC (los IDA4 no se leen)
  var DPEND = [];
  function despCargar() {
    if (!E.perm.dinero) { DPEND = []; return Promise.resolve(); }
    return rest('despachos_pendientes?estado=eq.pendiente&order=creado_en&select=*').then(function (r) { DPEND = r || []; }).catch(function () { DPEND = []; });
  }
  function despHtml(rec, tit) {
    if (!E.perm.dinero || !can('imp.despachos') || !DPEND.length) return '';
    var h = '<div style="' + rec + ';border-color:#e0a030"><div style="' + tit + ';color:#b7791f">Despachos por confirmar (' + DPEND.length + ')</div>';
    DPEND.forEach(function (d) {
      var id = d.id;
      h += '<div style="border-top:1px solid var(--line,#d5deea);padding:8px 0"><b>' + esc(d.numero) + '</b>' + (d.drive_url || d.drive_file_id ? ' · <a href="#" onclick="IMP.docAbrir(\'despachos_pendientes\',\'' + d.id + '\');return false">PDF</a>' : '') + '</div>';
      (d.avisos || []).forEach(function (a) { h += '<div class="ped-sub" style="color:#b7791f">⚠ ' + esc(a) + '</div>'; });
      h += '<div class="ped-sub">' + esc(fecha(d.fecha_oficializacion)) + (d.canal ? ' · canal ' + esc(d.canal) : '') + (d.importador ? ' · ' + esc(d.importador) : '') + (d.trader_txt ? ' · ' + esc(d.trader_txt) : '') + '</div>' +
        '<div class="ped-sub">' + esc(d.cond_venta || '') + ' FOB <b>' + fmt(d.fob_usd) + '</b> USD' + (d.flete_usd ? ' · flete ' + fmt(d.flete_usd) : '') + (d.total_usd != null ? ' · tributos <b>' + fmt(d.total_usd) + '</b> USD' : '') + '</div>';
      if ((d.tributos || []).length) h += '<div class="ped-sub">' + d.tributos.map(function (t) { return esc(t.concepto) + ' ' + fmt(t.importe); }).join(' · ') + '</div>';
      h += '<div class="ped-sub" style="margin:4px 0 0"><b>Operación</b></div>' + cb('dpo_' + id, pendOpsD(), d.operacion_id) +
        '<div class="ped-sub" style="margin:2px 0">Se carga en la operación (con sus tributos) y se da de alta en el MULC con saldo ' + fmt(d.fob_usd) + ' USD.</div>' +
        '<div style="display:flex;gap:6px;margin-top:6px"><button class="btn" style="flex:1" onclick="IMP.despOk(\'' + id + '\')">Confirmar</button>' + descartarBtn('IMP.despDescartar(\'' + id + '\')') + '</div>';
    });
    return h + '</div>';
  }
  function despRefrescar() {
    if (E.sol === 'mulc') return mulcCargar().then(mulcPintar);
    return caja();
  }
  function despOk(id) {
    var el = $('dpo_' + id), op = el ? el.value : '';
    if (!op) { toast('Elegí la operación'); return; }
    var d = DPEND.filter(function (x) { return x.id === id; })[0] || {};
    if (!confirm('Vas a cargar el despacho ' + (d.numero || '') + ' en la operación y darlo de alta en el MULC por ' + fmt(d.fob_usd) + ' USD. ¿Confirmás?')) return;
    rest('rpc/aplicar_despacho_pendiente', { metodo: 'POST', cuerpo: { p_id: id, p: { operacion_id: op } } })
      .then(function () { toast('Despacho cargado y dado de alta en el MULC'); return despCargar(); }).then(despRefrescar).catch(function (e) { toast(e.message || e); });
  }
  function despDescartar(id) {
    if (!confirm('¿Descartar este despacho? No se carga.')) return;
    rest('despachos_pendientes?id=eq.' + id, { metodo: 'PATCH', cuerpo: { estado: 'descartado' } })
      .then(function () { toast('Descartado'); return despCargar(); }).then(despRefrescar).catch(function (e) { toast(e.message || e); });
  }
  function factHtml(rec, tit) {
    if (!E.perm.dinero || !can('fact.cargar') || !(CJ.fpend || []).length) return '';
    var inp = 'style="width:100%;margin:2px 0"', G = [['honorarios', 'Honorarios'], ['transp_int', 'Transporte internacional'], ['deposito', 'Depósito fiscal'], ['transp_nac', 'Transporte nacional'], ['impuestos', 'Impuestos']];
    var h = '<div style="' + rec + ';border-color:#e0a030"><div style="' + tit + ';color:#b7791f">Facturas por confirmar (' + CJ.fpend.length + ')</div>';
    CJ.fpend.forEach(function (f) {
      var id = f.id;
      h += '<div style="border-top:1px solid var(--line,#d5deea);padding:8px 0"><b>' + esc(f.descripcion || f.clave) + '</b>' + (f.drive_url || f.drive_file_id ? ' · <a href="#" onclick="IMP.docAbrir(\'facturas_pendientes\',\'' + f.id + '\');return false">PDF</a>' : '') + '</div>';
      (f.avisos || []).forEach(function (a) { h += '<div class="ped-sub" style="color:#b7791f">⚠ ' + esc(a) + '</div>'; });
      h += cb('fpo_' + id, pendOpsD(), f.operacion_id) +
        '<select id="fpg_' + id + '" ' + inp + '>' + G.map(function (g) { return '<option value="' + g[0] + '"' + (g[0] === f.grupo ? ' selected' : '') + '>' + g[1] + '</option>'; }).join('') + '</select>' +
        '<div style="display:flex;gap:4px"><input id="fpu_' + id + '" type="number" step="any" placeholder="USD" value="' + esc(f.importe_usd == null ? '' : f.importe_usd) + '" style="flex:1;min-width:0">' +
        '<input id="fpa_' + id + '" type="number" step="any" placeholder="Pesos" value="' + esc(f.importe_ars == null ? '' : f.importe_ars) + '" style="flex:1;min-width:0">' +
        '<input id="fpc_' + id + '" type="number" step="any" placeholder="TC" value="' + esc(f.cotizacion == null ? '' : f.cotizacion) + '" style="width:80px"></div>' +
        '<div style="display:flex;gap:6px;margin-top:6px"><button class="btn" style="flex:1" onclick="IMP.factOk(\'' + id + '\')">Confirmar</button>' + descartarBtn('IMP.factDescartar(\'' + id + '\')') + '</div>';
    });
    return h + '</div>';
  }
  function factOk(id) {
    var v = function (n) { var e = $(n); return e ? e.value : ''; }, pl = { operacion_id: v('fpo_' + id), grupo: v('fpg_' + id), importe_usd: v('fpu_' + id), importe_ars: v('fpa_' + id), cotizacion: v('fpc_' + id) };
    if (!pl.operacion_id) { toast('Elegí la operación'); return; }
    rest('rpc/aplicar_factura_pendiente', { metodo: 'POST', cuerpo: { p_id: id, p: pl } })
      .then(function () { toast('Factura cargada'); caja(); }).catch(function (e) { toast(e.message || e); });
  }
  function factDescartar(id) {
    if (!confirm('¿Descartar esta factura? No se carga en la operación.')) return;
    rest('facturas_pendientes?id=eq.' + id, { metodo: 'PATCH', cuerpo: { estado: 'descartado' } })
      .then(function () { toast('Descartada'); return cajaPend(); }).then(cajaPintar).catch(function (e) { toast(e.message || e); });
  }
  function pendHtmlEnv(rec, tit) {
    if (!E.perm.dinero || !can('mulc.editar') || !(CJ.pend || []).length) return '';
    var inp = 'style="width:100%;margin:2px 0"', h = '<div style="' + rec + ';border-color:#e0a030"><div style="' + tit + ';color:#b7791f">Envíos por confirmar (' + CJ.pend.length + ')</div>';
    CJ.pend.forEach(function (p) {
      var id = p.id, f = CJ.pf[id] || (CJ.pf[id] = pfDeSug(p));
      h += '<div style="border-top:1px solid var(--line,#d5deea);padding:8px 0"><b>' + esc(p.clave) + '</b> · ' + (p.fecha ? esc(fecha(p.fecha)) : 's/f') + (p.importe_usd != null ? ' · <b>' + fmt(p.importe_usd) + ' USD</b>' : '') +
        '<div class="ped-sub" style="margin:2px 0">' + esc(p.beneficiario || 'Beneficiario sin leer') + (p.tipo_cambio ? ' · TC ' + fmt(p.tipo_cambio) : '') + (p.comision_usd != null ? ' · comisión ' + fmt(p.comision_usd) + ' USD' : '') + '</div>';
      if (p.estado !== 'listo') {
        h += '<div class="ped-sub" style="color:#b7791f">' + (p.importe_usd == null ? 'Llegó la liquidación ' + esc(p.liquidacion_nro || '') + '. Falta el swift.' : 'Llegó el swift. Falta la liquidación del banco.') + '</div>' +
          '' + descartarBtn('IMP.pendDescartar(\'' + id + '\')') + '</div>';
        return;
      }
      (f.avisos || []).forEach(function (a) { h += '<div class="ped-sub" style="color:#b7791f">⚠ ' + esc(a) + '</div>'; });
      h += '<select id="pfd_' + id + '" ' + inp + ' onchange="IMP.pendDest(\'' + id + '\')"><option value="">¿A quién va el envío?</option><option value="proveedor"' + (f.destino === 'proveedor' ? ' selected' : '') + '>Proveedor directo</option><option value="trader"' + (f.destino === 'trader' ? ' selected' : '') + '>Trade</option></select>';
      if (f.destino) {
        h += '<select id="pfv_' + id + '" ' + inp + ' onchange="IMP.pendDest(\'' + id + '\',1)"><option value="0">Imputar a una operación</option><option value="1"' + (f.vista ? ' selected' : '') + '>Pago a la vista (todavía sin despacho)</option></select>';
      }
      if (f.destino && f.vista) {
        h += (f.destino === 'proveedor' ? cb('pfp_' + id, CJ.provs.map(function (x) { return { v: x.id, t: x.nombre }; }), f.proveedor_id, "") : cb('pft_' + id, CJ.trs.map(function (x) { return { v: x.id, t: x.nombre }; }), f.trader_id, "")) +
          cb('pfi_' + id, (CJ.imps || []).map(function (x) { return { v: x.id, t: x.nombre }; }), f.imp_id, "") +
          '<div class="ped-sub" style="margin:2px 0">Baja el BCRA de la importadora elegida por USD ' + fmt(p.importe_usd) + ' a cuenta de la contraparte. Queda en la lista "Pagos a la vista por imputar" hasta que lo asignes a una operación y un despacho.</div>' +
          '<div style="display:flex;gap:6px;margin-top:6px"><button class="btn" style="flex:1" onclick="IMP.pendOk(\'' + id + '\')">Confirmar como pago a la vista</button>' + descartarBtn('IMP.pendDescartar(\'' + id + '\')') + '</div></div>';
        return;
      }
      if (f.destino === 'proveedor') {
        h += cb('pfp_' + id, CJ.provs.map(function (x) { return { v: x.id, t: x.nombre }; }), f.proveedor_id, "IMP.pendDest('" + id + "',1)") +
          '<div class="ped-sub" style="margin:4px 0 0"><b>Paga</b></div>';
        f.pagos.forEach(function (x, k) {
          h += '<div style="display:flex;gap:4px;align-items:center">' + cb('pfo_' + id + '_' + k, pendOpsD(), x.operacion_id, '', 'flex:1;min-width:0') +
            '<select id="pfc_' + id + '_' + k + '">' + ['Seña', 'Pago', 'Saldo'].map(function (c) { return '<option' + (c === x.concepto ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select>' +
            '<input id="pfm_' + id + '_' + k + '" type="number" step="any" value="' + esc(x.monto) + '" style="width:92px">' +
            (f.pagos.length > 1 ? '' + tachoBtn('IMP.pendQuitar(\'' + id + '\',' + k + ')', 'Quitar') + '' : '') + '</div>';
        });
        h += '<button class="chip" style="margin:3px 0" onclick="IMP.pendMas(\'' + id + '\')">＋ Dividir en otra operación</button>';
      } else if (f.destino === 'trader') {
        h += cb('pft_' + id, CJ.trs.map(function (x) { return { v: x.id, t: x.nombre }; }), f.trader_id, "IMP.pendDest('" + id + "',1)") +
          '<div class="ped-sub" style="margin:2px 0">No se registra como pago de una operación. Se suma el costo de transferencia 5% en ambas cajas.</div>';
      }
      if (f.destino) {
        h += '<div class="ped-sub" style="margin:4px 0 0"><b>Cancela BCRA</b></div>';
        f.bcra.forEach(function (x, k) {
          h += '<div style="display:flex;gap:4px;align-items:center">' + cb('pbo_' + id + '_' + k, pendOpsD(), x.operacion_id, "IMP.pendBcra('" + id + "'," + k + ")", 'flex:1;min-width:0') +
            '<input id="pbm_' + id + '_' + k + '" type="number" step="any" value="' + esc(x.importe) + '" style="width:92px" oninput="IMP.pendHint2(\'' + id + '\',' + k + ')" onchange="IMP.pendBcra(\'' + id + '\',' + k + ')"></div>' +
            '<div class="ped-sub" id="pbh_' + id + '_' + k + '" style="margin:1px 0 4px">' + pendHint(x.operacion_id, x.importe) + '</div>';
        });
        if (f.desp == null) { f.desp = despDeOps(f); if (!f.desp.length) f.desp = despSug(f, p.importe_usd); }
        h += '<div class="ped-sub" style="margin:6px 0 0"><b>Baja el saldo de despachos MULC</b> <button class="chip" title="Recalcular despachos de la operación" aria-label="Recalcular despachos" style="padding:0;margin-left:6px;width:30px;height:30px;font-size:17px;line-height:1" onclick="IMP.pendDespSug(\'' + id + '\')">↻</button><button class="chip" title="Agregar despacho" aria-label="Agregar despacho" style="padding:0;margin-left:4px;width:30px;height:30px;font-size:17px;line-height:1" onclick="IMP.pendDespMas(\'' + id + '\')">＋</button></div>';
        var dsum = 0;
        f.desp.forEach(function (x, k) {
          dsum += Number(x.importe) || 0;
          h += '<div style="display:flex;gap:4px;align-items:center">' + cb('pdd_' + id + '_' + k, despOpts(f, x.despacho_id), x.despacho_id, '', 'flex:1;min-width:0') +
            '<input id="pdm_' + id + '_' + k + '" type="number" step="any" value="' + esc(x.importe) + '" style="width:92px">' +
            '' + tachoBtn('IMP.pendDespQuitar(\'' + id + '\',' + k + ')', 'Quitar') + '</div>';
        });
        h += '<div class="ped-sub" style="margin:1px 0 4px">' + (f.desp.length ? 'Se aplican ' + fmt(dsum) + ' de ' + fmt(p.importe_usd) + ' USD' + (p.importe_usd - dsum > 0.01 ? ' · ' + fmt(p.importe_usd - dsum) + ' quedan sin aplicar a un despacho' : '') + (bcraSum(f) > 0 && Math.abs(bcraSum(f) - dsum) > 0.01 ? ' · <b style="color:var(--bad,#e5484d)">BCRA cancela ' + fmt(bcraSum(f)) + ' y los despachos bajan ' + fmt(dsum) + ': no coinciden</b>' : (bcraSum(f) > 0 ? ' · <b style="color:var(--ok,#2e9e5b)">coincide con el BCRA</b>' : '')) : (despDelGrupo(f).length ? 'Sin despachos: el saldo MULC no baja.' : 'No hay despachos con saldo de este ' + (f.destino === 'trader' ? 'trade' : 'proveedor') + '. Podés elegir otro a mano.')) + '</div>';
        h += '<div style="display:flex;gap:6px;margin-top:6px"><button class="btn" style="flex:1" onclick="IMP.pendOk(\'' + id + '\')">Confirmar</button>' +
          '<button class="chip" onclick="IMP.pendSug(\'' + id + '\')">Sugerir de nuevo</button>' + descartarBtn('IMP.pendDescartar(\'' + id + '\')') + '</div>';
      }
      h += '</div>';
    });
    return h + '</div>';
  }
  // qué pasa con la cancelación BCRA de la operación si se confirma este envío
  function pendHint(opId, imp) {
    if (!opId) return '';
    var b = bcraEst(opId, Number(imp) || 0), b0 = bcraEst(opId); if (!b) return '';
    var antes = b0.est === 'sin' ? 'sin cancelaciones' : (b0.est === 'total' ? 'ya cancelada' : 'cancelada ' + fmt(b0.canc));
    var desp = b.est === 'total' ? '<b style="color:var(--ok,#2e9e5b)">queda cancelada total</b>' : (b.est === 'parcial' ? '<b style="color:#d98a00">queda parcial · resta ' + fmt(b.resto) + '</b>' : 'sin cancelar');
    return 'Alta ' + fmt(b.alta) + ' · ' + antes + ' → ' + desp + (b.resto < -0.01 ? ' <b style="color:var(--bad,#e5484d)">(se pasa por ' + fmt(-b.resto) + ')</b>' : '');
  }
  // al elegir la op (o cambiar el importe) de Cancela BCRA, los despachos pasan a ser los de esa misma op
  function pendBcra(id, k) {
    var f = pendLeer(id); if (!f) return;
    var d = despDeOps(f);
    if (d.length) f.desp = d; else { var p = (CJ.pend || []).filter(function (x) { return x.id === id; })[0]; f.desp = despSug(f, p ? p.importe_usd : 0); toast('Esa operación no tiene despachos con saldo: se sugieren los más viejos del grupo'); }
    cajaPintar();
  }
  function pendHint2(id, k) {
    var h = $('pbh_' + id + '_' + k), o = $('pbo_' + id + '_' + k), m = $('pbm_' + id + '_' + k);
    if (h && o && m) h.innerHTML = pendHint(o.value, m.value);
  }
  function pendLeer(id) {
    var f = CJ.pf[id]; if (!f) return null; var v = function (n) { var e = $(n); return e ? e.value : ''; };
    if ($('pfd_' + id)) f.destino = v('pfd_' + id);
    if ($('pfp_' + id)) f.proveedor_id = v('pfp_' + id);
    if ($('pft_' + id)) f.trader_id = v('pft_' + id);
    if ($('pfv_' + id)) f.vista = v('pfv_' + id) === '1';
    if ($('pfi_' + id)) f.imp_id = v('pfi_' + id);
    f.pagos.forEach(function (x, k) { if ($('pfo_' + id + '_' + k)) { x.operacion_id = v('pfo_' + id + '_' + k); x.concepto = v('pfc_' + id + '_' + k) || x.concepto; x.monto = v('pfm_' + id + '_' + k); } });
    f.bcra.forEach(function (x, k) { if ($('pbo_' + id + '_' + k)) { x.operacion_id = v('pbo_' + id + '_' + k); x.importe = v('pbm_' + id + '_' + k); } });
    (f.desp || []).forEach(function (x, k) { if ($('pdd_' + id + '_' + k)) { x.despacho_id = v('pdd_' + id + '_' + k); x.importe = v('pdm_' + id + '_' + k); } });
    return f;
  }
  function pendDest(id) { var f = pendLeer(id); if (f) f.desp = null; cajaPintar(); }   // al cambiar destino, proveedor o trade se vuelven a sugerir los despachos
  function pendDespSug(id) { var f = pendLeer(id), p = (CJ.pend || []).filter(function (x) { return x.id === id; })[0]; if (!f || !p) return; f.desp = despDeOps(f); if (!f.desp.length) f.desp = despSug(f, p.importe_usd); cajaPintar(); }
  function pendDespMas(id) { var f = pendLeer(id); f.desp.push({ despacho_id: '', importe: 0 }); cajaPintar(); }
  function pendDespQuitar(id, k) { var f = pendLeer(id); f.desp.splice(k, 1); cajaPintar(); }
  function pendMas(id) { var f = pendLeer(id); f.pagos.push({ operacion_id: '', concepto: 'Pago', monto: 0 }); cajaPintar(); }
  function pendQuitar(id, k) { var f = pendLeer(id); f.pagos.splice(k, 1); cajaPintar(); }
  function pendOk(id) {
    var f = pendLeer(id), p = (CJ.pend || []).filter(function (x) { return x.id === id; })[0]; if (!f || !p) return;
    var imp = Number(p.importe_usd), pl = { destino: f.destino, nota: 'Cargado desde los comprobantes del banco' };
    if (f.vista) {
      if (f.destino === 'proveedor' ? !f.proveedor_id : !f.trader_id) { toast('Elegí la contraparte'); return; }
      if (!f.imp_id) { toast('Elegí la importadora'); return; }
      pl.a_cuenta = true; pl.importador_id = f.imp_id; if (f.destino === 'proveedor') pl.proveedor_id = f.proveedor_id; else pl.trader_id = f.trader_id;
      if (!confirm('Vas a cargar el envío ' + p.clave + ' por ' + fmt(imp) + ' USD como pago a la vista: baja el BCRA a cuenta y queda pendiente de imputar a un despacho. ¿Confirmás?')) return;
      rest('rpc/aplicar_envio_pendiente', { metodo: 'POST', cuerpo: { p_id: id, p: pl } })
        .then(function () { delete CJ.pf[id]; toast('Pago a la vista cargado'); caja(); }).catch(function (e) { toast(e.message || e); });
      return;
    }
    if (f.destino === 'proveedor') {
      if (!f.proveedor_id) { toast('Elegí el proveedor'); return; }
      pl.proveedor_id = f.proveedor_id; var sum = 0, ok = true;
      pl.pagos = f.pagos.map(function (x) { if (!x.operacion_id || !(Number(x.monto) > 0)) ok = false; sum += Number(x.monto); return { operacion_id: x.operacion_id, concepto: x.concepto, monto: Number(x.monto) }; });
      if (!ok) { toast('Cada pago necesita operación e importe'); return; }
      if (Math.abs(sum - imp) > 0.01) { toast('Los pagos suman ' + fmt(sum) + ' y el envío es de ' + fmt(imp)); return; }
    } else if (f.destino === 'trader') {
      if (!f.trader_id) { toast('Elegí la trade'); return; } pl.trader_id = f.trader_id;
    } else { toast('Elegí a quién va el envío'); return; }
    pl.bcra = f.bcra.filter(function (x) { return x.operacion_id && Number(x.importe) > 0; }).map(function (x) { return { operacion_id: x.operacion_id, importe: Number(x.importe) }; });
    pl.despachos = (f.desp || []).filter(function (x) { return x.despacho_id && Number(x.importe) > 0; }).map(function (x) { return { despacho_id: x.despacho_id, importe: Number(x.importe) }; });
    var dTot = 0; pl.despachos.forEach(function (x) { dTot += x.importe; });
    var bTot = 0; pl.bcra.forEach(function (x) { bTot += x.importe; });
    if (bTot > 0 && Math.abs(bTot - dTot) > 0.01 && !confirm('Atención: el BCRA cancela ' + fmt(bTot) + ' y los despachos MULC bajan ' + fmt(dTot) + '. Deberían coincidir (misma operación). ¿Seguís igual?')) return;
    if (dTot > imp + 0.01) { toast('Los despachos suman ' + fmt(dTot) + ' y el envío es de ' + fmt(imp)); return; }
    if (!confirm('Vas a cargar el envío ' + p.clave + ' por ' + fmt(imp) + ' USD en Caja' + (pl.bcra.length ? '' : ' (sin cancelación BCRA: queda pendiente)') + (pl.despachos.length ? ' y bajar ' + fmt(dTot) + ' del saldo de despachos MULC' : ' (el saldo de despachos MULC no baja)') + '. ¿Confirmás?')) return;
    rest('rpc/aplicar_envio_pendiente', { metodo: 'POST', cuerpo: { p_id: id, p: pl } })
      .then(function () { delete CJ.pf[id]; toast('Envío cargado'); caja(); })
      .catch(function (e) { toast(e.message || e); });
  }
  function pendDescartar(id) {
    if (!confirm('¿Descartar este envío? No se carga nada en Caja.')) return;
    rest('envios_pendientes?id=eq.' + id, { metodo: 'PATCH', cuerpo: { estado: 'descartado' } })
      .then(function () { toast('Descartado'); return cajaPend(); }).then(cajaPintar).catch(function (e) { toast(e.message || e); });
  }
  function pendSug(id) {
    rest('rpc/sugerir_envio_pendiente', { metodo: 'POST', cuerpo: { p_id: id } })
      .then(function () { delete CJ.pf[id]; return cajaPend(); }).then(cajaPintar).catch(function (e) { toast(e.message || e); });
  }
  function cajaEditar(id) {
    if (!can('caja.mover')) { toast('Tu acceso a Caja es solo de lectura.'); return; }
    var x = CJ.movs.filter(function (m) { return m.id === id; })[0], nuevo = !x;
    if (nuevo) x = { cuenta_id: CJ.cuenta, tipo: 'egreso', fecha: hoyIso(), detalle: '', importe: '', operacion_id: null, pago_id: null, tipo_cambio: null, importe_ars: null };
    var v = x.importe === '' ? '' : (x.tipo === 'ajuste' ? Number(x.importe) : Math.abs(Number(x.importe)));
    var ops = (E.ops || []).slice().sort(function (a, b) { return String(b.op_numero || '').localeCompare(String(a.op_numero || ''), 'es', { numeric: true }); });
    CJ.pagoPrev = x.pago_id ? { fecha: x.fecha, monto: Math.abs(Number(x.importe)) } : null;
    CJ.op = x.operacion_id || null;
    CJ.comp = { file: null, quitar: false, ruta: x.comprobante_url || null };
    $('hoja').innerHTML = '<h2 class="vt">' + (nuevo ? 'Nuevo movimiento' : 'Editar movimiento') + CRUZ + '</h2>' +
      cajaCuentaHtml(x, nuevo) +
      '<div class="sub">Tipo</div><select id="cjTi" style="width:100%" onchange="IMP.cajaForm()">' + CJ_TIPOS.map(function (k) { return '<option value="' + k[0] + '"' + (k[0] === x.tipo ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select>' +
      dato('cjFec', 'Fecha', x.fecha, 'date') + dato('cjImp', 'Importe (USD)' + (x.tipo === 'ajuste' ? ' · con signo' : ''), v, 'number') + dato('cjDet', 'Detalle', x.detalle) + dato('cjGrp', 'Referencia del envío (une en una sola tarjeta los movimientos del mismo envío)', x.grupo || '') +
      '<div class="sub">Comprobante de transferencia</div><div id="cjCompBox" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"></div><div class="ped-sub" style="margin:4px 0 0">Si el movimiento tiene una operación elegida, el comprobante también se guarda en la carpeta de esa operación en Drive.</div>' +
      '<div id="cjIng">' + dato('cjArs', 'Pesos enviados (ARS), si corresponde', x.importe_ars, 'number') + dato('cjTc', 'Tipo de cambio (se calcula si dejás vacío)', x.tipo_cambio, 'number') + '</div>' +
      '<div id="cjEgr"><div class="sub">Operación</div><div id="cjOpSel"></div><input id="cjOpQ" type="search" autocomplete="off" placeholder="Escribí número, producto o código…" oninput="IMP.cajaOpBuscar()" style="width:100%"><div id="cjOpLista"></div>' +
      (!x.pago_id ? '<div id="cjPg" style="margin-top:8px"><label id="cjTradeLb" style="display:flex;align-items:center;gap:8px;font-size:14px"><input type="checkbox" id="cjTrade" style="width:18px;height:18px" onchange="IMP.cajaTrade()"> <span id="cjTradeTx">Envío a la trade: solo afecta el saldo, no se registra como pago de la operación</span></label>' +
        '<div id="cjPgBox" style="margin-top:6px"><label style="display:flex;align-items:center;gap:8px;font-size:14px"><input type="checkbox" id="cjPgOn" style="width:18px;height:18px"' + (nuevo ? ' checked' : '') + '> Registrar también como pago al proveedor de esa operación</label>' +
        '<div class="sub">Tipo de pago</div><select id="cjPgCon" style="width:100%"><option>Seña</option><option>Pago</option><option>Saldo</option></select></div></div>'
        : '<div class="ped-sub" style="margin:8px 0 0">Vinculado a un pago de la operación: si cambiás la fecha o el importe, se actualiza también el pago.</div>') + '</div>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.cajaGuardar(\'' + (nuevo ? '' : id) + '\')">Guardar</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button>' +
      (nuevo ? '' : '' + tachoBtn('IMP.cajaBorrar(\'' + id + '\')', 'Quitar', 'margin-left:auto') + '') + '</div>';
    cajaForm(); cajaOpBuscar(); cajaTradeAuto(); cajaCompPintar();
    $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
  }
  function cajaCuentaHtml(x, nuevo) {
    if (!nuevo) return '<div class="sub">Cuenta</div><select id="cjCu" style="width:100%">' + CJ.cuentas.map(function (c) { return '<option value="' + c.id + '"' + (c.id === x.cuenta_id ? ' selected' : '') + '>' + esc(c.nombre) + '</option>'; }).join('') + '</select>';
    var base = CJ.cuentas.filter(function (c) { return c.nombre === 'Caja Importaciones'; })[0] || CJ.cuentas.filter(function (c) { return c.tipo !== 'trader'; })[0] || CJ.cuentas[0];
    var otras = CJ.cuentas.filter(function (c) { return c.id !== base.id; });
    return '<div class="sub">Se registra en</div><input type="hidden" id="cjCu" value="' + base.id + '"><div style="font-weight:600;padding:2px 0">' + esc(base.nombre) + '</div>' +
      otras.map(function (c) { return '<label style="display:flex;align-items:center;gap:8px;font-size:14px;margin-top:6px"><input type="checkbox" class="cjExtra" value="' + c.id + '" style="width:18px;height:18px"> Registrar también en ' + esc(c.nombre) + '</label>'; }).join('');
  }
  function cajaOpBuscar() {
    var inp = $('cjOpQ'), q = norm(inp ? inp.value : ''), sel = $('cjOpSel'), lis = $('cjOpLista');
    if (!sel || !lis) return;
    var o = cajaOp(CJ.op);
    sel.innerHTML = o ? '<div class="ped-sub" style="margin:4px 0"><b>' + esc(cajaOpTxt(o) + ((o.pedido || {}).producto ? ' · ' + o.pedido.producto : '')) + '</b> <a href="#" onclick="IMP.cajaOpElegir(\'\');return false" style="margin-left:8px">quitar</a></div>' : '';
    var t = q.split(/\s+/).filter(Boolean);
    var vig = function (k) { return !(k.estado && k.estado.es_final); };
    var r = (E.ops || []).filter(function (k) {
      if (!t.length) return vig(k);
      var h = norm(cajaOpTxt(k) + ' ' + (k.op_numero || '') + ' ' + ((k.pedido || {}).producto || '') + ' ' + ((k.pedido || {}).codigo_interno || '') + ' ' + (((k.pedido || {}).proveedor || {}).nombre || ''));
      return t.every(function (w) { return h.indexOf(w) >= 0; });
    }).sort(function (a, b) {
      if (t.length && vig(a) !== vig(b)) return vig(a) ? -1 : 1;
      return String(b.op_numero || '').localeCompare(String(a.op_numero || ''), 'es', { numeric: true });
    });
    var tot = r.length, sinNum = t.length ? [] : r.filter(function (k) { return !k.op_numero; }); r = t.length ? r.slice(0, 8) : r.filter(function (k) { return !!k.op_numero; }).slice(0, 12).concat(sinNum);
    lis.innerHTML = (t.length ? '' : '<div class="ped-sub" style="margin:6px 0 2px">Operaciones vigentes</div>') + (r.length ? r.map(function (k) {
      return '<div class="ped" style="padding:8px 10px;cursor:pointer" onclick="IMP.cajaOpElegir(\'' + k.id + '\')">' + esc(cajaOpTxt(k) + ((k.pedido || {}).producto ? ' · ' + k.pedido.producto : '') + (((k.pedido || {}).proveedor || {}).nombre ? ' · ' + k.pedido.proveedor.nombre : '')) +
        (k.estado && k.estado.nombre ? ' <span class="ped-sub" style="margin:0">· ' + esc(k.estado.nombre) + '</span>' : '') + '</div>';
    }).join('') + (tot > r.length ? '<div class="ped-sub" style="margin:4px 0">Hay ' + (tot - r.length) + ' más: escribí para filtrar</div>' : '') : '<div class="ped-sub" style="margin:6px 0">Sin coincidencias</div>');
  }
  function cajaOpElegir(id) {
    CJ.op = id || null; var i = $('cjOpQ'); if (i) i.value = ''; cajaOpBuscar(); cajaTradeAuto();
  }
  // si la operación elegida tiene trade, lo que se envía va a la trade: no se imputa como pago, solo cuenta para el saldo
  function cajaTradeAuto() {
    var t = $('cjTrade'), lb = $('cjTradeLb'), tx = $('cjTradeTx'); if (!t) { cajaTrade(); return; }
    var k = CJ.op ? (E.ops || []).filter(function (o) { return o.id === CJ.op; })[0] : null;
    if (k && k.pedido) {
      // con trade: tildado y bloqueado; directo con el proveedor: no se muestra
      var tr = !!k.pedido.trader_id;
      t.checked = tr; t.disabled = tr;
      if (tx) tx.textContent = 'Va a la trade: solo afecta el saldo, no se registra como pago de la operación';
      if (lb) lb.style.display = tr ? 'flex' : 'none';
    } else {
      // sin operación elegida: queda como estaba, a elección
      t.disabled = false;
      if (tx) tx.textContent = 'Envío a la trade: solo afecta el saldo, no se registra como pago de la operación';
      if (lb) lb.style.display = 'flex';
    }
    cajaTrade();
  }
  function cajaTrade() { var t = $('cjTrade'), b = $('cjPgBox'); if (b) b.style.display = (t && t.checked) ? 'none' : 'block'; }
  function cajaForm() {
    var ti = $('cjTi').value;
    $('cjIng').style.display = ti === 'ingreso' ? 'block' : 'none';
    $('cjEgr').style.display = (ti === 'egreso' || ti === 'comision') ? 'block' : 'none';
    var pg = $('cjPg'); if (pg) pg.style.display = ti === 'egreso' ? 'block' : 'none';
  }
  // ---- comprobante de transferencia (foto o PDF) del movimiento
  function cajaCompPintar() {
    var b = $('cjCompBox'), c = CJ.comp || {}; if (!b) return;
    var chip = function (t, f) { return '<button type="button" class="chip" onclick="' + f + '">' + t + '</button>'; };
    if (c.file) b.innerHTML = '<span class="ped-sub" style="margin:0;overflow-wrap:anywhere">📎 ' + esc(c.file.name || 'Comprobante') + ' · se sube al guardar</span>' + chip('Cambiar', 'IMP.cajaCompElegir()') + tachoBtn('IMP.cajaCompQuitar()', 'Quitar comprobante', '');
    else if (c.ruta && !c.quitar) b.innerHTML = chip('📎 Ver comprobante', 'IMP.cajaVerComp(\'' + c.ruta + '\')') + chip('Cambiar', 'IMP.cajaCompElegir()') + tachoBtn('IMP.cajaCompQuitar()', 'Quitar comprobante', '');
    else b.innerHTML = chip('📎 Subir comprobante', 'IMP.cajaCompElegir()');
  }
  function cajaCompElegir() {
    var i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*,application/pdf';
    i.onchange = function () {
      var f = i.files && i.files[0]; if (!f) return;
      if (f.size > 15 * 1024 * 1024) { toast('El archivo pesa más de 15 MB'); return; }
      CJ.comp = CJ.comp || {}; CJ.comp.file = f; CJ.comp.quitar = false; cajaCompPintar();
    };
    i.click();
  }
  function cajaCompQuitar() {
    var c = CJ.comp = CJ.comp || {};
    if (c.file) c.file = null; else c.quitar = true;
    cajaCompPintar();
  }
  function cajaVerComp(ruta) {
    toast('Abriendo comprobante…');
    firmar([ruta]).then(function (m) {
      var u = m[ruta]; if (!u) { toast('No pude abrir el comprobante'); return; }
      if (!/\.pdf$/i.test(ruta)) { ver(u); return; }
      var v = document.createElement('div');
      v.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:99;display:flex;align-items:center;justify-content:center;padding:12px';
      v.innerHTML = '<a href="' + u + '" target="_blank" rel="noopener" class="btn" style="text-decoration:none">Abrir PDF</a>';
      v.onclick = function () { document.body.removeChild(v); };
      document.body.appendChild(v);
    });
  }
  function cajaSubirComp(c) {
    var cp = CJ.comp || {};
    if (cp.file) {
      var f = cp.file, pdf = /pdf/i.test(f.type || '') || /\.pdf$/i.test(f.name || ''),
          ruta = 'comprobantes/' + String(c.fecha).slice(0, 4) + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + (pdf ? '.pdf' : '.jpg');
      toast('Subiendo comprobante…');
      return (pdf ? Promise.resolve(f) : achicar(f, 1600)).then(function (b) { return subir(ruta, b, pdf ? 'application/pdf' : 'image/jpeg'); })
        .then(function () { c.comprobante_url = ruta; cp.rutaNueva = ruta; });
    }
    if (cp.quitar) c.comprobante_url = null;
    return Promise.resolve();
  }
  // el comprobante nuevo se encola para que el script lo suba a la carpeta de la operación en Drive
  function cajaColaDrive(c, opId) {
    var cp = CJ.comp || {};
    if (!cp.rutaNueva || !opId) return Promise.resolve();
    var pdf = /\.pdf$/i.test(cp.rutaNueva), suf = (cp.rutaNueva.split('/').pop().split('-')[1] || '').split('.')[0];
    return rest('archivos_a_drive', { metodo: 'POST', cuerpo: { operacion_id: opId, ruta: cp.rutaNueva, tipo: 'comprobante_pago', mime: pdf ? 'application/pdf' : 'image/jpeg',
      nombre: 'Comprobante transferencia - ' + c.fecha + ' - ' + Math.abs(Number(c.importe)).toFixed(2) + ' USD - ' + suf + (pdf ? '.pdf' : '.jpg') } }).catch(function () {});
  }
  function cajaGuardar(id) {
    var ti = $('cjTi').value, m = Number(vv('cjImp'));
    if (!vv('cjFec') || !vv('cjDet') || !(ti === 'ajuste' ? m !== 0 : m > 0)) { toast('Poné fecha, detalle e importe'); return; }
    var imp = ti === 'ingreso' ? Math.abs(m) : ti === 'ajuste' ? m : -Math.abs(m);
    var ars = ti === 'ingreso' && vv('cjArs') !== '' ? Number(vv('cjArs')) : null, tc = ti === 'ingreso' && vv('cjTc') !== '' ? Number(vv('cjTc')) : null;
    if (ars != null && tc == null && imp > 0) tc = Math.round(ars / imp * 10000) / 10000;
    var opId = (ti === 'egreso' || ti === 'comision') ? CJ.op : null;
    var c = { cuenta_id: $('cjCu').value, tipo: ti, fecha: vv('cjFec'), detalle: vv('cjDet'), importe: imp, importe_ars: ars, tipo_cambio: tc, operacion_id: opId, grupo: (vv('cjGrp') || '').trim() || null };
    var cpDo = function () {
    var q;
    if (id) {
      var x = CJ.movs.filter(function (k) { return k.id === id; })[0];
      q = rest('caja_movimientos?id=eq.' + id, { metodo: 'PATCH', cuerpo: c });
      if (x && !x.pago_id && ti === 'egreso' && opId && $('cjPgOn') && $('cjPgOn').checked && !($('cjTrade') && $('cjTrade').checked)) {
        var uid2 = ses && ses.uid;
        q = q.then(function () { return rest('pagos_operacion', { metodo: 'POST', devolver: true, cuerpo: { operacion_id: opId, fecha: c.fecha, concepto: $('cjPgCon').value, monto: Math.abs(imp), moneda: 'USD', comentario: 'Registrado desde Caja', creado_por: uid2 } }); })
          .then(function (r) { return rest('caja_movimientos?id=eq.' + id, { metodo: 'PATCH', cuerpo: { pago_id: r[0].id } }); });
      }
      if (x && x.pago_id && ti === 'egreso' && (c.fecha !== x.fecha || Math.abs(imp) !== Math.abs(Number(x.importe))))
        q = q.then(function () { return rest('pagos_operacion?id=eq.' + x.pago_id, { metodo: 'PATCH', cuerpo: { fecha: c.fecha, monto: Math.abs(imp) } }); });
    } else {
      var extra = [].slice.call(document.querySelectorAll('.cjExtra')).filter(function (e) { return e.checked; }).map(function (e) { return e.value; });
      var cuentas = [c.cuenta_id].concat(extra), uid = ses && ses.uid;
      var armar = function (pid) {
        return rest('caja_movimientos', { metodo: 'POST', cuerpo: cuentas.map(function (cu) {
          var f = {}; for (var k in c) f[k] = c[k];
          f.cuenta_id = cu; f.creado_por = uid; if (pid) f.pago_id = pid; return f; }) });
      };
      if (ti === 'egreso' && opId && $('cjPgOn') && $('cjPgOn').checked && !($('cjTrade') && $('cjTrade').checked))
        q = rest('pagos_operacion', { metodo: 'POST', devolver: true, cuerpo: { operacion_id: opId, fecha: c.fecha, concepto: $('cjPgCon').value, monto: Math.abs(imp), moneda: 'USD', comentario: 'Registrado desde Caja', creado_por: uid } })
          .then(function (r) { return armar(r[0].id); });
      else q = armar(null);
    }
    return q; };
    cajaSubirComp(c).then(cpDo).then(function () { return cajaColaDrive(c, opId); }).then(function () { if (opId) bitacora(opId, id ? 'caja: movimiento editado' : 'caja: movimiento', { tipo: ti, importe: imp, fecha: c.fecha }); cerrarHoja(); toast('Movimiento guardado'); CJ.cuenta = c.cuenta_id; caja(); })
      .catch(function (e) { toast(e.message || e); });
  }
  function cajaBorrar(id) {
    var x = CJ.movs.filter(function (k) { return k.id === id; })[0];
    if (!confirm(x && x.pago_id ? '¿Sacar este movimiento? El pago de la operación no se borra.' : '¿Sacar este movimiento?')) return;
    delConCopia('caja_movimientos', id, x && x.operacion_id, 'caja: movimiento quitado').then(function () { cerrarHoja(); toast('Movimiento quitado'); caja(); }).catch(function (e) { toast(e.message || e); });
  }

  // ---- PDF de la caja en un período (lo arma la función caja-pdf en el servidor)
  function fLocal(d) { var z = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()); }
  function cajaPdf() {
    var cu = CJ.cuentas.filter(function (x) { return x.id === CJ.cuenta; })[0] || {}, hoy = new Date(), d, h;
    if (CJ.mes) { var a = Number(CJ.mes.slice(0, 4)), m = Number(CJ.mes.slice(5, 7)); d = CJ.mes + '-01'; h = fLocal(new Date(a, m, 0)); }
    else { d = fLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 1)); h = fLocal(hoy); }
    CJ.pdf = null;
    $('hoja').innerHTML = '<h2 class="vt">PDF de la caja' + CRUZ + '</h2>' +
      '<div class="ped-sub" style="margin:0 0 6px">' + esc(cu.nombre || '') + ' · incluye saldo inicial, movimientos del período, totales y saldo final.</div>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0"><button class="chip" onclick="IMP.cajaPdfRango(\'mes\')">Este mes</button><button class="chip" onclick="IMP.cajaPdfRango(\'ant\')">Mes anterior</button><button class="chip" onclick="IMP.cajaPdfRango(\'anio\')">Este año</button><button class="chip" onclick="IMP.cajaPdfRango(\'todo\')">Todo</button></div>' +
      dato('cpD', 'Desde', d, 'date') + dato('cpH', 'Hasta', h, 'date') +
      '<div id="cpRes" style="margin-top:10px"></div>' +
      '<div class="acciones" style="margin-top:14px"><button class="btn" id="cpGo" onclick="IMP.cajaPdfGenerar()">Generar PDF</button><button class="btn sec" onclick="cerrarHoja()">Cerrar</button></div>';
    $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
  }
  function cajaPdfRango(k) {
    var n = new Date(), a = n.getFullYear(), m = n.getMonth(), d, h;
    if (k === 'mes') { d = new Date(a, m, 1); h = n; }
    else if (k === 'ant') { d = new Date(a, m - 1, 1); h = new Date(a, m, 0); }
    else if (k === 'anio') { d = new Date(a, 0, 1); h = n; }
    else { d = new Date(2000, 0, 1); h = n; }
    $('cpD').value = fLocal(d); $('cpH').value = fLocal(h);
  }
  function cajaPdfGenerar() {
    var d = vv('cpD'), h = vv('cpH'), cu = CJ.cuentas.filter(function (x) { return x.id === CJ.cuenta; })[0] || {};
    if (!d || !h) { toast('Poné las dos fechas'); return; }
    if (d > h) { toast('La fecha "Desde" no puede ser posterior a "Hasta"'); return; }
    var res = $('cpRes'), go = $('cpGo'); res.innerHTML = '<div class="ped-sub">Generando el PDF…</div>'; go.disabled = true;
    acceso().then(function (tok) {
      return fetch(CONFIG.supabase_url + '/functions/v1/caja-pdf', { method: 'POST', headers: { apikey: CONFIG.supabase_key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cuenta_id: CJ.cuenta, desde: d, hasta: h }) });
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { var m = ''; try { m = JSON.parse(t).error; } catch (e) { m = ''; } throw new Error(m || 'No se pudo generar el PDF'); });
      return r.blob();
    }).then(function (b) {
      var base = String(cu.nombre || 'cuenta').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), nombre = (/^caja/.test(base) ? '' : 'caja-') + base + '-' + d + '_' + h + '.pdf';
      if (CJ.pdf && CJ.pdf.url) { try { URL.revokeObjectURL(CJ.pdf.url); } catch (e) { /* nada */ } }
      CJ.pdf = { blob: b, nombre: nombre, url: URL.createObjectURL(b) };
      res.innerHTML = '<div style="font-weight:700;color:var(--ok,#2e9e5b)">PDF listo ✔</div><div class="ped-sub" style="margin:2px 0 6px">' + esc(nombre) + '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" style="text-decoration:none;text-align:center" href="' + CJ.pdf.url + '" target="_blank" rel="noopener" download="' + esc(nombre) + '">Abrir / descargar</a>' +
        '<button class="btn sec" onclick="IMP.cajaPdfCompartir()">Compartir</button></div>';
      go.disabled = false; go.textContent = 'Generar de nuevo';
    }).catch(function (e) { res.innerHTML = '<div class="ped-sub" style="color:var(--bad,#e5484d)">' + esc(e.message || e) + '</div>'; go.disabled = false; });
  }
  function cajaPdfCompartir() {
    var p = CJ.pdf; if (!p) return;
    try {
      var f = new File([p.blob], p.nombre, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [f] })) { navigator.share({ files: [f], title: p.nombre }).catch(function () { /* cancelado */ }); return; }
    } catch (e) { /* sigue abajo */ }
    toast('Este dispositivo no permite compartir: usá "Abrir / descargar"');
  }

  // ------------------------------------------------------------ MULC: despachos pendientes de ingresar al MULC
  var MC = { d: [], p: {}, q: '', f: 'pend' };
  function mulcCargar() {
    return Promise.all([
      rest('v_despachos_mulc?select=id,numero,fecha_oficializacion,cond_venta,importe_fob,saldo_inicial,transferido_excel,proveedor,trader_txt,op_texto,operacion_ids,observacion,aplicado,saldo,trader_app&order=fecha_oficializacion.asc,numero&limit=3000'),
      rest('despachos_mulc_pagos?select=id,despacho_id,fecha,importe_usd,nota&order=fecha,creado_en&limit=5000'),
      despCargar()
    ]).then(function (r) {
      MC.d = r[0]; MC.p = {};
      r[1].forEach(function (x) { (MC.p[x.despacho_id] = MC.p[x.despacho_id] || []).push(x); });
    });
  }
  function mulcRefrescar() { if (E.sol === 'dash') dash(); else mulc(); }
  function mulc() {
    E.sol = 'mulc';
    $('vImport').innerHTML = '<div class="vacio">Cargando MULC…</div>';
    mulcCargar().then(mulcPintar).catch(function (e) { $('vImport').innerHTML = '<div class="vacio">' + esc(e.message === 'sin_sesion' ? 'Cerrá sesión y volvé a entrar para conectar Comex.' : e.message) + '</div>'; });
  }
  function mulcEstado(x) {
    var s = Number(x.saldo), a = Number(x.aplicado);
    if (s <= 0.005) return ['Pagado', 'var(--ok,#2e9e5b)'];
    return a > 0 ? ['Parcial', '#d98a00'] : ['Pendiente', 'var(--bad)'];
  }
  // dentro de cada trade/proveedor, los despachos se separan por empresa (importadora de la operación) con su subtotal
  function mulcPorEmpresa(g, empDe) {
    var l = [], ix = {};
    g.xs.forEach(function (x) {
      var n = empDe(x) || 'Sin empresa';
      if (ix[n] == null) { ix[n] = l.length; l.push({ n: n, xs: [], sg: 0, fob: 0, apl: 0 }); }
      var e = l[ix[n]]; e.xs.push(x); e.sg += Math.max(0, Number(x.saldo)); e.fob += Number(x.importe_fob) || 0; e.apl += Number(x.aplicado) || 0;
    });
    return l.sort(function (a, b) { return (b.sg - a.sg) || (a.n < b.n ? -1 : 1); });
  }
  function mulcPintar(soloLista) {
    var rec = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;min-width:0;overflow-wrap:anywhere';
    var tit = 'font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5b7fa8;margin-bottom:6px';
    var q = norm(MC.q), pend = 0, apl = 0, nPend = 0;
    MC.d.forEach(function (x) { var s = Number(x.saldo); if (s > 0.005) { pend += s; nPend++; } apl += Number(x.aplicado); });
    // empresa (Murano / Texmood) = importador de la(s) operación(es) del despacho
    var opsPorId = {}; (E.ops || []).forEach(function (o) { opsPorId[o.id] = o; });
    var empDe = function (x) {
      var n = []; (x.operacion_ids || []).forEach(function (id) { var o = opsPorId[id], e = o && o.pedido && o.pedido.importador && o.pedido.importador.nombre; if (e && n.indexOf(e) < 0) n.push(e); });
      return n.join(' / ');
    };
    // búsqueda por monto: acepta 1234, 1.234,56 o 1234.56 (contra saldo, FOB, saldo inicial y pagos aplicados)
    var qd = String(MC.q || '').replace(/[\s$.,]/g, ''), qNum = /^\d{2,}$/.test(qd) ? qd : '';
    var montoOk = function (x) {
      if (!qNum) return false;
      return [x.saldo, x.importe_fob, x.saldo_inicial, x.aplicado].some(function (m) {
        m = Math.abs(Number(m)); if (!isFinite(m)) return false;
        return String(Math.round(m * 100)).indexOf(qNum) >= 0 || String(Math.round(m)).indexOf(qNum) >= 0;
      });
    };
    var lista = MC.d.filter(function (x) {
      var s = Number(x.saldo);
      if (MC.f === 'pend' && !(s > 0.005)) return false;
      if (MC.f === 'pag' && s > 0.005) return false;
      return !q || norm([x.numero, x.proveedor, x.op_texto, x.trader_txt, x.trader_app, empDe(x)].join(' ')).indexOf(q) >= 0 || montoOk(x);
    });
    // agrupa por la trade; si es directa con el proveedor, por el proveedor
    var grupos = [], gi = {};
    lista.forEach(function (x) {
      var k = x.trader_app ? 'trade:' + mulcCanon(x.trader_app) : 'prov:' + mulcCanon(x.proveedor);
      if (gi[k] == null) { gi[k] = grupos.length; grupos.push({ k: k, n: x.trader_app || x.proveedor || 'Sin proveedor', trade: !!x.trader_app, xs: [], sg: 0 }); }
      var g = grupos[gi[k]]; g.xs.push(x); g.sg += Math.max(0, Number(x.saldo));
    });
    grupos.sort(function (a, b) { return (b.sg - a.sg) || (a.n < b.n ? -1 : 1); });
    var h = cabComex() + solapas('mulc') + despHtml(rec, tit);
    h += '<div style="' + rec + '"><div style="' + tit + '">Pendiente de ingresar al MULC</div>' +
      '<div style="font-size:22px;font-weight:800">' + fmt(pend) + ' USD</div>' +
      '<div class="ped-sub" style="margin:2px 0 0">' + nPend + ' despachos con saldo · ya aplicado con pagos registrados: ' + fmt(apl) + ' USD</div></div>';
    h += '<input class="buscar" placeholder="Buscar despacho, OP, proveedor, empresa o monto" value="' + esc(MC.q) + '" oninput="IMP.mulcBuscar(this.value)" id="mcQ">' +
      '<select style="width:100%;margin:6px 0" onchange="IMP.mulcFiltro(this.value)">' +
      [['pend', 'Con saldo pendiente'], ['pag', 'Pagados'], ['todos', 'Todos']].map(function (k) { return '<option value="' + k[0] + '"' + (MC.f === k[0] ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select>';
    MC.ab = MC.ab || {};
    var listaH = grupos.length ? grupos.map(function (g) {
      var abierto = !!q || !!qNum || !!MC.ab[g.k];
      var fobT = 0, aplT = 0; g.xs.forEach(function (x) { fobT += Number(x.importe_fob) || 0; aplT += Number(x.aplicado) || 0; });
      return '<div style="border:1px solid var(--line,#d5deea);border-radius:12px;padding:0;margin:8px 0;background:var(--card-2,#f3f8ff);overflow:hidden">' +
        '<div role="button" aria-expanded="' + abierto + '" onclick="IMP.mulcGrupo(\'' + encodeURIComponent(g.k) + '\')" style="cursor:pointer;padding:10px 12px">' +
        '<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start"><span style="min-width:0"><b style="font-size:15px;overflow-wrap:anywhere">' + esc(g.n) + '</b>' +
        '<span class="ped-sub" style="margin:0;display:block">' + (g.trade ? 'Trade' : 'Proveedor directo') + ' · ' + g.xs.length + (g.xs.length === 1 ? ' despacho' : ' despachos') + '</span></span>' +
        '<span style="display:flex;align-items:center;gap:8px;white-space:nowrap"><span style="text-align:right"><span class="ped-sub" style="margin:0;display:block;font-size:11px">pendiente</span><b style="font-size:16px">' + fmt(g.sg) + '</b></span>' +
        '<span style="font-size:16px;color:var(--text-secondary,#5b6b80)">' + (abierto ? '▾' : '▸') + '</span></span></div>' +
        '<div class="ped-sub" style="margin:6px 0 0">FOB ' + fmt(fobT) + ' · aplicado ' + fmt(aplT) + '</div></div>' +
        (abierto ? '<div style="padding:0 8px 8px">' : '') + (abierto ?
        mulcPorEmpresa(g, empDe).map(function (e) {
          var ek = g.k + '|' + e.n, ea = !!q || !!qNum || !!MC.ab[ek];
          return '<div style="border-top:1px solid var(--line,#d5deea);margin-top:6px">' +
            '<div role="button" aria-expanded="' + ea + '" onclick="IMP.mulcGrupo(\'' + encodeURIComponent(ek) + '\')" style="cursor:pointer;padding:8px 6px 4px">' +
            '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><span style="font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#5b7fa8;min-width:0;overflow-wrap:anywhere">' + (ea ? '▾ ' : '▸ ') + esc(e.n) + ' · ' + e.xs.length + (e.xs.length === 1 ? ' despacho' : ' despachos') + '</span>' +
            '<span style="white-space:nowrap;font-size:13px"><span class="ped-sub" style="margin:0;font-size:11px">pendiente </span><b>' + fmt(e.sg) + '</b></span></div>' +
            '<div class="ped-sub" style="margin:2px 0 0">FOB ' + fmt(e.fob) + ' · aplicado ' + fmt(e.apl) + '</div></div>' +
            (ea ? e.xs.map(function (x) {
              var st = mulcEstado(x), a = Number(x.aplicado), emp = empDe(x);
              return '<div class="pedido" onclick="IMP.mulcVer(\'' + x.id + '\')" style="cursor:pointer;margin:4px 0">' +
            '<div class="ped-top"><span class="ped-nom" style="font-size:14px">' + esc(x.numero) + '</span>' +
            '<span style="font-weight:800;white-space:nowrap">' + fmt(Math.max(0, Number(x.saldo))) + '</span></div>' +
            '<div class="ped-sub"><b>' + (x.op_texto ? 'OP ' + esc(x.op_texto) : 'Sin operación') + '</b>' + (x.proveedor ? ' · ' + esc(x.proveedor) : '') + (emp ? ' · <b>' + esc(emp) + '</b>' : '') + '</div>' +
            '<div class="ped-sub">' + esc(fecha(x.fecha_oficializacion)) + ' · ' + esc(x.cond_venta || '') + ' · FOB ' + fmt(x.importe_fob) + (a > 0 ? ' · pagado ' + fmt(a) : '') +
            ' · <b style="color:' + st[1] + '">' + st[0] + '</b></div></div>';
            }).join('') : '') + '</div>';
        }).join('') + '</div>' : '') + '</div>';
    }).join('') : '<div class="vacio">No hay despachos para este filtro.</div>';
    // al escribir solo se redibuja la lista: el campo no se recrea, así el teclado numérico no se resetea
    if (soloLista && $('mcLista')) { $('mcLista').innerHTML = listaH; return; }
    $('vImport').innerHTML = h + '<div id="mcLista">' + listaH + '</div>';
  }
  function mulcGrupo(k) { k = decodeURIComponent(k); MC.ab = MC.ab || {}; MC.ab[k] = !MC.ab[k]; mulcPintar(true); }
  function mulcBuscar(v) { MC.q = v; mulcPintar(true); }
  function mulcFiltro(v) { MC.f = v; mulcPintar(); }
  function mulcVer(id) {
    var x = MC.d.filter(function (k) { return k.id === id; })[0]; if (!x) return;
    var s = Math.max(0, Number(x.saldo)), ps = MC.p[id] || [], st = mulcEstado(x);
    var ed = MC.edit ? ps.filter(function (p) { return p.id === MC.edit; })[0] : null; if (!ed) MC.edit = null;
    var fila = function (a, b) { return '<div style="display:flex;justify-content:space-between;gap:10px;padding:3px 0;border-bottom:1px solid var(--line,#e3eaf3)"><span class="ped-sub" style="margin:0">' + a + '</span><b style="text-align:right;overflow-wrap:anywhere">' + b + '</b></div>'; };
    $('hoja').innerHTML = '<h2 class="vt">Despacho' + CRUZ + '</h2>' +
      '<div style="font-weight:800;font-size:16px;margin-bottom:6px">' + esc(x.numero) + ' <span style="font-size:13px;color:' + st[1] + '">' + st[0] + '</span></div>' +
      fila('Oficializado', esc(fecha(x.fecha_oficializacion)) + ' · ' + esc(x.cond_venta || '')) +
      fila('Operación', esc(x.op_texto || 'Sin operación')) + fila('Proveedor', esc(x.proveedor || '—')) + fila('Trader', esc(x.trader_txt || '—')) +
      fila('Importe FOB', fmt(x.importe_fob) + ' USD') + fila('Saldo al cargarlo (Macro)', fmt(x.saldo_inicial) + ' USD') +
      (x.transferido_excel != null ? fila('Transferido según Excel', fmt(x.transferido_excel) + ' USD') : '') +
      fila('Pagos aplicados', fmt(x.aplicado) + ' USD') + fila('Saldo pendiente', fmt(s) + ' USD') +
      (x.observacion ? '<div class="ped-sub" style="margin:8px 0 0">' + esc(x.observacion) + '</div>' : '') +
      (ps.length ? '<div class="sub" style="margin-top:10px">Pagos aplicados</div>' + ps.map(function (p) {
        return '<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;padding:4px 0;border-bottom:1px solid var(--line,#e3eaf3)"><span class="ped-sub" style="margin:0;overflow-wrap:anywhere">' + esc(fecha(p.fecha)) + ' · ' + esc(p.nota || '') + '</span>' +
          '<span style="white-space:nowrap"><b>' + fmt(p.importe_usd) + '</b> <button class="chip" title="Modificar pago" aria-label="Modificar pago" style="padding:0;margin-left:8px;width:30px;height:30px;font-size:15px;line-height:1;color:var(--accent,#2f6fb0)" onclick="IMP.mulcEditar(\'' + p.id + '\',\'' + id + '\')">✎</button>' + tachoBtn('IMP.mulcQuitar(\'' + p.id + '\',\'' + id + '\')', 'Quitar pago') + '</span></div>'; }).join('') : '') +
      '<div class="sub" style="margin-top:12px">' + (ed ? 'Modificar el pago' : 'Registrar un pago aplicado a este despacho') + '</div>' +
      dato('mcFec', 'Fecha', ed ? ed.fecha : hoyIso(), 'date') + dato('mcImp', 'Importe (USD)', ed ? ed.importe_usd : (s > 0 ? s : ''), 'number') + dato('mcNota', 'Nota (referencia del envío, etc.)', ed ? (ed.nota || '') : '') +
      '<div class="acciones" style="margin-top:14px"><button class="btn" onclick="IMP.mulcPagar(\'' + id + '\')">' + (ed ? 'Guardar cambio' : 'Aplicar pago') + '</button>' +
      (ed ? '<button class="btn sec" onclick="IMP.mulcEditar(null,\'' + id + '\')">Cancelar</button>' : '<button class="btn sec" onclick="cerrarHoja()">Cerrar</button>') + '</div>';
    $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
  }
  // recarga los datos y vuelve a abrir el mismo despacho (no se sale a la lista)
  function mulcRecargarVer(id) {
    return mulcCargar().then(function () { if (E.sol === 'dash') dash(); else mulcPintar(); mulcVer(id); });
  }
  function mulcEditar(pid, did) { MC.edit = pid || null; mulcVer(did); }
  function mulcPagar(id) {
    var x = MC.d.filter(function (k) { return k.id === id; })[0]; if (!x) return;
    var imp = Number($('mcImp').value), f = vv('mcFec'), eid = MC.edit;
    var ant = eid ? (MC.p[id] || []).filter(function (p) { return p.id === eid; })[0] : null;
    if (!(imp > 0)) { toast('Poné un importe mayor a cero'); return; }
    if (!f) { toast('Poné la fecha'); return; }
    var disp = Number(x.saldo) + (ant ? Number(ant.importe_usd) : 0);
    if (imp > disp + 0.005) { toast('El importe supera el saldo del despacho (' + fmt(Math.max(0, disp)) + ')'); return; }
    var q = eid ? rest('despachos_mulc_pagos?id=eq.' + eid, { metodo: 'PATCH', cuerpo: { fecha: f, importe_usd: imp, nota: vv('mcNota') || (ant && ant.nota) || 'Cargado a mano' } })
                : rest('despachos_mulc_pagos', { metodo: 'POST', cuerpo: { despacho_id: id, fecha: f, importe_usd: imp, nota: vv('mcNota') || 'Cargado a mano', creado_por: ses && ses.uid } });
    q.then(function () {
      (x.operacion_ids || []).slice(0, 1).forEach(function (op) { bitacora(op, eid ? 'mulc: pago modificado en despacho' : 'mulc: pago aplicado a despacho', eid ? { despacho: x.numero, antes: { importe: ant.importe_usd, fecha: ant.fecha }, importe: imp, fecha: f } : { despacho: x.numero, importe: imp, fecha: f }); });
      MC.edit = null; toast(eid ? 'Pago modificado' : 'Pago aplicado'); return mulcRecargarVer(id);
    }).catch(function (e) { toast(e.message || e); });
  }
  function mulcQuitar(pid, did) {
    if (!confirm('¿Quitar este pago del despacho? Vuelve a quedar pendiente ese importe.')) return;
    rest('despachos_mulc_pagos?id=eq.' + pid, { metodo: 'DELETE' }).then(function () { MC.edit = null; toast('Pago quitado'); return mulcRecargarVer(did); }).catch(function (e) { toast(e.message || e); });
  }

  // ------------------------------------------------------------ solapa Órdenes de pedido (operaciones pendientes de aprobación)
  var OR = { lista: [], est: 'pendiente', q: '', abierta: {}, cat: null, f: null };
  var OR_COL = { pendiente: ['#fff1cc', '#7a5200', 'Pendiente'], aprobada: ['#dcf2e2', '#1b6b34', 'Aprobada'], rechazada: ['#fde3e3', '#9b1c1c', 'Rechazada'] };
  var OR_REC = 'background:var(--card,#fff);border:1px solid var(--line,#d5deea);border-radius:12px;padding:10px 12px;margin:8px 0;min-width:0;overflow-wrap:anywhere';
  function ordTotal(o) {
    var s = 0; (o.items || []).forEach(function (i) { s += Number(i.cantidad || 0) * Number(i.precio_unit || 0); });
    return s > 0 ? s : Number(o.importe_estimado || 0);
  }
  function ord() {
    E.sol = 'ord'; $('vImport').innerHTML = '<div class="vacio">Cargando órdenes de pedido…</div>';
    return rest('ordenes_pedido?select=*,importador:importadores(nombre),proveedor:proveedores(nombre),trader:traders(nombre),items:ordenes_pedido_items(id,linea,codigo,detalle,cantidad,precio_unit,curva)&order=creado_en.desc&limit=400')
      .then(function (l) { OR.lista = l || []; ordPintar(); })
      .catch(function (e) { $('vImport').innerHTML = cabComex('') + '<div class="vacio">No pude cargar las órdenes: ' + esc(e.message || e) + '</div>'; });
  }
  function ordPintar() {
    var n = { pendiente: 0, aprobada: 0, rechazada: 0 };
    OR.lista.forEach(function (o) { n[o.estado] = (n[o.estado] || 0) + 1; });
    var sel = [['pendiente', 'Pendientes de aprobación (' + n.pendiente + ')'], ['aprobada', 'Aprobadas (' + n.aprobada + ')'], ['rechazada', 'Rechazadas (' + n.rechazada + ')'], ['todas', 'Todas (' + OR.lista.length + ')']];
    $('vImport').innerHTML = cabComex('') +
      '<div style="display:flex;align-items:center;gap:8px;margin:4px 2px 6px"><div style="font-size:18px;font-weight:800;flex:1">Órdenes de pedido</div>' +
      (can('ord.cargar') ? '<button class="btn" style="padding:8px 14px" onclick="IMP.ordNueva()">＋ Nueva orden</button>' : '') + '</div>' +
      '<select style="width:100%;margin-bottom:8px" aria-label="Estado" onchange="IMP.ordEstado(this.value)">' + sel.map(function (k) { return '<option value="' + k[0] + '"' + (OR.est === k[0] ? ' selected' : '') + '>' + k[1] + '</option>'; }).join('') + '</select>' +
      '<input type="search" autocomplete="off" placeholder="Buscar por número, proveedor o producto…" value="' + esc(OR.q) + '" oninput="IMP.ordBuscar(this.value)" style="width:100%"><div id="ordLista"></div>';
    ordLista();
  }
  function ordEstado(v) { OR.est = v; ordLista(); }
  function ordBuscar(v) { OR.q = v; ordLista(); }
  function ordAbrir(id) { OR.abierta[id] = !OR.abierta[id]; ordLista(); }
  function ordLista() {
    var q = norm(OR.q), box = $('ordLista'); if (!box) return;
    var l = OR.lista.filter(function (o) {
      if (OR.est !== 'todas' && o.estado !== OR.est) return false;
      if (!q) return true;
      return norm([o.numero, (o.importador || {}).nombre, (o.proveedor || {}).nombre, (o.trader || {}).nombre, o.comentario, (o.items || []).map(function (i) { return i.detalle + ' ' + (i.codigo || ''); }).join(' ')].join(' ')).indexOf(q) >= 0;
    });
    if (!l.length) { box.innerHTML = '<div class="vacio">' + (OR.lista.length ? 'No hay órdenes con ese filtro.' : 'Todavía no hay órdenes de pedido.') + '</div>'; return; }
    box.innerHTML = l.map(function (o) {
      var c = OR_COL[o.estado] || OR_COL.pendiente, ab = !!OR.abierta[o.id], tot = ordTotal(o), its = (o.items || []).slice().sort(function (a, b) { return a.linea - b.linea; });
      var prod = its.length ? esc(its[0].detalle) + (its.length > 1 ? ' y ' + (its.length - 1) + ' más' : '') : 'Sin productos';
      var h = '<div style="' + OR_REC + ';cursor:pointer" onclick="IMP.ordAbrir(\'' + o.id + '\')">' +
        '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div style="min-width:0"><b>' + esc(o.numero) + '</b>' +
        '<div class="ped-sub" style="margin:2px 0 0">' + esc((o.importador || {}).nombre || 'Sin importadora') + ' · ' + esc(String((o.proveedor || {}).nombre || 'Sin proveedor').toUpperCase()) + ((o.trader || {}).nombre ? ' · ' + esc(o.trader.nombre) : '') + '</div></div>' +
        '<span style="font-size:12px;padding:2px 9px;border-radius:9px;background:' + c[0] + ';color:' + c[1] + ';white-space:nowrap;font-weight:700">' + c[2] + '</span></div>' +
        '<div style="display:flex;justify-content:space-between;gap:8px;margin-top:6px;align-items:baseline"><span class="ped-sub" style="margin:0;min-width:0">' + (o.incoterm ? esc(o.incoterm) + ' · ' : '') + prod + '</span>' +
        '<b style="white-space:nowrap">USD ' + fmt(tot) + '</b>' + '</div>' +
        '<div class="ped-sub" style="margin:4px 0 0">Cargó ' + esc(String(o.creado_por_mail || '').split('@')[0]) + ' · ' + fecha(String(o.creado_en).slice(0, 10)) + (o.proforma_path ? ' · proforma adjunta' : '') + '<span style="float:right;color:#8aa0bd">' + (ab ? '▲' : '▼') + '</span></div>';
      if (ab) {
        h += '<div style="margin-top:8px;border-top:1px solid var(--line,#d5deea);padding-top:8px" onclick="event.stopPropagation()"><div class="sub" style="margin:0 0 4px">Productos (' + its.length + ')</div>' +
          its.map(function (i) {
            return '<div style="display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-top:1px dashed var(--line,#d5deea)"><div style="min-width:0"><b style="font-size:14px">' + esc(i.detalle) + '</b>' +
              '<div class="ped-sub" style="margin:0">' + (i.codigo ? esc(i.codigo) + ' · ' : '') + fmt(i.cantidad).replace(/,00$/, '') + ' u.' + (Number(i.precio_unit) > 0 ? ' × USD ' + fmt(i.precio_unit) : '') + '</div>' + cvLectura(i.curva) + '</div>' +
              (Number(i.precio_unit) > 0 ? '<span style="white-space:nowrap;font-size:14px">' + fmt(Number(i.cantidad) * Number(i.precio_unit)) + '</span>' : '') + '</div>';
          }).join('') +
          (its.some(function (i) { return Number(i.precio_unit) > 0; }) ? '' : '<div class="ped-sub">Importe estimado cargado a mano: USD ' + fmt(o.importe_estimado || 0) + '</div>') +
          (o.comentario ? '<div class="sub" style="margin:8px 0 2px">Comentario</div><div class="ped-sub" style="white-space:pre-wrap;margin:0">' + esc(o.comentario) + '</div>' : '') +
          '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn sec" style="padding:6px 12px" onclick="IMP.ordPdf(\'' + o.id + '\')">Imprimir PDF</button>' + (o.proforma_path ? '<button class="btn sec" style="padding:6px 12px" onclick="IMP.ordProforma(\'' + o.id + '\')">Ver proforma</button>' : '') + '</div>';
        if (o.estado === 'rechazada') h += '<div class="ped-msg" style="margin-top:8px">Rechazada por ' + esc(String(o.resuelto_por_mail || '').split('@')[0]) + ' el ' + fecha(String(o.resuelto_en || '').slice(0, 10)) + '. Motivo: ' + esc(o.motivo_rechazo || '—') + '</div>';
        if (o.estado === 'aprobada') h += '<div class="ped-sub" style="margin-top:8px">Aprobada por ' + esc(String(o.resuelto_por_mail || '').split('@')[0]) + ' el ' + fecha(String(o.resuelto_en || '').slice(0, 10)) + '.</div>' +
          (o.operacion_id ? '<div style="margin-top:6px"><button class="btn sec" style="padding:6px 12px" onclick="IMP.ficha(\'' + o.operacion_id + '\')">Ver la operación</button></div>' : '');
        if (o.estado === 'pendiente') {
          var mia = o.creado_por && ses && o.creado_por === ses.uid;
          h += '<div style="display:flex;gap:8px;margin-top:10px;align-items:center">' +
            (can('ord.aprobar') ? '<button class="btn" style="flex:1" onclick="IMP.ordAprobar(\'' + o.id + '\')">✓ Aprobar</button><button class="btn sec" style="flex:1" onclick="IMP.ordRechazarPedir(\'' + o.id + '\')">✕ Rechazar</button>' : '<div class="ped-sub" style="flex:1;margin:0">Esperando aprobación.</div>') +
            ((mia && can('ord.cargar')) || E.perm.admin ? tachoBtn('IMP.ordEliminar(\'' + o.id + '\')', 'Eliminar orden', 'flex:0 0 auto') : '') + '</div>';
        }
        h += '</div>';
      }
      return h + '</div>';
    }).join('');
  }
  function ordProforma(id) {
    var o = OR.lista.filter(function (x) { return x.id === id; })[0]; if (!o || !o.proforma_path) return;
    firmar([o.proforma_path]).then(function (m) {
      var u = m[o.proforma_path]; if (!u) { toast('No pude abrir la proforma'); return; }
      if (!window.open(u, '_blank')) location.href = u;
    });
  }
  function ordAprobar(id) {
    var o = OR.lista.filter(function (x) { return x.id === id; })[0] || {};
    if (!confirm('¿Aprobar ' + (o.numero || 'la orden') + '? Se crea la operación en "Pedido sin señar" con sus productos.')) return;
    rest('rpc/aprobar_orden', { metodo: 'POST', cuerpo: { p_id: id } })
      .then(function (r) { E.opsViejas = true; toast('Operación creada: ' + r.codigo_interno + ' (Pedido sin señar)'); return ord(); })
      .catch(function (e) { toast(e.message || e); });
  }
  function ordRechazarPedir(id) {
    var o = OR.lista.filter(function (x) { return x.id === id; })[0] || {};
    $('hoja').innerHTML = '<h2 class="vt" style="display:flex;align-items:center;gap:8px">Rechazar ' + esc(o.numero || 'orden') + CRUZ + '</h2>' +
      '<div class="sub">Motivo (lo ve quien la cargó)</div><textarea id="ordMot" rows="3" style="width:100%" placeholder="Ej.: precio fuera de lo acordado"></textarea>' +
      '<div class="acciones" style="margin-top:12px"><button class="btn" onclick="IMP.ordRechazar(\'' + id + '\')">Rechazar orden</button><button class="btn sec" onclick="cerrarHoja()">Cancelar</button></div>';
    $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
  }
  function ordRechazar(id) {
    var m = ($('ordMot').value || '').trim(); if (!m) { toast('Escribí el motivo del rechazo'); return; }
    rest('rpc/rechazar_orden', { metodo: 'POST', cuerpo: { p_id: id, p_motivo: m } })
      .then(function () { cerrarHoja(); toast('Orden rechazada'); return ord(); })
      .catch(function (e) { toast(e.message || e); });
  }
  function ordEliminar(id) {
    var o = OR.lista.filter(function (x) { return x.id === id; })[0] || {};
    if (!confirm('¿Eliminar ' + (o.numero || 'la orden') + '? No se puede deshacer.')) return;
    rest('ordenes_pedido?id=eq.' + id, { metodo: 'DELETE' }).then(function () { toast('Orden eliminada'); return ord(); }).catch(function (e) { toast(e.message || e); });
  }
  // ---- alta de una orden: datos generales + varios productos
  function ordCatalogo() {
    if (OR.cat) return Promise.resolve(OR.cat);
    return Promise.all([rest('importadores?select=id,nombre&order=nombre'), rest('proveedores?select=id,nombre&order=nombre'), rest('traders?select=id,nombre&order=nombre')])
      .then(function (r) { OR.cat = { imps: r[0] || [], provs: r[1] || [], trs: r[2] || [] }; return OR.cat; });
  }
  function ordNueva() {
    OR.f = { imp: '', prov: '', tr: '', inc: '', estimado: '', com: '', archivo: null, items: [{ codigo: '', detalle: '', cantidad: '1', precio: '', cv: null }] };
    ordCatalogo().then(function () { ordForm(); }).catch(function (e) { toast(e.message || e); });
  }
  function ordLeer() {
    var f = OR.f; if (!f || !$('ordImp')) return;
    f.imp = $('ordImp').value; f.prov = $('ordProv').value; f.tr = $('ordTr').value; f.inc = $('ordInc').value; f.estimado = $('ordEst').value; f.com = $('ordCom').value;
    f.items.forEach(function (it, n) { it.detalle = $('ordDet' + n).value; it.codigo = $('ordCod' + n).value; it.cantidad = $('ordCan' + n).value; it.precio = $('ordPre' + n).value; cvLeer(n, it); });
  }
  function ordTot() {
    var s = 0; OR.f.items.forEach(function (it, n) { s += Number($('ordCan' + n).value || 0) * Number($('ordPre' + n).value || 0); });
    var t = $('ordTotal'); if (t) t.textContent = s > 0 ? 'Total de los productos: USD ' + fmt(s) : 'Sin precios: cargá el importe estimado abajo';
    var e = $('ordEstBox'); if (e) e.style.display = s > 0 ? 'none' : 'block';
  }
  function ordForm() {
    var f = OR.f, c = OR.cat;
    function combo(id, lista, tit, val) { return '<div class="sub">' + tit + '</div>' + cb(id, lista.map(function (x) { return { v: x.id || x.nombre, t: x.nombre }; }), val, '', 'width:100%;margin:2px 0'); }
    var inc = ['FOB', 'EXW', 'FCA', 'CIF', 'CFR', 'CIP', 'DAP', 'DDP'].map(function (x) { return { nombre: x }; });
    var h = cabComex('') + '<div style="font-size:18px;font-weight:800;margin:4px 2px 2px">Nueva orden de pedido</div>' +
      '<div class="ped-sub" style="margin:0 2px 6px">Queda pendiente hasta que alguien con permiso la apruebe; al aprobarla se crea la operación.</div>' +
      '<div style="' + OR_REC + '">' + combo('ordImp', c.imps, 'Importadora', f.imp) + combo('ordProv', c.provs, 'Proveedor del exterior', f.prov) +
      combo('ordTr', c.trs, 'Trader (si no hay, dejalo vacío)', f.tr) + combo('ordInc', inc, 'Condición de venta', f.inc) + '</div>' +
      '<div style="font-size:15px;font-weight:800;margin:10px 2px 0">Productos</div>';
    f.items.forEach(function (it, n) {
      h += '<div style="' + OR_REC + '"><div style="display:flex;align-items:center;gap:8px"><b style="flex:1">Producto ' + (n + 1) + '</b>' + (f.items.length > 1 ? tachoBtn('IMP.ordItemQuitar(' + n + ')', 'Quitar este producto') : '') + '</div>' +
        '<div class="sub">Descripción</div><input id="ordDet' + n + '" value="' + esc(it.detalle) + '" placeholder="Ej.: Camperas de abrigo" style="width:100%">' +
        '<div class="sub">Código (opcional)</div><input id="ordCod' + n + '" value="' + esc(it.codigo) + '" style="width:100%">' +
        '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px"><div><div class="sub">Cantidad</div><input id="ordCan' + n + '" type="number" inputmode="decimal" step="any" min="0" value="' + esc(it.cantidad) + '" oninput="IMP.ordTot()" style="width:100%"></div>' +
        '<div><div class="sub">Precio unit. (USD)</div><input id="ordPre' + n + '" type="number" inputmode="decimal" step="any" min="0" value="' + esc(it.precio) + '" oninput="IMP.ordTot()" style="width:100%"></div></div>' + cvHtml(n, it) + '</div>';
    });
    h += '<button class="btn sec" style="width:100%;margin:2px 0 8px" onclick="IMP.ordItemMas()">＋ Agregar otro producto</button>' +
      '<div id="ordTotal" class="ped-sub" style="font-weight:700;margin:0 2px 6px"></div>' +
      '<div style="' + OR_REC + '"><div id="ordEstBox"><div class="sub" style="margin-top:0">Importe estimado (USD), si todavía no hay precios</div><input id="ordEst" type="number" inputmode="decimal" step="any" min="0" value="' + esc(f.estimado) + '" style="width:100%"></div>' +
      '<div class="sub">Proforma (opcional)</div>' +
      (f.archivo ? '<div style="display:flex;align-items:center;gap:8px"><span style="flex:1;min-width:0;overflow-wrap:anywhere">' + esc(f.archivo.name) + '</span><button class="chip" style="text-transform:none" onclick="IMP.ordArchivo(null)">Quitar</button></div>'
                 : '<input id="ordFile" type="file" accept=".pdf,.xlsx,.xls,.jpg,.jpeg,.png" onchange="IMP.ordArchivo(this.files[0])" style="width:100%">') +
      '<div class="sub">Comentario para quien aprueba</div><textarea id="ordCom" rows="2" style="width:100%">' + esc(f.com) + '</textarea></div>' +
      '<div class="acciones" style="margin-top:12px"><button class="btn" onclick="IMP.ordGuardar(this)">Guardar orden</button><button class="btn sec" onclick="IMP.ord()">Cancelar</button></div><div class="ped-msg" id="ordMsg"></div>';
    $('vImport').innerHTML = h;
    ordTot();
    f.items.forEach(function (it, n) { if (it.cv) ordCvCalc(n); });
  }
  function ordArchivo(file) { ordLeer(); OR.f.archivo = file || null; ordForm(); }
  function ordItemMas() { ordLeer(); OR.f.items.push({ codigo: '', detalle: '', cantidad: '1', precio: '', cv: null }); ordForm(); var d = $('ordDet' + (OR.f.items.length - 1)); if (d) d.focus(); }
  function ordItemQuitar(n) { ordLeer(); OR.f.items.splice(n, 1); ordForm(); }
  function ordGuardar(btn) {
    ordLeer(); var f = OR.f, c = OR.cat, msg = $('ordMsg');
    var imp = f.imp || null, prov = f.prov || null, tr = f.tr || null;
    if (!imp) { msg.textContent = 'Elegí la importadora de la lista'; return; }
    if (!prov) { msg.textContent = 'Elegí el proveedor de la lista'; return; }
    var its = f.items.filter(function (i) { return i.detalle.trim(); });
    if (!its.length) { msg.textContent = 'Cargá al menos un producto con su descripción'; return; }
    if (its.some(function (i) { return !(Number(i.cantidad) > 0); })) { msg.textContent = 'Cada producto necesita una cantidad mayor a cero'; return; }
    var cvErr = ''; its.forEach(function (i, n) { var q = i.cv ? cvPayload(i.cv) : null; if (q && q.err && !cvErr) cvErr = 'Producto ' + (n + 1) + ': ' + q.err; });
    if (cvErr) { msg.textContent = cvErr; return; }
    var total = 0; its.forEach(function (i) { total += Number(i.cantidad) * Number(i.precio || 0); });
    btn.disabled = true; msg.textContent = 'Guardando…';
    var id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()), ruta = null, subida = Promise.resolve();
    if (f.archivo) {
      ruta = 'ordenes/' + id + '/' + f.archivo.name.replace(/[^A-Za-z0-9._-]+/g, '_');
      subida = f.archivo.arrayBuffer().then(function (b) { return subir(ruta, b, f.archivo.type || 'application/octet-stream'); });
    }
    subida.then(function () {
      return rest('ordenes_pedido', { metodo: 'POST', cuerpo: { id: id, importador_id: imp, proveedor_id: prov, trader_id: tr, incoterm: f.inc || null,
        importe_estimado: total > 0 ? null : (Number(f.estimado) > 0 ? Number(f.estimado) : null), comentario: f.com.trim() || null, proforma_path: ruta } });
    }).then(function () {
      return rest('ordenes_pedido_items', { metodo: 'POST', cuerpo: its.map(function (i, n) { return { orden_id: id, linea: n + 1, codigo: i.codigo.trim() || null, detalle: i.detalle.trim(), cantidad: Number(i.cantidad), precio_unit: Number(i.precio || 0), curva: i.cv ? cvPayload(i.cv) : null }; }) })
        .catch(function (e) { return rest('ordenes_pedido?id=eq.' + id, { metodo: 'DELETE' }).catch(function () {}).then(function () { throw e; }); });
    }).then(function () { OR.f = null; OR.est = 'pendiente'; toast('Orden guardada: queda pendiente de aprobación'); return ord(); })
      .catch(function (e) { btn.disabled = false; msg.textContent = 'No se pudo guardar: ' + (e.message || e); });
  }

  // ---- curva de talles y colores de cada producto de la orden (informativa: los cálculos se hacen sobre la PI final)
  var CV_TALLES = ['S', 'M', 'L', 'XL'];
  function cvNuevo() { var c = CV_TALLES.map(function () { return ''; }); return { modo: 'cant', talles: CV_TALLES.slice(), prop: '', colores: [{ n: '', c: c, t: '' }] }; }
  function cvTotal(cv) { var s = 0; cv.colores.forEach(function (co) { co.c.forEach(function (v) { s += Number(v) || 0; }); }); return s; }
  function cvPartes(txt) { return String(txt || '').split(/[^0-9.,]+/).filter(function (x) { return x !== ''; }).map(function (x) { return Number(x.replace(',', '.')) || 0; }); }
  function cvDistribuir(T, w) {
    var s = 0, r = [], f = [], u = 0, i; w.forEach(function (x) { s += x; });
    if (!(s > 0) || !(T > 0)) return w.map(function () { return 0; });
    w.forEach(function (x, j) { var v = T * x / s, b = Math.floor(v + 1e-9); r.push(b); u += b; f.push({ j: j, d: v - b }); });
    f.sort(function (a, b) { return b.d - a.d; });
    for (i = 0; i < T - u && i < f.length; i++) r[f[i].j]++;
    return r;
  }
  function cvLeer(n, it) {
    var cv = it.cv; if (!cv) return;
    cv.talles = cv.talles.map(function (t, j) { var e = $('ordTal' + n + '_' + j); return e ? e.value : t; });
    var pr = $('ordPr' + n); if (pr) cv.prop = pr.value;
    cv.colores.forEach(function (co, k) {
      var e = $('ordCn' + n + '_' + k); if (e) co.n = e.value;
      co.c = cv.talles.map(function (t, j) { var x = $('ordCc' + n + '_' + k + '_' + j); return x ? x.value : (co.c[j] == null ? '' : co.c[j]); });
      var t = $('ordCt' + n + '_' + k); if (t) co.t = t.value;
    });
  }
  function cvPayload(cv) {
    var tl = cv.talles.map(function (t) { return String(t).trim(); }), cols = [], err = '';
    cv.colores.forEach(function (co) {
      var c = co.c.map(function (v) { return Math.max(0, Math.round(Number(v) || 0)); }), s = 0; c.forEach(function (v) { s += v; });
      if (s <= 0) return;
      if (!String(co.n).trim()) err = 'poné el nombre de cada color que tenga cantidades';
      cols.push({ n: String(co.n).trim(), c: c });
    });
    if (!cols.length) return null;
    tl.forEach(function (t, j) { if (!t && cols.some(function (c) { return c.c[j] > 0; })) err = 'poné el nombre de cada talle que tenga cantidades'; });
    if (err) return { err: err };
    return { talles: tl, colores: cols, prop: cv.modo === 'prop' ? String(cv.prop).trim() : '' };
  }
  function cvHtml(n, it) {
    var cv = it.cv, ch = 'text-transform:none;font-size:13px', on = ';background:var(--accent,#3f5a80);color:#fff', cs = 'width:54px;padding:6px 4px;text-align:center', prop = cv && cv.modo === 'prop';
    if (!cv) return '<button type="button" class="chip" style="' + ch + ';margin-top:10px" onclick="IMP.ordCvAbrir(' + n + ')">＋ Curva de talles y colores</button>';
    var h = '<div style="margin-top:12px;border-top:1px dashed var(--line,#d5deea);padding-top:8px"><div style="display:flex;align-items:center;gap:8px"><b style="flex:1;font-size:14px">Curva de talles y colores</b>' + tachoBtn('IMP.ordCvQuitar(' + n + ')', 'Quitar la curva') + '</div>' +
      '<div style="display:flex;gap:6px;margin:6px 0"><button type="button" class="chip" style="' + ch + (prop ? '' : on) + '" onclick="IMP.ordCvModo(' + n + ',\'cant\')">Cantidad por talle</button><button type="button" class="chip" style="' + ch + (prop ? on : '') + '" onclick="IMP.ordCvModo(' + n + ',\'prop\')">Por proporción</button></div>';
    if (prop) h += '<div class="sub" style="margin-top:0">Proporción de talles, en el orden de la tabla</div><input id="ordPr' + n + '" value="' + esc(cv.prop) + '" placeholder="Ej.: 1-2-2-1" oninput="IMP.ordCvCalc(' + n + ')" style="width:100%"><div id="ordPrMsg' + n + '" class="ped-sub" style="color:#8E3B46;margin:2px 0 0"></div><div class="ped-sub" style="margin:2px 0 0">Poné el total de cada color y se reparte por talle.</div>';
    h += '<div style="overflow-x:auto;margin-top:6px"><table style="border-collapse:collapse;font-size:13px"><tr><td style="padding:2px 4px 2px 0;color:var(--muted,#6b7a90)">Color</td>';
    cv.talles.forEach(function (t, j) {
      h += '<td style="padding:2px;text-align:center"><input id="ordTal' + n + '_' + j + '" value="' + esc(t) + '" placeholder="Talle" style="' + cs + ';font-weight:700"><div style="line-height:1">' + (cv.talles.length > 1 ? '<button type="button" aria-label="Quitar el talle" onclick="IMP.ordCvTalleQ(' + n + ',' + j + ')" style="background:none;border:0;color:#e5484d;padding:2px 8px;cursor:pointer;font-size:12px">✕</button>' : '') + '</div></td>';
    });
    h += '<td style="padding:2px 0 2px 4px;text-align:right;color:var(--muted,#6b7a90)">Total</td></tr>';
    cv.colores.forEach(function (co, k) {
      h += '<tr><td style="padding:2px 4px 2px 0"><input id="ordCn' + n + '_' + k + '" value="' + esc(co.n) + '" placeholder="Color" style="width:92px;padding:6px"></td>';
      cv.talles.forEach(function (t, j) {
        h += '<td style="padding:2px"><input id="ordCc' + n + '_' + k + '_' + j + '" type="text" inputmode="numeric" value="' + esc(co.c[j] == null ? '' : co.c[j]) + '"' + (prop ? ' readonly style="' + cs + ';background:var(--card-2,#eaf2fc)"' : ' oninput="IMP.ordCvCalc(' + n + ')" style="' + cs + '"') + '></td>';
      });
      h += '<td style="padding:2px 0 2px 4px;text-align:right;white-space:nowrap">' + (prop ? '<input id="ordCt' + n + '_' + k + '" type="text" inputmode="numeric" value="' + esc(co.t) + '" placeholder="Total" oninput="IMP.ordCvCalc(' + n + ')" style="width:64px;padding:6px 4px;text-align:center">' : '<b id="ordRT' + n + '_' + k + '"></b>') +
        (cv.colores.length > 1 ? tachoBtn('IMP.ordCvColorQ(' + n + ',' + k + ')', 'Quitar el color') : '') + '</td></tr>';
    });
    h += '<tr style="border-top:1px solid var(--line,#d5deea)"><td style="padding:4px 4px 2px 0;font-weight:700">Total</td>';
    cv.talles.forEach(function (t, j) { h += '<td style="text-align:center"><b id="ordCT' + n + '_' + j + '"></b></td>'; });
    h += '<td style="text-align:right;padding-left:4px"><b id="ordGT' + n + '"></b></td></tr></table></div>' +
      '<div style="display:flex;gap:8px;margin-top:8px"><button type="button" class="chip" style="' + ch + '" onclick="IMP.ordCvColor(' + n + ')">＋ Color</button><button type="button" class="chip" style="' + ch + '" onclick="IMP.ordCvTalle(' + n + ')">＋ Talle</button></div></div>';
    return h;
  }
  function ordCvAbrir(n) { ordLeer(); OR.f.items[n].cv = cvNuevo(); ordForm(); }
  function ordCvQuitar(n) { ordLeer(); var it = OR.f.items[n]; if (it.cv && cvTotal(it.cv) > 0 && !confirm('¿Quitar la curva de este producto? La cantidad queda como está.')) return; it.cv = null; ordForm(); }
  function ordCvModo(n, m) {
    ordLeer(); var cv = OR.f.items[n].cv; if (!cv || cv.modo === m) return;
    if (m === 'prop') cv.colores.forEach(function (co) { var s = 0; co.c.forEach(function (v) { s += Number(v) || 0; }); co.t = s ? String(s) : ''; });
    cv.modo = m; ordForm();
  }
  function ordCvColor(n) { ordLeer(); var cv = OR.f.items[n].cv; cv.colores.push({ n: '', c: cv.talles.map(function () { return ''; }), t: '' }); ordForm(); }
  function ordCvColorQ(n, k) { ordLeer(); OR.f.items[n].cv.colores.splice(k, 1); ordForm(); }
  function ordCvTalle(n) { ordLeer(); var cv = OR.f.items[n].cv; cv.talles.push(''); cv.colores.forEach(function (co) { co.c.push(''); }); ordForm(); }
  function ordCvTalleQ(n, j) { ordLeer(); var cv = OR.f.items[n].cv; cv.talles.splice(j, 1); cv.colores.forEach(function (co) { co.c.splice(j, 1); }); ordForm(); }
  function ordCvCalc(n) {
    ordLeer(); var it = OR.f.items[n], cv = it && it.cv; if (!cv) return;
    var msg = $('ordPrMsg' + n); if (msg) msg.textContent = '';
    if (cv.modo === 'prop') {
      var w = cvPartes(cv.prop);
      if (w.length && w.length !== cv.talles.length) { if (msg) msg.textContent = 'La proporción tiene ' + w.length + ' partes y hay ' + cv.talles.length + ' talles'; }
      else cv.colores.forEach(function (co, k) {
        var r = w.length ? cvDistribuir(Number(String(co.t).replace(',', '.')) || 0, w) : cv.talles.map(function () { return 0; });
        co.c = r.map(function (v, j) { var x = $('ordCc' + n + '_' + k + '_' + j); if (x) x.value = v ? v : ''; return v ? v : ''; });
      });
    }
    var g = 0, ct = cv.talles.map(function () { return 0; });
    cv.colores.forEach(function (co, k) {
      var s = 0; co.c.forEach(function (v, j) { var q = Number(v) || 0; s += q; ct[j] += q; }); g += s;
      var e = $('ordRT' + n + '_' + k); if (e) e.textContent = s || '';
    });
    ct.forEach(function (v, j) { var e = $('ordCT' + n + '_' + j); if (e) e.textContent = v || ''; });
    var eg = $('ordGT' + n); if (eg) eg.textContent = g || '';
    var can = $('ordCan' + n); if (can) { if (g > 0) { can.value = g; can.readOnly = true; can.title = 'Es la suma de la curva'; } else { can.readOnly = false; can.title = ''; } }
    ordTot();
  }
  function cvLectura(cu) {
    if (!cu || !cu.colores || !cu.colores.length) return '';
    var gr = 'padding:1px 6px;text-align:right', mu = 'color:var(--muted,#6b7a90)', ct = cu.talles.map(function () { return 0; }), g = 0;
    var h = '<div style="overflow-x:auto;margin:4px 0 2px"><table style="border-collapse:collapse;font-size:12px"><tr><td style="padding:1px 8px 1px 0;' + mu + '">Color</td>' +
      cu.talles.map(function (t) { return '<td style="' + gr + ';' + mu + '">' + esc(t) + '</td>'; }).join('') + '<td style="' + gr + ';' + mu + '">Total</td></tr>';
    cu.colores.forEach(function (co) {
      var s = 0; h += '<tr><td style="padding:1px 8px 1px 0">' + esc(co.n) + '</td>';
      co.c.forEach(function (v, j) { s += v; ct[j] += v; h += '<td style="' + gr + '">' + (v || '') + '</td>'; });
      g += s; h += '<td style="' + gr + '"><b>' + s + '</b></td></tr>';
    });
    return h + '<tr style="border-top:1px solid var(--line,#d5deea)"><td style="padding:1px 8px 1px 0"><b>Total</b></td>' + ct.map(function (v) { return '<td style="' + gr + '"><b>' + v + '</b></td>'; }).join('') + '<td style="' + gr + '"><b>' + g + '</b></td></tr></table></div>';
  }
  // ---- PDF de una orden de pedido
  function ordPdf(id) {
    var o = OR.lista.filter(function (x) { return x.id === id; })[0]; if (!o) return;
    toast('Generando el PDF…');
    cargarModulo('pdf').then(function () {
      var d = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' }), W = 595, M = 40, y = 50, its = (o.items || []).slice().sort(function (a, b) { return a.linea - b.linea; });
      function salto(h) { if (y + h > 800) { d.addPage(); y = 50; } }
      function t(x, yy, tx, b, sz, col, op) { d.setFont('helvetica', b ? 'bold' : 'normal'); d.setFontSize(sz || 10); d.setTextColor(col || 20, col ? col : 20, col ? col : 20); d.text(String(tx), x, yy, op || {}); }
      var est = (OR_COL[o.estado] || OR_COL.pendiente)[2];
      t(M, y, 'ORDEN DE PEDIDO ' + o.numero, true, 16); t(W - M, y, est, true, 11, null, { align: 'right' }); y += 8;
      d.setDrawColor(30, 58, 95); d.setLineWidth(1.2); d.line(M, y, W - M, y); y += 20;
      [['Importadora', (o.importador || {}).nombre], ['Proveedor', String((o.proveedor || {}).nombre || '').toUpperCase()], ['Trader', (o.trader || {}).nombre], ['Condición de venta', o.incoterm],
       ['Cargó', String(o.creado_por_mail || '').split('@')[0]], ['Fecha de carga', fecha(String(o.creado_en).slice(0, 10))]].forEach(function (p) {
        if (!p[1]) return; t(M, y, p[0] + ':', true, 10, 90); t(M + 120, y, p[1], false, 10); y += 15;
      });
      y += 8; t(M, y, 'PRODUCTOS', true, 11, 60); y += 6; d.setDrawColor(200, 208, 220); d.setLineWidth(0.5); d.line(M, y, W - M, y); y += 14;
      var totalUsd = 0;
      its.forEach(function (i, n) {
        var cu = i.curva && i.curva.colores && i.curva.colores.length ? i.curva : null, nl = d.splitTextToSize((n + 1) + '. ' + i.detalle, W - 2 * M - 120);
        salto(30 + nl.length * 12 + (cu ? 18 * (cu.colores.length + 2) : 0));
        d.setFont('helvetica', 'bold'); d.setFontSize(10.5); d.setTextColor(20, 20, 20); d.text(nl, M, y);
        var pu = Number(i.precio_unit) || 0, sub = pu * Number(i.cantidad || 0); totalUsd += sub;
        if (pu > 0) t(W - M, y, 'USD ' + fmt(sub), true, 10.5, null, { align: 'right' });
        y += nl.length * 12;
        t(M + 14, y, (i.codigo ? 'Código ' + i.codigo + '  ·  ' : '') + fmt(i.cantidad).replace(/,00$/, '') + ' unidades' + (pu > 0 ? '  x  USD ' + fmt(pu) : ''), false, 9.5, 90); y += 8;
        if (cu) {
          y += 4; var cw = 110, tw = Math.min(46, (W - 2 * M - cw - 52 - 14) / cu.talles.length), x0 = M + 14, rh = 16, ct = cu.talles.map(function () { return 0; }), g = 0;
          var fila = function (vals, neg, fill) {
            if (fill) { d.setFillColor(fill[0], fill[1], fill[2]); d.rect(x0, y, cw + tw * cu.talles.length + 52, rh, 'F'); }
            d.setDrawColor(200, 208, 220); d.rect(x0, y, cw + tw * cu.talles.length + 52, rh);
            vals.forEach(function (v, c) { var xx = c === 0 ? x0 + 4 : x0 + cw + tw * (c - 1) + (c === vals.length - 1 ? 48 : tw - 4); t(xx, y + 11, v, neg, 9.5, null, c === 0 ? {} : { align: 'right' }); });
            y += rh;
          };
          fila(['Color'].concat(cu.talles, ['Total']), true, [232, 238, 246]);
          cu.colores.forEach(function (co) { var s = 0; co.c.forEach(function (v, j) { s += v; ct[j] += v; }); g += s; fila([co.n].concat(co.c.map(function (v) { return v || ''; }), [s]), false); });
          fila(['Total'].concat(ct, [g]), true, [244, 246, 250]);
        }
        y += 12;
      });
      salto(60); d.setDrawColor(30, 58, 95); d.setLineWidth(1); d.line(M, y, W - M, y); y += 16;
      var tot = totalUsd > 0 ? totalUsd : Number(o.importe_estimado || 0);
      if (tot > 0) { t(M, y, totalUsd > 0 ? 'TOTAL' : 'IMPORTE ESTIMADO', true, 12); t(W - M, y, 'USD ' + fmt(tot), true, 12, null, { align: 'right' }); y += 20; }
      if (o.comentario) { var cl = d.splitTextToSize(o.comentario, W - 2 * M); salto(20 + cl.length * 12); t(M, y, 'Comentario', true, 10, 90); y += 13; d.setFont('helvetica', 'normal'); d.setFontSize(10); d.setTextColor(20, 20, 20); d.text(cl, M, y); y += cl.length * 12 + 8; }
      t(M, 820, 'Documento interno. Los cálculos de la operación se hacen sobre la PI final del proveedor.', false, 8, 120);
      var b = d.output('blob'), nombre = 'orden-' + String(o.numero).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.pdf';
      if (OR.pdf && OR.pdf.url) { try { URL.revokeObjectURL(OR.pdf.url); } catch (e) { /* nada */ } }
      OR.pdf = { blob: b, nombre: nombre, url: URL.createObjectURL(b) };
      $('hoja').innerHTML = '<h2 class="vt">PDF de ' + esc(o.numero) + CRUZ + '</h2><div style="font-weight:700;color:var(--ok,#2e9e5b)">PDF listo ✔</div><div class="ped-sub" style="margin:2px 0 8px">' + esc(nombre) + '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" style="text-decoration:none;text-align:center" href="' + OR.pdf.url + '" target="_blank" rel="noopener" download="' + esc(nombre) + '">Abrir / imprimir</a><button class="btn sec" onclick="IMP.ordPdfCompartir()">Compartir</button><button class="btn sec" onclick="cerrarHoja()">Cerrar</button></div>';
      $('velo').style.display = 'block'; requestAnimationFrame(function () { $('hoja').className = 'hoja abierta'; });
    }).catch(function (e) { toast('No pude generar el PDF: ' + (e.message || e)); });
  }
  function ordPdfCompartir() {
    var p = OR.pdf; if (!p) return;
    try { var f = new File([p.blob], p.nombre, { type: 'application/pdf' }); if (navigator.canShare && navigator.canShare({ files: [f] })) { navigator.share({ files: [f], title: p.nombre }).catch(function () { /* cancelado */ }); return; } } catch (e) { /* sigue abajo */ }
    toast('Este dispositivo no permite compartir: usá "Abrir / imprimir"');
  }

  return { retiros: retiros, retPdf: retPdf, retDrive: retDrive, retAsig: retAsig, retVincular: retVincular, retGuardar: retGuardar, retCancelar: retCancelar, retVerPdf: retVerPdf, retAnular: retAnular, retNuevo: retNuevo, retNrTot: retNrTot, retNrOk: retNrOk, presAbrir: presAbrir, presPeriodo: presPeriodo, presMarcar: presMarcar, presConfirmar: presConfirmar, presVer: presVer, presDeshacer: presDeshacer, bcraEx: bcraEx, bcraSub: bcraSub, ddjjCargar: ddjjCargar, ddjjAbrir: ddjjAbrir, req: req, reqTab: reqTab, reqAbrir: reqAbrir, reqVolver: reqVolver, reqArchivo: reqArchivo, reqSubir: reqSubir, reqSubido: reqSubido, reqGuardar: reqGuardar, reqEstado: reqEstado, dashCaja: dashCaja, dashCajaMes: dashCajaMes, dashOrd: dashOrd, docAbrir: docAbrir, bcraAl: bcraAl, actualizar: actualizar, ord: ord, ordEstado: ordEstado, ordBuscar: ordBuscar, ordAbrir: ordAbrir, ordProforma: ordProforma, ordAprobar: ordAprobar, ordRechazarPedir: ordRechazarPedir, ordRechazar: ordRechazar, ordEliminar: ordEliminar, ordNueva: ordNueva, ordTot: ordTot, ordArchivo: ordArchivo, ordItemMas: ordItemMas, ordItemQuitar: ordItemQuitar, ordGuardar: ordGuardar, ordCvAbrir: ordCvAbrir, ordCvQuitar: ordCvQuitar, ordCvModo: ordCvModo, ordCvCalc: ordCvCalc, ordCvColor: ordCvColor, ordCvColorQ: ordCvColorQ, ordCvTalle: ordCvTalle, ordCvTalleQ: ordCvTalleQ, ordPdf: ordPdf, ordPdfCompartir: ordPdfCompartir,
           esAdmin: esAdmin, accesosLista: accesosLista, accesoAsignar: accesoAsignar, accesoQuitar: accesoQuitar, token: function () { return Promise.resolve(pendiente).then(acceso); }, uid: function () { return ses && ses.uid; },
           factOk: factOk, aut: aut, prov: prov, provBuscar: provBuscar, provEst: provEst, provGrupo: provGrupo, pfInput: pfInput, pfActualizar: pfActualizar, archSubir: archSubir, pext: pext, provOrdAbrir: provOrdAbrir, provVista: provVista, provOrdBuscar: provOrdBuscar, provNueva: provNueva, provNuevaOp: provNuevaOp, provNuevaElegir: provNuevaElegir, provNuevaGuardar: provNuevaGuardar, pextBuscar: pextBuscar, pextEditar: pextEditar, pextCompartir: pextCompartir, pextGuardar: pextGuardar, pextPintar: pextPintar, provSel: provSel, provPago: provPago, provFecha: provFecha, provAnular: provAnular, provPintar: provPintar, provLimpiar: provLimpiar, provConfirmar: provConfirmar, provOrdenPdf: provOrdenPdf, provPdfMandar: provPdfMandar, calc: calc, calcTecla: calcTecla, calcCot: calcCot, calcCV: calcCV, cotActualizar: cotActualizar, despOk: despOk, despDescartar: despDescartar, factDescartar: factDescartar, login: login, iniciar: iniciar, salir: salir, abrir: abrir, solapa: solapa, dash: dash, dashSub: dashSub, dashAbrir: dashAbrir, dashIr: dashIr, filtrar: filtrar, buscar: buscar,
           ficha: ficha, estado: estado, guardarOp: guardarOp, nueva: nueva, leerArchivo: leerArchivo, editarPago: editarPago, guardarPago: guardarPago, borrarPago: borrarPago, valoresDefecto: valoresDefecto, agregarDef: agregarDef, quitarDef: quitarDef, guardarDef: guardarDef, itemsEditar: itemsEditar, actFactura: actFactura, afLeer: afLeer, afAplicar: afAplicar, itemsGuardar: itemsGuardar, itemsFila: itemsFila, itemsQuitar: itemsQuitar, itemsCancelar: itemsCancelar, tribEditar: tribEditar, tribGuardar: tribGuardar, tribFila: tribFila, tribQuitar: tribQuitar, tribCancelar: tribCancelar, gastEditar: gastEditar, gastGuardar: gastGuardar, gastFila: gastFila, gastQuitar: gastQuitar, gastCancelar: gastCancelar, calculos: calculos, pagos: pagos, defaults: defaults, guardarCriterio: guardarCriterio, editarTributo: editarTributo, guardarTributo: guardarTributo, borrarTributo: borrarTributo, editarGasto: editarGasto, guardarGasto: guardarGasto, borrarGasto: borrarGasto, editarDatos: editarDatos, impNuevoVer: impNuevoVer, provNuevoVer: provNuevoVer, guardarDatos: guardarDatos, editarItem: editarItem, guardarItem: guardarItem, borrarItem: borrarItem, ver: ver, eliminar: eliminar, precio: precio, gastCambia: gastCambia, ceEditar: ceEditar, trEditar: trEditar, precioEditar: precioEditar, nacVer: nacVer, afMail: afMail, nacFactura: nacFactura, nacGuardar: nacGuardar, nacBorrar: nacBorrar, precioFinalEditar: precioFinalEditar, precioFinalGuardar: precioFinalGuardar, precioGuardar: precioGuardar, vcEditar: vcEditar, trGuardar: trGuardar, ceGuardar: ceGuardar, datosVer: datosVer, fleteEditar: fleteEditar, fleteGuardar: fleteGuardar, verFiltros: verFiltros, editarOp: editarOp, traerFotos: traerFotos, archivos: archivos, elegirFoto: elegirFoto,
           confirmar: confirmar, menu: menu, menuIr: menuIr, despachante: despachante, guardarDespachante: guardarDespachante, pedirMail: pedirMail,
           caja: caja, cajaCuenta: cajaCuenta, cajaMes: cajaMes, cajaBuscar: cajaBuscar, cajaMas: cajaMas, cajaEditar: cajaEditar, cajaOpBuscar: cajaOpBuscar, cajaOpElegir: cajaOpElegir, cajaTrade: cajaTrade, pendHint2: pendHint2, pendBcra: pendBcra, cbAbrir: cbAbrir, cbFiltrar: cbFiltrar, cbPick: cbPick, cbCerrar: cbCerrar, pendDespSug: pendDespSug, pendDespMas: pendDespMas, pendDespQuitar: pendDespQuitar, cajaForm: cajaForm, cajaGuardar: cajaGuardar, cajaCompElegir: cajaCompElegir, cajaCompQuitar: cajaCompQuitar, cajaVerComp: cajaVerComp, cajaBorrar: cajaBorrar,
           cajaPdf: cajaPdf, cajaPdfRango: cajaPdfRango, cajaPdfGenerar: cajaPdfGenerar, cajaPdfCompartir: cajaPdfCompartir, mulc: mulc, mulcBuscar: mulcBuscar, mulcGrupo: mulcGrupo, resFiltro: resFiltro, mulcFiltro: mulcFiltro, mulcVer: mulcVer, mulcPagar: mulcPagar, mulcQuitar: mulcQuitar, mulcEditar: mulcEditar,
           pendDest: pendDest, pendMas: pendMas, pendQuitar: pendQuitar, pendOk: pendOk, vistaOk: vistaOk, pendDescartar: pendDescartar, pendSug: pendSug };
})();
