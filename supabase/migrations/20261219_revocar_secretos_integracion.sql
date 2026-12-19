-- secretos_integracion solo la leen las funciones del servidor (clave de servicio). La app y el acceso anónimo no la usan.
revoke all on table public.secretos_integracion from anon, authenticated;
