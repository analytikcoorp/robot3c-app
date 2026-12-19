-- Permisos detallados de Comex: catálogo de acciones por usuario, aplicado en la base de datos.
-- Sin lista propia (permisos null) se mantiene el comportamiento del rol, salvo que escribir en tablas de plata ahora exige también poder cargar.

alter table public.perfiles add column if not exists permisos text[];
alter table public.invitaciones add column if not exists permisos text[];

create or replace function public.tiene(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when r.es_admin then true
      when pf.permisos is not null then (p = any (pf.permisos))
      else case p
        when 'importes' then r.ve_dinero
        when 'imp.alta' then (pf.alta or r.puede_cargar)
        when 'imp.datos' then r.puede_cargar
        when 'imp.estado' then r.puede_cargar
        when 'imp.productos' then r.puede_cargar
        when 'imp.archivos' then r.puede_cargar
        when 'imp.mail' then r.puede_cargar
        when 'prov.editar' then r.puede_cargar
        when 'imp.costos' then (r.puede_cargar and r.ve_dinero)
        when 'imp.despachos' then (r.puede_cargar and r.ve_dinero)
        when 'imp.pagos' then (r.puede_cargar and r.ve_dinero)
        when 'fact.cargar' then (r.puede_cargar and r.ve_dinero)
        when 'fact.ordenes' then (r.puede_cargar and r.ve_dinero)
        when 'caja.mover' then (r.puede_cargar and r.ve_dinero)
        when 'mulc.editar' then (r.puede_cargar and r.ve_dinero)
        else false end
    end
    from perfiles pf join roles r on r.nombre = pf.rol where pf.user_id = auth.uid()), false) $$;

create or replace function public.tiene_alguna_de(variadic ks text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from unnest(ks) k where public.tiene(k)) $$;

create or replace function public.tiene_alguna() returns boolean
language sql stable security definer set search_path = public as $$
  select public.tiene_alguna_de('imp.alta','imp.datos','imp.estado','imp.productos','imp.archivos','imp.costos','imp.despachos','imp.pagos','imp.mail','imp.eliminar','fact.cargar','fact.ordenes','caja.mover','mulc.editar','prov.editar') $$;

create or replace function public.mis_permisos() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(k order by k), '{}') from unnest(array['importes','imp.alta','imp.datos','imp.estado','imp.productos','imp.archivos','imp.costos','imp.despachos','imp.pagos','imp.mail','imp.eliminar','fact.cargar','fact.ordenes','caja.mover','mulc.editar','prov.editar']) k where public.tiene(k) $$;

create or replace function public.permiso(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select case p
      when 'admin' then r.es_admin
      when 'dinero' then public.tiene('importes')
      when 'cargar' then public.tiene_alguna()
      when 'alta' then public.tiene('imp.alta')
      else true end
    from perfiles pf join roles r on r.nombre = pf.rol where pf.user_id = auth.uid()), false) $$;

-- Políticas: lectura según el caso, escritura según la acción
do $$
declare
  t record; pol record; w text; nombre text;
begin
  -- tablas de plata: leer = ver importes; escribir = la acción que corresponda
  for t in select * from (values
    ('aplicaciones','imp.pagos'),('bcra_cancelaciones','imp.pagos'),('caja_movimientos','caja.mover'),('cuentas','caja.mover'),
    ('despachos_mulc','mulc.editar'),('despachos_mulc_pagos','mulc.editar'),('despachos_operacion','imp.despachos'),('despachos_pendientes','imp.despachos'),
    ('envios_mulc','mulc.editar'),('envios_pendientes','mulc.editar'),('facturas_nacionalizacion','fact.cargar,fact.ordenes,imp.pagos'),
    ('facturas_pendientes','fact.cargar'),('obligaciones','imp.costos,imp.pagos'),('ordenes_pago','fact.ordenes'),('pagos_operacion','imp.pagos'),
    ('tributos_operacion','imp.costos')) v(tabla, claves) loop
    for pol in select policyname from pg_policies where schemaname='public' and tablename=t.tabla loop
      execute format('drop policy %I on public.%I', pol.policyname, t.tabla);
    end loop;
    execute format('create policy %I on public.%I for select using (public.tiene(''importes''))', t.tabla||'_sel', t.tabla);
    w := 'public.tiene_alguna_de(' || (select string_agg(quote_literal(x), ',') from unnest(string_to_array(t.claves, ',')) x) || ')';
    execute format('create policy %I on public.%I for insert with check (%s)', t.tabla||'_ins', t.tabla, w);
    execute format('create policy %I on public.%I for update using (%s) with check (%s)', t.tabla||'_upd', t.tabla, w, w);
    execute format('create policy %I on public.%I for delete using (%s)', t.tabla||'_del', t.tabla, w);
  end loop;

  -- tablas de operación: se mantienen las políticas de lectura y se reemplazan las de escritura
  for t in select * from (values
    ('documentos','documentos_write','imp.archivos,imp.productos,imp.alta'),
    ('importadores','importadores_write','imp.datos,imp.alta'),
    ('traders','traders_write','imp.datos,imp.alta'),
    ('proveedores','proveedores_write','prov.editar,imp.datos,imp.alta'),
    ('operacion_items','operacion_items_write','imp.productos,imp.alta'),
    ('pedidos','pedidos_write','imp.alta,imp.datos,imp.productos'),
    ('pedido_items','pedido_items_write','imp.alta,imp.datos,imp.productos')) v(tabla, vieja, claves) loop
    execute format('drop policy %I on public.%I', t.vieja, t.tabla);
    w := 'public.tiene_alguna_de(' || (select string_agg(quote_literal(x), ',') from unnest(string_to_array(t.claves, ',')) x) || ')';
    execute format('create policy %I on public.%I for insert with check (%s)', t.tabla||'_ins', t.tabla, w);
    execute format('create policy %I on public.%I for update using (%s) with check (%s)', t.tabla||'_upd', t.tabla, w, w);
    execute format('create policy %I on public.%I for delete using (%s)', t.tabla||'_del', t.tabla, w);
  end loop;
