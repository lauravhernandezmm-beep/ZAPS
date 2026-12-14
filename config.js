/*
 * ZAPS · Configuración de cuentas (Supabase)
 *
 * Pega aquí los dos datos de tu proyecto de Supabase
 * (Supabase → botón "Connect", o Settings → API Keys):
 *
 *   supabaseUrl → "Project URL", p. ej. https://abcdefgh.supabase.co
 *   supabaseKey → "Publishable key", empieza por sb_publishable_
 *                 (sirve también la antigua "anon public key")
 *
 * Son públicos por diseño: van dentro de la web y Supabase los considera
 * seguros porque la base de datos tiene reglas de seguridad.
 * NUNCA pongas aquí la "secret key" ni la "service_role key".
 *
 * Si los dejas vacíos, ZAPS funciona en modo local (datos solo en este navegador).
 */
window.ZAPS_CONFIG = {
  supabaseUrl: 'https://eceaisymlpxofzqqtvsf.supabase.co',
  supabaseKey: 'sb_publishable_z-1mB3uUURdNWHmmEK0bRw_9tE04qTg'
};