end $$;

-- operaciones: crear, modificar (la columna exacta se controla en el trigger) y eliminar
drop policy operaciones_write on public.operaciones;
create policy operaciones_ins on public.operaciones for insert with check (public.tiene('imp.alta'));
create policy operaciones_upd on public.operaciones for update
  using (public.tiene_alguna_de('imp.datos','imp.estado','imp.costos','imp.pagos','imp.mail','imp.productos','imp.despachos','imp.alta','imp.archivos'))
  with check (public.tiene_alguna_de('imp.datos','imp.estado','imp.costos','imp.pagos','imp.mail','imp.productos','imp.despachos','imp.alta','imp.archivos'));
create policy operaciones_del on public.operaciones for delete using (public.tiene('imp.eliminar'));

-- bitácora y archivos a Drive: cualquiera que pueda hacer alguna acción
drop policy eventos_write on public.eventos;
create policy eventos_ins on public.eventos for insert with check (public.tiene_alguna());
create policy eventos_upd on public.eventos for update using (public.tiene_alguna()) with check (public.tiene_alguna());
create policy eventos_del on public.eventos for delete using (public.tiene('imp.eliminar'));
drop policy archivos_a_drive_cargar on public.archivos_a_drive;
create policy archivos_a_drive_cargar on public.archivos_a_drive for insert with check (public.tiene_alguna());

-- despachantes (mailing): solo administración
drop policy despachantes_write on public.despachantes;
create policy despachantes_ins on public.despachantes for insert with check (public.permiso('admin'));
create policy despachantes_upd on public.despachantes for update using (public.permiso('admin')) with check (public.permiso('admin'));
create policy despachantes_del on public.despachantes for delete using (public.permiso('admin'));

-- mails al despachante
drop policy mails_despachante_pedir on public.mails_despachante;
drop policy mails_despachante_leer on public.mails_despachante;
create policy mails_despachante_pedir on public.mails_despachante for insert with check (public.tiene('imp.mail'));
create policy mails_despachante_leer on public.mails_despachante for select using (public.tiene('imp.mail'));

-- feriados: leer = ver importes (como antes); escribir = despachos
drop policy "dinero escribe feriados" on public.feriados;
create policy feriados_ins on public.feriados for insert with check (public.tiene('imp.despachos'));
create policy feriados_upd on public.feriados for update using (public.tiene('imp.despachos')) with check (public.tiene('imp.despachos'));
create policy feriados_del on public.feriados for delete using (public.tiene('imp.despachos'));

-- Qué columnas de una operación puede cambiar cada permiso
create or replace function public.controlar_cols_op() returns trigger
language plpgsql set search_path = public as $$
declare k text; o jsonb := to_jsonb(old); n jsonb := to_jsonb(new); req text[];
begin
  if auth.uid() is null then return new; end if;      -- procesos del sistema (service role)
  for k in select key from jsonb_each(n) where n -> key is distinct from o -> key loop
    req := case
      when k = 'estado_id' then array['imp.estado']
      when k in ('valor_criterio_unit','valor_garantizar','caucion','fob_imponible','seguro_pct','seguro_minimo','gastos_cantidad','transferencia_pct','precio_pct','precio_cotizacion','precio_incremento','orden_nacionalizacion','flete_interno','peso_neto_kg') then array['imp.costos']
      when k in ('transferido_usd','fecha_wire','declarado_bcra') then array['imp.pagos']
      when k in ('mail_alta_solicitado_en','mail_alta_enviado_en','mail_alta_thread_id','mail_alta_asunto','op_leida_de_mail_en') then array['imp.mail']
      when k = 'despachante_id' then array['imp.datos','imp.mail','imp.alta']
      when k in ('proforma_path','proforma_liviana_path','drive_folder_url','drive_folder_id','drive_sync_en') then array['imp.alta','imp.productos','imp.datos','imp.archivos']
      when k in ('ida4_fecha','fecha_arribo','fecha_liberacion') then array['imp.datos','imp.despachos']
      else array['imp.datos'] end;
    if not public.tiene_alguna_de(variadic req) then
      raise exception 'No tenés permiso para modificar este dato de la operación (%)', k;
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists trg_controlar_cols_op on public.operaciones;
create trigger trg_controlar_cols_op before update on public.operaciones for each row execute function public.controlar_cols_op();

-- Funciones del servidor: la acción que exige cada una
do $$
declare f record; d text;
begin
  for f in select * from (values
    ('anular_pago(uuid)','fact.ordenes','dinero'),
    ('confirmar_orden_pago(uuid[],jsonb)','fact.ordenes','dinero'),
    ('aplicar_despacho_pendiente(uuid,jsonb)','imp.despachos','dinero'),
    ('aplicar_envio_pendiente(uuid,jsonb)','mulc.editar','dinero'),
    ('aplicar_factura_pendiente(uuid,jsonb)','fact.cargar','dinero'),
    ('eliminar_operacion(uuid)','imp.eliminar','admin')) v(firma, clave, vieja) loop
    d := pg_get_functiondef(('public.' || f.firma)::regprocedure);
    d := replace(d, 'permiso(''' || f.vieja || ''')', 'tiene(''' || f.clave || ''')');
    execute d;
  end loop;
end $$;

-- Administración de accesos
alter table public.invitaciones add column if not exists permisos text[];
drop function if exists public.comex_accesos();
create function public.comex_accesos() returns table(email text, rol text, pantallas text[], alta boolean, ya_entro boolean, permisos text[])
language plpgsql stable security definer set search_path = public as $$
begin
  if not permiso('admin') then raise exception 'Solo un administrador puede ver los accesos'; end if;
  return query
    select lower(i.email), i.rol, i.pantallas, i.alta, exists (select 1 from auth.users u where lower(u.email) = lower(i.email)), i.permisos
    from invitaciones i order by 1;
end $$;

drop function if exists public.comex_asignar(text, text, text[], boolean);
create function public.comex_asignar(p_email text, p_rol text, p_pantallas text[], p_alta boolean, p_permisos text[]) returns void
language plpgsql security definer set search_path = public as $$
declare v_mail text := lower(trim(p_email)); v_yo text; v_validos text[] := array['importes','imp.alta','imp.datos','imp.estado','imp.productos','imp.archivos','imp.costos','imp.despachos','imp.pagos','imp.mail','imp.eliminar','fact.cargar','fact.ordenes','caja.mover','mulc.editar','prov.editar'];
begin
  if not permiso('admin') then raise exception 'Solo un administrador puede asignar accesos'; end if;
  if v_mail is null or v_mail = '' then raise exception 'Falta el mail'; end if;
  if p_permisos is not null and exists (select 1 from unnest(p_permisos) x where x <> all (v_validos)) then raise exception 'Permiso desconocido'; end if;
  select lower(email) into v_yo from auth.users where id = auth.uid();
  if v_mail = v_yo and p_rol <> 'admin' then raise exception 'No podés sacarte el acceso de administrador a vos mismo'; end if;
  insert into invitaciones (email, rol, pantallas, alta, permisos) values (v_mail, p_rol, p_pantallas, coalesce(p_alta, false), p_permisos)
    on conflict (email) do update set rol = excluded.rol, pantallas = excluded.pantallas, alta = excluded.alta, permisos = excluded.permisos;
  update perfiles set rol = p_rol, pantallas = p_pantallas, alta = coalesce(p_alta, false), permisos = p_permisos
    where user_id in (select id from auth.users where lower(email) = v_mail);
end $$;

create or replace function public.alta_perfil_desde_invitacion() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into perfiles (user_id, rol, pantallas, alta, permisos)
  select new.id, i.rol, i.pantallas, i.alta, i.permisos from invitaciones i where lower(i.email) = lower(new.email)
  on conflict (user_id) do nothing;
  return new;
end $$;
