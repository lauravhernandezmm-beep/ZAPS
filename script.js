/* ZAPS
 * - El catálogo se carga desde catalogo.json (edítalo ahí; no hace falta tocar este archivo).
 * - Cuentas: si config.js tiene los datos de Supabase, las cuentas son reales (registro, inicio de sesión
 *   desde cualquier dispositivo, perfiles públicos y buscador de amigos). Si está vacío, todo funciona en
 *   modo local: las cuentas y colecciones se guardan solo en este navegador.
 * - "Entrar como invitado" siempre guarda en este navegador.
 */
'use strict';

/* ───────────────────────── Configuración y estado ───────────────────────── */

const CATALOG_URL = 'catalogo.json';
const IMG_VERSION = 5;
const USERS_KEY = 'zaps.local.users.v2';
const SESSION_KEY = 'zaps.local.session.v2';
const GUEST_ID = 'invitado@zaps.demo';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-z0-9._]{3,20}$/;
const SUPABASE_JS = 'vendor/supabase.js?v=2.120.0';
const CFG = window.ZAPS_CONFIG || {};
const CLOUD = Boolean(CFG.supabaseUrl && CFG.supabaseKey);   // ¿cuentas reales activadas?
const AVATAR_PREFIX = CLOUD ? `${String(CFG.supabaseUrl).replace(/\/+$/, '')}/storage/v1/object/public/avatars/` : '';
// IDs antiguos del catálogo → IDs actuales (para no perder datos guardados con versiones previas).
const OLD_IDS = { 'nike-paris': 'ZAPS001', 'asics-kayano': 'ZAPS015', 'nb-2002r': 'ZAPS012', 'nike-travis': 'ZAPS007', 'salomon-xt6': 'ZAPS018', 'adidas-samba': 'ZAPS010' };

let CATALOG = [];
let activeEmail = null;   // modo local / invitado: de quién son los datos guardados en el navegador
let mode = null;          // 'cloud' (cuenta real) · 'guest' (invitado) · 'local' (cuenta demo sin servidor)
let sb = null;            // cliente de Supabase (solo con cuentas reales)
let me = null;            // tu perfil cuando usas cuenta real: { id, email, username, display_name, bio, avatar_url }
let lastSync = 0;         // cuándo se descargaron tus datos de la nube por última vez
let authMode = 'welcome';
let records = [];
let filterState = { q: '', brand: '', rarity: '', year: '', sort: '' };
let listSearch = { collection: '', wishlist: '' };
let toastTimer;
let lastRoute = null;   // pantalla actual
let prevRoute = null;   // pantalla anterior dentro de la app (para el botón Volver)

const $ = id => document.getElementById(id);
const storageKey = () => `zaps.user.${activeEmail}.records.v2`;
const catalogById = id => CATALOG.find(x => x.id === id);
// Identificadores en formato UUID (los necesita la base de datos).
const uid = () => (window.crypto?.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const appUrl = () => location.origin + location.pathname;
const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ───────────────────────── Tema claro / oscuro ─────────────────────────
 * Al entrar se usa el tema del sistema (lo aplica el script del <head>).
 * Si la persona lo cambia con el botón, se recuerda su elección en este navegador. */

const THEME_KEY = 'zaps.theme';
const currentTheme = () => (document.documentElement.getAttribute('data-zaps-theme') === 'dark' ? 'dark' : 'light');

function applyTheme(theme) {
  document.documentElement.setAttribute('data-zaps-theme', theme);
  const label = theme === 'dark' ? 'Activar modo claro' : 'Activar modo oscuro';
  document.querySelectorAll('[data-theme-toggle]').forEach(b => { b.setAttribute('aria-label', label); b.title = label; });
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#111318' : '#ffffff');
}

function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  store.set(THEME_KEY, next);
  applyTheme(next);
}

/* ───────────────────────── Almacenamiento seguro ───────────────────────── */
// Algunos navegadores (modo privado, apps embebidas) bloquean localStorage: nunca debe romper la app.

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); return true; } catch { return false; } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* sin almacenamiento */ } }
};

function getUsers() {
  try { return JSON.parse(store.get(USERS_KEY) || '{}'); } catch { return {}; }
}

/* ───────────────────────── Contraseñas (solo demo local) ───────────────────────── */

function randomSalt() {
  if (window.crypto?.getRandomValues) {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  }
  return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join('');
}

async function passwordDigest(email, password, salt) {
  const msg = `zaps-local-demo:${salt}:${email}:${password}`;
  if (window.crypto?.subtle) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(msg));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  }
  // Alternativa para navegadores sin Web Crypto (p. ej. al abrir el archivo en local).
  let a = 2166136261;
  for (let i = 0; i < msg.length; i++) a = Math.imul(a ^ msg.charCodeAt(i), 16777619);
  return 'local-' + (a >>> 0).toString(16);
}

/* ───────────────────────── Pantalla de acceso ───────────────────────── */

function setAuthError(message) { const el = $('authError'); el.textContent = message; el.hidden = !message; }
function setAuthInfo(message) { const el = $('authInfo'); el.textContent = message; el.hidden = !message; }

// Modos: welcome · login · register · recover (pedir enlace) · newpass (poner contraseña nueva tras el enlace)
function setAuthMode(next) {
  authMode = next;
  const formMode = next !== 'welcome';
  $('authWelcome').hidden = formMode;
  $('authContent').hidden = !formMode;
  if (!formMode) return;

  const reg = next === 'register';
  const recover = next === 'recover';
  const newpass = next === 'newpass';
  $('authNameWrap').classList.toggle('hidden', !reg);
  $('authNameLabel').textContent = CLOUD ? 'Nombre de usuario' : 'Tu nombre';
  $('authNamePrefix').hidden = !CLOUD;
  $('authNameHint').hidden = !CLOUD;
  $('authName').placeholder = CLOUD ? 'ej. tu_usuario' : 'Ej. Lau';
  $('authName').maxLength = CLOUD ? 20 : 40;
  $('authEmailWrap').hidden = newpass;
  $('authPasswordWrap').hidden = recover || newpass;
  $('authRecoveryCodeWrap').hidden = true;
  $('authNewPasswordWrap').hidden = !(newpass || (recover && !CLOUD));
  $('authPassword').autocomplete = reg ? 'new-password' : 'current-password';
  $('authHeading').textContent = reg ? 'Crear una cuenta' : recover ? 'Recuperar contraseña' : newpass ? 'Nueva contraseña' : 'Iniciar sesión';
  $('authCaption').textContent = reg ? 'Regístrate para empezar tu colección.'
    : recover ? (CLOUD ? 'Escribe tu correo y te enviaremos un enlace para crear una contraseña nueva.'
      : 'Solo demo local: escribe tu correo y una contraseña nueva. No se envía ningún email.')
    : newpass ? 'Escribe la contraseña nueva para tu cuenta.'
    : 'Entra en tu universo sneaker.';
  $('authSubmit').textContent = reg ? 'Registrarse' : recover ? (CLOUD ? 'Enviar enlace' : 'Cambiar contraseña (demo)') : newpass ? 'Guardar contraseña' : 'Iniciar sesión';
  $('authForgotLink').hidden = recover || newpass || reg;
  $('authBack').hidden = newpass;
  $('authNote').textContent = CLOUD
    ? 'Tu colección se guarda en tu cuenta: puedes entrar desde cualquier dispositivo.'
    : 'DEMO LOCAL: las cuentas se guardan en este navegador. No utiliza servidor ni envía correos. No uses contraseñas reales.';
  $('authForm').reset();
  setAuthError('');
  setAuthInfo('');
  $(reg ? 'authName' : newpass ? 'authNewPassword' : 'authEmail').focus({ preventScroll: true });
}

function setAuthBusy(on) {
  const b = $('authSubmit');
  b.disabled = on;
  b.classList.toggle('is-loading', on);
  b.setAttribute('aria-busy', on ? 'true' : 'false');
}

// ── Modo local (sin servidor) ──
async function handleLocalRecovery(form) {
  const email = form.elements.email.value.trim().toLowerCase();
  const newPassword = form.elements.newPassword.value;
  const users = getUsers();
  if (!EMAIL_RE.test(email)) return setAuthError('Introduce un correo válido.');
  if (!users[email]) return setAuthError('No existe una cuenta demo con ese correo en este navegador.');
  if (newPassword.length < 8) return setAuthError('La nueva contraseña debe tener al menos 8 caracteres.');
  const salt = randomSalt();
  users[email].salt = salt;
  users[email].hash = await passwordDigest(email, newPassword, salt);
  if (!store.set(USERS_KEY, JSON.stringify(users))) return setAuthError('El navegador no ha permitido guardar los cambios.');
  setAuthMode('login');
  setAuthInfo('Contraseña demo cambiada. Ya puedes iniciar sesión.');
}

async function handleLocalAuth(form) {
  if (authMode === 'recover') return handleLocalRecovery(form);
  const email = form.elements.email.value.trim().toLowerCase();
  const password = form.elements.password.value;
  const name = form.elements.name.value.trim();
  if (!EMAIL_RE.test(email)) return setAuthError('Introduce un correo electrónico válido.');
  if (password.length < 8) return setAuthError('La contraseña debe tener al menos 8 caracteres.');
  const users = getUsers();

  if (authMode === 'register') {
    if (name.length < 2) return setAuthError('Introduce un nombre de al menos 2 caracteres.');
    if (users[email]) return setAuthError('Ya existe una cuenta con ese correo. Inicia sesión.');
    const salt = randomSalt();
    users[email] = { name, email, salt, hash: await passwordDigest(email, password, salt) };
    if (!store.set(USERS_KEY, JSON.stringify(users))) return setAuthError('No se pueden guardar datos en este navegador.');
    store.set(SESSION_KEY, email);
    showApp(email);
    notify('¡Cuenta creada! Bienvenida a ZAPS.');
    return;
  }

  const user = users[email];
  if (!user || user.hash !== await passwordDigest(email, password, user.salt)) return setAuthError('Correo o contraseña incorrectos.');
  store.set(SESSION_KEY, email);
  showApp(email);
  notify(`¡Hola, ${user.name}!`);
}

// ── Cuentas reales (Supabase) ──
const normUsername = v => String(v || '').trim().replace(/^@+/, '').toLowerCase();
function usernameProblem(u) {
  if (u.length < 3) return 'El nombre de usuario debe tener al menos 3 caracteres.';
  if (u.length > 20) return 'El nombre de usuario puede tener como máximo 20 caracteres.';
  if (!USERNAME_RE.test(u)) return 'Usa solo letras sin tildes, números, punto (.) o guion bajo (_). Sin espacios.';
  return '';
}
async function usernameTaken(username, exceptId = null) {
  const { data, error } = await sb.from('profiles').select('id').eq('username', username).maybeSingle();
  if (error) throw error;
  return Boolean(data && data.id !== exceptId);
}

// Traduce los errores del servidor de cuentas a mensajes claros.
function authErrorMessage(err) {
  const m = String(err?.message || err || '');
  const code = err?.code || '';
  if (/invalid login credentials|invalid_credentials/i.test(m + code)) return 'Correo o contraseña incorrectos.';
  if (/email not confirmed|email_not_confirmed/i.test(m + code)) return 'Aún no has confirmado tu correo. Abre el enlace que te enviamos (mira también en spam).';
  if (/already registered|already exists|user_already_exists/i.test(m + code)) return 'Ya existe una cuenta con ese correo. Inicia sesión.';
  if (/rate limit|too many|over_email_send_rate_limit|over_request_rate_limit/i.test(m + code) || err?.status === 429) return 'Demasiados intentos seguidos. Espera unos minutos y vuelve a probar.';
  if (/weak|password should|weak_password/i.test(m + code)) return 'La contraseña es demasiado débil. Usa al menos 8 caracteres y mezcla letras y números.';
  if (/different from the old|same_password/i.test(m + code)) return 'La contraseña nueva tiene que ser distinta de la anterior.';
  if (/session.*missing|expired|invalid.*jwt/i.test(m)) return 'El enlace ha caducado. Vuelve a pedir uno nuevo.';
  if (/fetch|network|load failed/i.test(m)) return 'No hay conexión con el servidor. Revisa tu internet y vuelve a probar.';
  return 'Algo ha fallado. Vuelve a intentarlo en un momento.';
}

function cloudErrorMessage(err) {
  const m = String(err?.message || err || '');
  if (err?.code === '23505') return /username/i.test(m) ? 'Ese nombre de usuario ya está cogido.' : 'Este modelo ya está en esa lista.';
  if (/fetch|network|load failed/i.test(m)) return 'Sin conexión: no se ha podido guardar. Inténtalo de nuevo.';
  if (/jwt|token|401/i.test(m) || err?.status === 401) return 'Tu sesión ha caducado. Vuelve a iniciar sesión.';
  return 'No se ha podido guardar. Inténtalo de nuevo.';
}

async function handleAuth(form) {
  if (!CLOUD) return handleLocalAuth(form);
  setAuthError('');
  setAuthInfo('');
  if (!sb) return setAuthError('No se puede conectar con el servidor de cuentas. Revisa tu conexión y recarga la página.');
  const f = form.elements;
  const email = f.email.value.trim().toLowerCase();
  try {
    if (authMode === 'newpass') {
      const password = f.newPassword.value;
      if (password.length < 8) return setAuthError('La contraseña debe tener al menos 8 caracteres.');
      setAuthBusy(true);
      const { data, error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      notify('Contraseña cambiada');
      return enterCloud(data.user);
    }
    if (!EMAIL_RE.test(email)) return setAuthError('Introduce un correo electrónico válido.');
    if (authMode === 'recover') {
      setAuthBusy(true);
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
      if (error) throw error;
      return setAuthInfo('Si hay una cuenta con ese correo, te hemos enviado un enlace para crear una contraseña nueva. Mira también en la carpeta de spam.');
    }
    const password = f.password.value;
    if (password.length < 8) return setAuthError('La contraseña debe tener al menos 8 caracteres.');

    if (authMode === 'register') {
      const username = normUsername(f.name.value);
      const problem = usernameProblem(username);
      if (problem) { $('authName').focus(); return setAuthError(problem); }
      setAuthBusy(true);
      if (await usernameTaken(username)) { $('authName').focus(); return setAuthError(`@${username} ya está cogido. Prueba con otro nombre de usuario.`); }
      const { data, error } = await sb.auth.signUp({ email, password, options: { data: { username }, emailRedirectTo: appUrl() } });
      if (error) throw error;
      // Con la confirmación por correo activada, Supabase no da error si el correo ya existe: devuelve un usuario sin identidades.
      if (data.user && Array.isArray(data.user.identities) && !data.user.identities.length) return setAuthError('Ya existe una cuenta con ese correo. Inicia sesión.');
      if (!data.session) {
        setAuthMode('login');
        $('authEmail').value = email;
        return setAuthInfo(`¡Casi está! Te hemos enviado un correo a ${email}. Abre el enlace para activar tu cuenta y después inicia sesión aquí.`);
      }
      await enterCloud(data.session.user);
      notify('¡Cuenta creada! Ya puedes empezar tu colección.');
      return;
    }

    setAuthBusy(true);
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    await enterCloud(data.user);
    if (mode === 'cloud') notify(`¡Hola, ${me.display_name || me.username}!`);
  } catch (err) {
    console.error('ZAPS: error de acceso', err);
    setAuthError(authErrorMessage(err));
  } finally {
    setAuthBusy(false);
  }
}

/* ───────────────────────── Entrar y salir ───────────────────────── */

function showShell() {
  $('authScreen').hidden = true;
  $('appShell').hidden = false;
  lastRoute = null;
  prevRoute = null;
  updateAccountUi();
}

// Modo local o invitado: los datos están en este navegador.
function showApp(email) {
  mode = email === GUEST_ID ? 'guest' : 'local';
  activeEmail = email;
  me = null;
  records = loadRecords();
  showShell();
  render();
}

// Acceso directo de demostración: no pide cuenta ni contraseña.
// keepRoute: al abrir el enlace al perfil de alguien sin tener sesión, se muestra ese perfil.
function enterZapsGuest(keepRoute = false) {
  store.set(SESSION_KEY, GUEST_ID);
  if (!keepRoute) history.replaceState(null, '', '#dashboard');
  showApp(GUEST_ID);
}

// Cuenta real: descarga tu perfil y tus zapatillas de la nube.
async function enterCloud(user) {
  mode = 'cloud';
  activeEmail = null;
  store.remove(SESSION_KEY);
  me = { id: user.id, email: user.email };
  records = [];
  showShell();
  $('app').innerHTML = `<div class="page">${loadingHtml('Cargando tu colección…')}</div>`;
  try {
    await syncFromCloud();
  } catch (err) {
    console.error('ZAPS: error cargando datos de la nube', err);
    $('app').innerHTML = `<div class="page"><div class="empty">${icon('profile')}<h2>No se han podido cargar tus datos</h2><p>Revisa tu conexión a internet y vuelve a intentarlo.</p><button class="button" data-retry-sync>Reintentar</button><button class="button ghost" data-logout>Cerrar sesión</button></div></div>`;
    return;
  }
  render();
  offerGuestImport();
}

function showAuth() {
  activeEmail = null;
  records = [];
  $('authScreen').hidden = false;
  $('appShell').hidden = true;
  history.replaceState(null, '', '#dashboard');
  document.title = 'ZAPS · Tu universo sneaker';
  setAuthMode('welcome');
}

async function logout() {
  const wasCloud = mode === 'cloud';
  friendships = [];
  mode = null;
  me = null;
  store.remove(SESSION_KEY);
  closeModal();
  showAuth();
  if (wasCloud && sb) {
    try { await sb.auth.signOut(); } catch (err) { console.error(err); }
  }
}

// Desde el modo invitado: ir a crear cuenta o iniciar sesión (los datos de invitado se quedan para importarlos).
function leaveGuest(target) {
  mode = null;
  store.remove(SESSION_KEY);
  showAuth();
  setAuthMode(target);
}

/* ───────────────────────── Nube (Supabase) ───────────────────────── */

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
    document.head.appendChild(el);
  });
}

async function initCloud() {
  if (!window.supabase?.createClient) await loadScript(SUPABASE_JS);
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  sb.auth.onAuthStateChange(event => {
    // Supabase recomienda no llamar a otras funciones suyas dentro de este aviso: se hace justo después.
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') {
        mode = null;
        showAuth();
        setAuthMode('newpass');
      } else if (event === 'SIGNED_OUT' && mode === 'cloud') {
        mode = null;
        me = null;
        showAuth();
        notify('Se ha cerrado la sesión.');
      }
    }, 0);
  });
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  return data.session;
}

// Fila de la base de datos ⇄ registro de la app
const toRow = r => ({
  id: r.id,
  user_id: me.id,
  shoe_id: r.shoeId,
  list: r.list,
  size: String(r.size || ''),
  condition: r.condition || '',
  price: r.price === '' || r.price == null ? null : Number(r.price),
  purchase_date: r.date || null,
  notes: r.notes || ''
});
const fromRow = row => ({
  id: row.id,
  shoeId: OLD_IDS[row.shoe_id] || row.shoe_id,
  list: row.list,
  size: row.size || '',
  condition: row.condition || '',
  price: row.price == null ? '' : String(Number(row.price)),
  date: row.purchase_date || '',
  notes: row.notes || '',
  createdAt: Date.parse(row.created_at) || Date.now()
});

async function syncFromCloud() {
  const [profileRes, recordsRes] = await Promise.all([
    sb.from('profiles').select('*').eq('id', me.id).maybeSingle(),
    sb.from('records').select('*').order('created_at', { ascending: true })
  ]);
  if (profileRes.error) throw profileRes.error;
  if (recordsRes.error) throw recordsRes.error;
  let profileRow = profileRes.data;
  if (!profileRow) {
    // Cuentas creadas antes de preparar la base de datos: se les crea el perfil ahora.
    const username = `user${me.id.replace(/-/g, '').slice(0, 8)}`;
    const created = await sb.from('profiles').insert({ id: me.id, username, display_name: username }).select().single();
    if (created.error) throw created.error;
    profileRow = created.data;
  }
  me = { ...me, ...profileRow };
  try { await loadFriends(); } catch (err) { console.error('ZAPS: error cargando amigos', err); }
  records = recordsRes.data.map(fromRow).filter(r => catalogById(r.shoeId) && ['collection', 'wishlist'].includes(r.list));
  lastSync = Date.now();
  updateAccountUi();
}

// Guarda un cambio. En local se escribe en el navegador; con cuenta, en la nube.
// La pantalla se actualiza al momento y, si la nube falla, se deshace el cambio y se avisa.
async function commit(nextRecords, cloudOp) {
  const before = records;
  records = nextRecords;
  if (mode !== 'cloud') {
    if (persist()) return true;
    records = before;
    return false;
  }
  try {
    const { error } = await cloudOp();
    if (error) throw error;
    lastSync = Date.now();
    return true;
  } catch (err) {
    console.error('ZAPS: error guardando en la nube', err);
    records = before;
    notify(cloudErrorMessage(err), 'error');
    refresh();
    return false;
  }
}
const upsertRow = r => sb.from('records').upsert(toRow(r));
const deleteRow = id => sb.from('records').delete().eq('id', id);

// ── Datos de invitado → cuenta ──
const GUEST_KEY = `zaps.user.${GUEST_ID}.records.v2`;
function guestRecords() {
  try {
    const list = JSON.parse(store.get(GUEST_KEY) || '[]');
    return Array.isArray(list) ? list.map(r => ({ ...r, shoeId: OLD_IDS[r.shoeId] || r.shoeId }))
      .filter(r => r && catalogById(r.shoeId) && ['collection', 'wishlist'].includes(r.list)) : [];
  } catch { return []; }
}
function offerGuestImport() {
  const n = guestRecords().length;
  if (!n || store.get(`zaps.import.asked.${me.id}`)) return;
  modal(`<h2>¿Pasar tus zapatillas a tu cuenta?</h2><p>En este navegador tienes ${n} ${n === 1 ? 'zapatilla guardada' : 'zapatillas guardadas'} como invitado. Si las pasas a tu cuenta, las verás desde cualquier dispositivo.</p>`
    + `<div class="button-row"><button class="button secondary" data-skip-import>Ahora no</button><button class="button" data-import-guest>Pasarlas a mi cuenta</button></div>`,
    'Pasar zapatillas a tu cuenta');
}
async function importGuest(btn) {
  btn.disabled = true;
  const list = guestRecords().filter(g => !records.some(r => r.shoeId === g.shoeId && r.list === g.list));
  const seen = new Set();
  const rows = list.filter(g => !seen.has(g.shoeId + g.list) && seen.add(g.shoeId + g.list))
    .map(g => ({ ...toRow({ ...g, id: uid() }), created_at: new Date(g.createdAt || Date.now()).toISOString() }));
  if (rows.length) {
    const { error } = await sb.from('records').insert(rows);
    if (error) { btn.disabled = false; return notify(cloudErrorMessage(error), 'error'); }
  }
  store.remove(GUEST_KEY);
  store.set(`zaps.import.asked.${me.id}`, '1');
  closeModal();
  try { await syncFromCloud(); } catch (err) { console.error(err); }
  refresh();
  notify(rows.length ? `${rows.length} ${rows.length === 1 ? 'zapatilla pasada' : 'zapatillas pasadas'} a tu cuenta` : 'Ya tenías esas zapatillas en tu cuenta');
}

/* ───────────────────────── Datos del usuario ───────────────────────── */

function loadRecords() {
  try {
    const list = JSON.parse(store.get(storageKey()) || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter(r => r && typeof r === 'object')
      .map(r => ({ ...r, shoeId: OLD_IDS[r.shoeId] || r.shoeId }))
      .filter(r => catalogById(r.shoeId) && ['collection', 'wishlist'].includes(r.list));
  } catch {
    return [];
  }
}

function persist() {
  if (store.set(storageKey(), JSON.stringify(records))) return true;
  notify('El navegador no permite guardar datos.', 'error');
  return false;
}

function notify(message, type = 'success') {
  const root = $('toastRoot');
  root.innerHTML = `<div class="toast ${type === 'error' ? 'error' : ''}">${escapeHtml(message)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { root.innerHTML = ''; }, 3200);
}

/* ───────────────────────── Iconos ───────────────────────── */

const ICONS = {
  footprints: '<path d="M5 3c2 0 3 3 3 6v4c0 1.7-1.2 3-2.7 3S2.5 15 2.5 13V9c0-3 1-6 2.5-6Z"/><path d="M17 8c1.8 0 3 3 3 6v4c0 1.8-1.2 3-2.8 3S14.5 20 14.5 18v-4c0-3 1-6 2.5-6Z"/>',
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  search: '<circle cx="10.8" cy="10.8" r="7.3"/><path d="m16.3 16.3 5 5"/>',
  collection: '<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 17l9 5 9-5"/>',
  heart: '<path d="M20.8 4.7a5.5 5.5 0 0 0-7.8 0L12 5.8l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.5a5.5 5.5 0 0 0 0-7.8Z"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  back: '<path d="m15 18-6-6 6-6"/><path d="M9 12h12"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  shoe: '<path d="M4 4h7v10l7 3 2 3H4V4Z"/><path d="M4 15h13"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L20 8l-4-4L4 16v4Z"/>',
  trash: '<path d="M4 7h16M10 4h4M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  close: '<path d="M5 5l14 14M19 5 5 19"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
  camera: '<path d="M4 7h3l2-3h6l2 3h3v13H4V7Z"/><circle cx="12" cy="13" r="3.5"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  userPlus: '<circle cx="10" cy="8" r="4"/><path d="M3 21a7 7 0 0 1 14 0"/><path d="M19 8v6M16 11h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
};
const icon = (name, klass = '') => `<svg class="${klass}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.shoe}</svg>`;
const RARITY_ORDER = { 'Muy alta': 0, 'Alta': 1, 'Media': 2 };
const raritySlug = r => ({ 'Muy alta': 'muy-alta', 'Alta': 'alta', 'Media': 'media' }[r] || 'media');
// En el catálogo la rareza es "Muy alta / Alta / Media"; aquí se traduce a algo que se entiende a primera vista.
const RARITY_INFO = {
  'Muy alta': { label: 'Muy rara', level: 3, desc: 'Colaboraciones y ediciones muy limitadas. Son difíciles de encontrar y suelen revenderse muy por encima de su precio original.' },
  'Alta': { label: 'Rara', level: 2, desc: 'Tiradas limitadas o modelos muy buscados. Se pueden conseguir, pero con esfuerzo o pagando más.' },
  'Media': { label: 'Accesible', level: 1, desc: 'Modelos de producción general o reediciones. Se encuentran con facilidad en tiendas o reventa.' }
};
const rarityInfo = r => RARITY_INFO[r] || RARITY_INFO.Media;
const gems = level => `<span class="gems" aria-hidden="true">${[1, 2, 3].map(i => `<i class="gem${i <= level ? ' on' : ''}"></i>`).join('')}</span>`;
const rarityPill = s => {
  const info = rarityInfo(s.rarity);
  return `<span class="rarity rarity-${raritySlug(s.rarity)}" title="${escapeHtml(info.desc)}"><span class="sr-only">Rareza: </span>${gems(info.level)}${info.label}</span>`;
};
// Recuadro explicativo para las fichas.
const rarityBox = s => {
  const info = rarityInfo(s.rarity);
  return `<div class="rarity-box"><div class="rarity-box-head"><span class="rarity-meter rarity-${raritySlug(s.rarity)}-text">${gems(info.level)}</span>`
    + `<strong>Rareza: ${info.label}</strong><span class="rarity-level">${info.level} de 3</span>`
    + `<button class="text-link" type="button" data-rarity-help>¿Qué significa?</button></div><p>${info.desc}</p>`
    + (s.limited ? `<p class="limited-note"><strong>Edición limitada:</strong> se fabricó en una cantidad reducida.</p>` : '') + `</div>`;
};

function rarityHelp() {
  const levels = Object.entries(RARITY_INFO).map(([key, info]) =>
    `<li>${rarityPill({ rarity: key })}<p>${info.desc}</p></li>`).join('');
  modal(`<h2 style="color:var(--ink)">¿Qué es la rareza?</h2><p>Indica lo difícil que es conseguir una zapatilla. Cuantos más rombos, más difícil de encontrar.</p>`
    + `<ul class="rarity-legend">${levels}</ul>`
    + `<p class="small muted">Las ediciones limitadas se fabricaron en cantidad reducida; por eso suelen ser las más raras.</p>`
    + `<button class="button" data-close>Entendido</button>`, '¿Qué es la rareza?');
}
const euro = n => n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: n % 1 ? 2 : 0 });
const priceOf = r => { const n = Number(r.price); return r.price !== '' && r.price != null && Number.isFinite(n) ? n : null; };
function collectionStats() {
  const owned = records.filter(r => r.list === 'collection');
  const prices = owned.map(priceOf).filter(n => n !== null);
  return {
    owned,
    wish: records.filter(r => r.list === 'wishlist'),
    spent: prices.reduce((a, b) => a + b, 0),
    priced: prices.length,
    brands: new Set(owned.map(r => catalogById(r.shoeId)?.brand).filter(Boolean)).size
  };
}
const routeIcon = route => icon(route === 'explore' ? 'search' : route === 'wishlist' ? 'heart' : route);

/* ───────────────────────── Navegación ───────────────────────── */

const NAV_ITEMS = [['dashboard', 'Dashboard'], ['explore', 'Explorar'], ['collection', 'Mi colección'], ['wishlist', 'Wishlist'], ['people', 'Buscar amigos']];
const SHORT_LABELS = { dashboard: 'Inicio', explore: 'Explorar', collection: 'Colección', wishlist: 'Wishlist', people: 'Amigos' };
const PAGE_TITLES = { item: 'Mi zapatilla', dashboard: 'Dashboard', explore: 'Explorar', collection: 'Mi colección', wishlist: 'Wishlist', profile: 'Mi perfil', form: 'Añadir zapatilla', people: 'Buscar amigos', u: 'Perfil' };

function nav(current) {
  const active = current === 'detail' || current === 'form' ? 'explore' : current === 'u' ? 'people' : current;
  const attrs = route => `data-route="${route}" class="${active === route ? 'active' : ''}"${active === route ? ' aria-current="page"' : ''}`;
  const pending = pendingCount();
  const badge = route => (route === 'people' && pending
    ? `<span class="nav-badge" aria-hidden="true">${pending > 9 ? '9+' : pending}</span><span class="sr-only">, ${pending} ${pending === 1 ? 'solicitud de amistad' : 'solicitudes de amistad'}</span>` : '');
  $('bottomNav').innerHTML = NAV_ITEMS.map(([route]) => `<button ${attrs(route)}><span class="nav-icon">${routeIcon(route)}${badge(route)}</span><span>${SHORT_LABELS[route]}</span></button>`).join('');
  $('desktopNav').innerHTML = NAV_ITEMS.concat([['profile', 'Perfil']]).map(([route, label]) => `<button ${attrs(route)}>${routeIcon(route)} ${label}${badge(route)}</button>`).join('');
}

function navigate(route) {
  if (location.hash === '#' + route) render();
  else location.hash = '#' + route;
}

function goBack(fallback) {
  // Si venimos de otra pantalla de la app (que no sea un formulario), volvemos a ella;
  // si no (enlace directo o venimos de un formulario), vamos a la ruta por defecto.
  if (prevRoute && !prevRoute.startsWith('form')) history.back();
  else navigate(fallback);
}

function currentRoute() {
  return decodeURIComponent(location.hash.replace(/^#\/?/, '') || 'dashboard');
}

/* ───────────────────────── Componentes ───────────────────────── */

function header(title, subtitle = '') {
  return `<h1 class="page-title">${escapeHtml(title)}</h1>${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ''}`;
}

function sneakerImage(shoe, large = false) {
  const cls = large ? 'detail-image' : 'placeholder';
  const name = escapeHtml(`${shoe?.brand} ${shoe?.model}`);
  // Primero la copia local (assets/sneakers/…); si no existe, la imagen original de la web; si tampoco, aviso.
  // ?v= obliga al navegador a descargar las fotos nuevas cuando se actualizan (súbelo si cambias imágenes).
  const local = shoe?.imageLocal ? `${shoe.imageLocal}?v=${IMG_VERSION}` : '';
  const remote = shoe?.imageUrl || '';
  const src = local || remote;
  const fallback = local && remote ? ` data-fallback="${escapeHtml(remote)}"` : '';
  return `<div class="${cls} sneaker-photo" role="img" aria-label="${name}">`
    + (src ? `<img loading="${large ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer" src="${escapeHtml(src)}"${fallback} alt="">` : '')
    + `<span class="photo-fallback">${icon('shoe')}<small>Imagen no disponible</small></span></div>`;
}

function sneakerCard(shoe, stateText = null) {
  const owned = records.some(r => r.shoeId === shoe.id && r.list === 'collection');
  const wish = records.some(r => r.shoeId === shoe.id && r.list === 'wishlist');
  const favLabel = wish ? 'Quitar de wishlist' : 'Añadir a wishlist';
  return `<article class="sneaker-card" data-shoe-card="${shoe.id}">${sneakerImage(shoe)}`
    + `<div class="sneaker-meta"><span class="eyebrow">${escapeHtml(shoe.brand)} · ${shoe.year}</span>${rarityPill(shoe)}</div>`
    + `<h3><a class="card-link" href="#detail/${shoe.id}">${escapeHtml(shoe.model)}</a></h3><p>${escapeHtml(shoe.colorway)}</p>`
    + `<div class="card-bottom"><span class="record-state">${stateText ? escapeHtml(stateText) : owned ? 'EN COLECCIÓN' : wish ? 'EN WISHLIST' : 'En catálogo'}</span>`
    + `<button class="icon-btn ${wish ? 'heart-on' : ''}" data-fav="${shoe.id}" title="${favLabel}" aria-label="${favLabel}: ${escapeHtml(shoe.model)}" aria-pressed="${wish}">${icon('heart')}</button></div></article>`;
}

function recordCard(r) {
  const s = catalogById(r.shoeId);
  if (!s) return '';
  const price = priceOf(r);
  const info = r.list === 'collection'
    ? `Talla EU ${escapeHtml(r.size || '—')} · ${escapeHtml(r.condition || 'Sin indicar')}${price !== null ? ` · ${euro(price)}` : ''}`
    : (r.size ? `Busco talla EU ${escapeHtml(r.size)} · ` : '') + escapeHtml(s.colorway);
  const note = r.notes ? `<p class="record-note">“${escapeHtml(r.notes)}”</p>` : '';
  return `<article class="record" data-record="${escapeHtml(r.id)}">${sneakerImage(s)}<div class="record-info"><div class="eyebrow">${escapeHtml(s.brand)} · ${s.year}</div>`
    + `<div class="record-name"><a class="card-link" href="#item/${escapeHtml(r.id)}">${escapeHtml(s.model)}</a></div><p>${info}</p>${note}<span class="record-state">${r.list === 'collection' ? 'EN MI COLECCIÓN' : 'EN WISHLIST'}</span></div>`
    + `<div class="record-actions"><button class="icon-btn" data-menu="${escapeHtml(r.id)}" aria-label="Opciones de ${escapeHtml(s.model)}" aria-haspopup="dialog">${icon('more')}</button></div></article>`;
}

function emptyState(kind) {
  const isWish = kind === 'wishlist';
  return `<div class="empty">${icon(isWish ? 'heart' : 'footprints')}<h2>${isWish ? 'Tu Wishlist está vacía' : 'Tu colección empieza aquí'}</h2>`
    + `<p>${isWish ? 'Guarda las zapatillas que te gustaría conseguir y tenlas siempre a mano.' : 'Añade tus primeras zapatillas y organiza tu colección en un solo lugar.'}</p>`
    + `<button class="button" data-route="explore">Explorar zapatillas</button></div>`;
}

function noResults() {
  return `<div class="empty">${icon('search')}<h2>No encontramos zapatillas</h2><p>Prueba con otro modelo o elimina los filtros seleccionados.</p><button class="button" data-clear-filters>Limpiar filtros</button></div>`;
}

function makeOptions(values, selected, label) {
  return `<option value="">${label}</option>` + values.map(x => `<option value="${escapeHtml(x)}" ${x === selected ? 'selected' : ''}>${escapeHtml(x)}</option>`).join('');
}

/* ───────────────────────── Páginas ───────────────────────── */

function dashboard() {
  const { owned, wish, spent, priced, brands } = collectionStats();
  const statLink = (route, n, ic, label) => `<button class="stat" data-route="${route}"><div class="stat-head"><strong>${n}</strong>${icon(ic)}</div>`
    + `<div class="stat-label">${label}</div><div class="stat-more">Ver todo <span aria-hidden="true">→</span></div></button>`;
  const statInfo = (value, label, note) => `<div class="stat stat-info"><div class="stat-head"><strong>${value}</strong></div><div class="stat-label">${label}</div><div class="stat-note">${note}</div></div>`;
  return header('Dashboard', 'Tu universo sneaker, en un solo lugar')
    + `<div class="stats">${statLink('collection', owned.length, 'collection', 'Colección')}${statLink('wishlist', wish.length, 'heart', 'Wishlist')}`
    + statInfo(priced ? euro(spent) : '—', 'Invertido', priced ? `en ${priced} de ${owned.length} ${owned.length === 1 ? 'par' : 'pares'}` : 'Añade el precio al guardar')
    + statInfo(brands, brands === 1 ? 'Marca' : 'Marcas', 'en tu colección') + `</div>`
    + `<h2 class="section-title">Tu colección reciente</h2>`
    + (owned.length ? `<div class="stack">${owned.slice(-4).reverse().map(recordCard).join('')}</div>` : emptyState('collection'))
    + `<h2 class="section-title">Accesos rápidos</h2><div class="quick-actions"><button class="button" data-route="explore">${icon('search')}Explorar zapatillas</button>`
    + `<button class="button secondary" data-route="collection">${icon('collection')}Ver mi colección</button></div>`;
}

function filterCatalog() {
  const q = filterState.q.toLocaleLowerCase('es').trim();
  const list = CATALOG.filter(s =>
    (!q || [s.brand, s.model, s.colorway, s.sku, s.category, String(s.year)].join(' ').toLocaleLowerCase('es').includes(q))
    && (!filterState.brand || s.brand === filterState.brand)
    && (!filterState.rarity || s.rarity === filterState.rarity)
    && (!filterState.year || String(s.year) === filterState.year));
  const sorters = {
    new: (a, b) => b.year - a.year,
    old: (a, b) => a.year - b.year,
    rarity: (a, b) => (RARITY_ORDER[a.rarity] ?? 9) - (RARITY_ORDER[b.rarity] ?? 9),
    brand: (a, b) => a.brand.localeCompare(b.brand, 'es') || a.model.localeCompare(b.model, 'es')
  };
  return sorters[filterState.sort] ? list.slice().sort(sorters[filterState.sort]) : list;
}

const hasFilters = () => Boolean(filterState.q.trim() || filterState.brand || filterState.rarity || filterState.year);

function explore() {
  const brands = [...new Set(CATALOG.map(s => s.brand))].sort((a, b) => a.localeCompare(b, 'es'));
  const years = [...new Set(CATALOG.map(s => String(s.year)))].sort().reverse();
  const rarities = [...new Set(CATALOG.map(s => s.rarity))].sort((a, b) => (RARITY_ORDER[a] ?? 9) - (RARITY_ORDER[b] ?? 9));
  const sortOpts = [['', 'Destacadas'], ['new', 'Más recientes'], ['old', 'Más antiguas'], ['rarity', 'Más raras'], ['brand', 'Marca (A–Z)']];
  return header('Explorar', 'Descubre zapatillas únicas')
    + `<div class="toolbar"><label class="searchbox">${icon('search')}<input id="catalogSearch" type="search" placeholder="Buscar zapatillas, modelos..." value="${escapeHtml(filterState.q)}" aria-label="Buscar zapatillas" autocomplete="off"></label>`
    + `<div class="filters">`
    + `<select class="select-filter" id="brandFilter" aria-label="Filtrar por marca">${makeOptions(brands, filterState.brand, 'Marca')}</select>`
    + `<select class="select-filter" id="yearFilter" aria-label="Filtrar por año">${makeOptions(years, filterState.year, 'Año')}</select>`
    + `<select class="select-filter" id="rarityFilter" aria-label="Filtrar por rareza"><option value="">Rareza</option>${rarities.map(r => `<option value="${escapeHtml(r)}" ${r === filterState.rarity ? 'selected' : ''}>${'◆'.repeat(rarityInfo(r).level)} ${rarityInfo(r).label}</option>`).join('')}</select>`
    + `<select class="select-filter" id="sortFilter" aria-label="Ordenar">${sortOpts.map(([v, l]) => `<option value="${v}" ${filterState.sort === v ? 'selected' : ''}>${v ? l : 'Ordenar'}</option>`).join('')}</select></div>`
    + `<button class="text-link rarity-help-link" type="button" data-rarity-help>${gems(3)}¿Qué significa la rareza?</button>`
    + `<div class="results-row"><span id="resultCount" aria-live="polite"></span><button class="text-link" id="clearFilters" data-clear-filters>Limpiar filtros</button></div></div><div id="catalogResults"></div>`;
}

function updateCatalog() {
  const root = $('catalogResults');
  if (!root) return;
  const data = filterCatalog();
  const n = data.length;
  $('resultCount').textContent = `${n} zapatilla${n === 1 ? '' : 's'} encontrada${n === 1 ? '' : 's'}`;
  root.innerHTML = n ? `<div class="sneaker-grid">${data.map(x => sneakerCard(x)).join('')}</div>` : noResults();
  const clear = $('clearFilters');
  if (clear) clear.hidden = !hasFilters();
}

function listPage(kind) {
  const isWish = kind === 'wishlist';
  const { owned, wish, spent, priced } = collectionStats();
  const n = isWish ? wish.length : owned.length;
  const summary = n ? `<p class="list-summary">${n} ${n === 1 ? 'zapatilla' : 'zapatillas'}${!isWish && priced ? ` · ${euro(spent)} invertidos` : ''}</p>` : '';
  return header(isWish ? 'Wishlist' : 'Mi colección', isWish ? 'Las zapatillas que sueñas tener' : 'Gestiona las zapatillas que ya tienes') + summary
    + `<label class="searchbox">${icon('search')}<input data-list-search="${kind}" type="search" placeholder="Buscar en mi ${isWish ? 'Wishlist' : 'colección'}..." value="${escapeHtml(listSearch[kind])}" aria-label="Buscar en ${isWish ? 'Wishlist' : 'mi colección'}" autocomplete="off"></label>`
    + `<div id="listResults" style="margin-top:18px"></div>`;
}

function updateList(kind) {
  const root = $('listResults');
  if (!root) return;
  const all = records.filter(r => r.list === kind);
  const q = listSearch[kind].toLocaleLowerCase('es').trim();
  const shown = all.filter(r => {
    const s = catalogById(r.shoeId);
    return s && [s.brand, s.model, s.colorway].join(' ').toLocaleLowerCase('es').includes(q);
  });
  root.innerHTML = !all.length ? emptyState(kind)
    : !shown.length ? `<div class="empty">${icon('search')}<h2>Sin resultados</h2><p>No hay zapatillas que coincidan con tu búsqueda.</p><button class="button" data-reset-list="${kind}">Limpiar búsqueda</button></div>`
    : `<div class="stack">${shown.map(recordCard).join('')}</div>`;
}

function detail(id) {
  const s = catalogById(id);
  if (!s) return noResults();
  const owned = records.some(r => r.shoeId === id && r.list === 'collection');
  const wish = records.some(r => r.shoeId === id && r.list === 'wishlist');
  const favLabel = wish ? 'Quitar de wishlist' : 'Añadir a wishlist';
  return `<div class="detail-header"><button class="icon-btn" data-back="explore" aria-label="Volver">${icon('back')}</button><strong>Detalle de zapatilla</strong>`
    + `<button class="icon-btn ${wish ? 'heart-on' : ''}" data-fav="${s.id}" aria-label="${favLabel}" aria-pressed="${wish}">${icon('heart')}</button></div>`
    + sneakerImage(s, true)
    + `<div class="detail-content"><div class="sneaker-meta"><span class="eyebrow">${escapeHtml(s.brand)} · ${s.year}</span>${rarityPill(s)}</div>`
    + `<h1>${escapeHtml(s.model)}</h1><div class="muted">${escapeHtml(s.colorway)}</div>${rarityBox(s)}<hr><strong>Sobre este modelo</strong>`
    + `<p class="description">${escapeHtml(s.description)}</p><p class="small muted">SKU: ${escapeHtml(s.sku)} · ${escapeHtml(s.category)}</p>`
    + `<div class="detail-buttons"><button class="button" data-add="${s.id}">${icon('plus')}${owned ? 'Editar en mi colección' : 'Añadir a mi colección'}</button>`
    + `<button class="button secondary" data-fav="${s.id}">${icon('heart')}${wish ? 'Quitar de Wishlist' : 'Añadir a Wishlist'}</button></div></div>`
    + suggestions(s);
}

// "Más de esta marca" (y, si hay pocas, de la misma categoría).
function suggestions(s) {
  const sameBrand = CATALOG.filter(x => x.id !== s.id && x.brand === s.brand);
  const sameCat = CATALOG.filter(x => x.id !== s.id && x.brand !== s.brand && x.category === s.category);
  const list = sameBrand.concat(sameCat).slice(0, 4);
  if (!list.length) return '';
  const title = sameBrand.length ? `Más de ${escapeHtml(s.brand)}` : 'También te puede gustar';
  return `<section class="suggestions" aria-label="${title}"><h2 class="section-title">${title}</h2><div class="sneaker-grid">${list.map(x => sneakerCard(x)).join('')}</div></section>`;
}

// Fecha "2024-02-01" → "01/02/2024" (sin pasar por UTC para no cambiar de día).
const fmtDate = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };

function itemPage(id) {
  const r = records.find(x => x.id === id);
  const s = r && catalogById(r.shoeId);
  if (!s) return `<div class="empty">${icon('search')}<h2>Esta zapatilla ya no está guardada</h2><p>Puede que la hayas eliminado.</p><button class="button" data-route="collection">Ir a mi colección</button></div>`;
  const inCollection = r.list === 'collection';
  const price = priceOf(r);
  const row = (label, value) => `<div class="saved-row"><dt>${label}</dt><dd>${value || '<span class="muted">Sin indicar</span>'}</dd></div>`;
  const rows = inCollection
    ? row('Talla', r.size ? `EU ${escapeHtml(r.size)}` : '') + row('Estado', escapeHtml(r.condition)) + row('Precio pagado', price !== null ? euro(price) : '') + row('Fecha de compra', fmtDate(r.date))
    : row('Talla que buscas', r.size ? `EU ${escapeHtml(r.size)}` : '');
  const added = r.createdAt ? new Date(r.createdAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  return `<div class="detail-header"><button class="icon-btn" data-back="${r.list}" aria-label="Volver">${icon('back')}</button><strong>${inCollection ? 'En mi colección' : 'En mi Wishlist'}</strong><span style="width:44px"></span></div>`
    + sneakerImage(s, true)
    + `<div class="detail-content"><div class="sneaker-meta"><span class="eyebrow">${escapeHtml(s.brand)} · ${s.year}</span>${rarityPill(s)}</div>`
    + `<h1>${escapeHtml(s.model)}</h1><div class="muted">${escapeHtml(s.colorway)}</div>${rarityBox(s)}<hr>`
    + `<h2 class="saved-title">Tus datos</h2><dl class="saved-data">${rows}</dl>`
    + `<h2 class="saved-title">Notas personales</h2>`
    + (r.notes ? `<p class="saved-note">${escapeHtml(r.notes)}</p>` : `<p class="saved-note muted">Todavía no has escrito ninguna nota.</p>`)
    + (added ? `<p class="small muted">Guardada el ${added}</p>` : '')
    + `<div class="detail-buttons"><button class="button" data-edit="${escapeHtml(r.id)}">${icon('edit')}Editar mis datos</button>`
    + (inCollection ? '' : `<button class="button secondary" data-move="${escapeHtml(r.id)}">${icon('collection')}Mover a mi colección</button>`)
    + `<button class="button secondary" data-detail="${s.id}">${icon('search')}Ver ficha del modelo</button>`
    + `<button class="button ghost danger-text" data-delete="${escapeHtml(r.id)}">${icon('trash')}Eliminar de ${inCollection ? 'mi colección' : 'la Wishlist'}</button></div></div>`;
}

/* ───────────────────────── Perfiles ───────────────────────── */

const safeAvatarUrl = url => (url && AVATAR_PREFIX && String(url).startsWith(AVATAR_PREFIX) ? url : '');
function avatarHtml(p, size = 'md') {
  const name = (p?.display_name || p?.username || '?').trim();
  const url = safeAvatarUrl(p?.avatar_url);
  if (url) return `<span class="avatar avatar-${size}"><img src="${escapeHtml(url)}" alt="" loading="lazy" decoding="async"></span>`;
  return `<span class="avatar avatar-${size} avatar-initial" aria-hidden="true">${escapeHtml(([...name][0] || '?').toLocaleUpperCase('es'))}</span>`;
}
const loadingHtml = text => `<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>${escapeHtml(text)}</div>`;
const profileLink = username => `${appUrl()}#u/${encodeURIComponent(username)}`;

// Botón de perfil de la barra superior: tu foto (o inicial) si tienes cuenta.
function updateAccountUi() {
  const btn = document.querySelector('.profile-trigger');
  if (!btn) return;
  if (mode === 'cloud' && me?.username) {
    btn.innerHTML = avatarHtml(me, 'sm');
    btn.classList.add('has-avatar');
  } else {
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS.profile}</svg>`;
    btn.classList.remove('has-avatar');
  }
}

function cloudOffNotice() {
  return `<div class="empty">${icon('people')}<h2>Disponible con cuentas reales</h2><p>Para ver perfiles y buscar amigos hay que activar las cuentas de ZAPS (Supabase). Mientras tanto, tus datos se guardan solo en este navegador.</p></div>`;
}

function profile() {
  if (mode === 'cloud') return ownProfile();
  const isGuest = mode === 'guest';
  const u = isGuest ? { name: 'Invitado' } : getUsers()[activeEmail];
  const note = isGuest
    ? (CLOUD ? 'Estás como invitado: tus zapatillas solo se guardan en este navegador. Crea una cuenta para guardarlas en la nube, tener tu perfil y que tus amigos te encuentren.'
      : 'Estás como invitado: tus zapatillas solo se guardan en este navegador.')
    : 'Cuenta de demostración local: sin sincronización.';
  return header('Mi perfil', 'Tu espacio personal en ZAPS')
    + `<div class="profile-card"><h2>${escapeHtml(u?.name || 'Usuario')}</h2>${isGuest ? '' : `<p>${escapeHtml(activeEmail || '')}</p>`}<p class="help-text">${note}</p></div>`
    + (isGuest && CLOUD ? `<div class="profile-actions"><button class="button" data-leave-guest="register">Crear una cuenta</button><button class="button secondary" data-leave-guest="login">Ya tengo cuenta</button></div>` : '')
    + `<div class="profile-actions"><button class="button secondary" id="exportData">Descargar copia de mis datos (JSON)</button><button class="button ${isGuest ? 'ghost' : 'danger'}" data-logout>${isGuest ? 'Salir del modo invitado' : 'Cerrar sesión'}</button></div>`;
}

function ownProfile() {
  const { owned, wish } = collectionStats();
  return header('Mi perfil', 'Así te ven los demás en ZAPS')
    + `<section class="profile-hero">${avatarHtml(me, 'xl')}<div class="profile-hero-text"><h2>${escapeHtml(me.display_name || me.username)}</h2>`
    + `<p class="profile-handle">@${escapeHtml(me.username)}</p>`
    + (me.bio ? `<p class="profile-bio">${escapeHtml(me.bio)}</p>` : `<p class="profile-bio muted">Aún no tienes descripción. Añade una en “Editar perfil”.</p>`)
    + `<p class="profile-counts"><span><strong>${friendsOf('friends').length}</strong> ${friendsOf('friends').length === 1 ? 'amigo' : 'amigos'}</span><span><strong>${owned.length}</strong> en colección</span><span><strong>${wish.length}</strong> en wishlist</span></p></div></section>`
    + `<div class="profile-actions"><button class="button" data-route="profile/edit">${icon('edit')}Editar perfil</button>`
    + `<button class="button secondary" data-route="u/${escapeHtml(me.username)}">${icon('people')}Ver cómo me ven los demás</button>`
    + `<button class="button secondary" data-copy-profile="${escapeHtml(me.username)}">${icon('link')}Copiar enlace a mi perfil</button></div>`
    + `<h2 class="section-title">Cuenta</h2><div class="profile-card"><p class="small muted">Correo (solo lo ves tú)</p><p class="account-email">${escapeHtml(me.email || '')}</p>`
    + `<p class="help-text">Tu colección se guarda en tu cuenta: entra con este correo desde cualquier dispositivo. Los demás ven qué zapatillas tienes y buscas, pero nunca tu correo, el precio, la fecha de compra ni tus notas.</p></div>`
    + `<div class="profile-actions"><button class="button secondary" id="exportData">Descargar copia de mis datos (JSON)</button><button class="button danger" data-logout>Cerrar sesión</button>`
    + `<button class="button ghost danger-text" data-delete-account>Eliminar mi cuenta</button></div>`;
}

// ── Editar perfil ──
let pendingAvatar = null;   // foto nueva ya recortada (Blob), pendiente de guardar
let removeAvatar = false;

function profileEdit() {
  if (mode !== 'cloud') return profile();
  pendingAvatar = null;
  removeAvatar = false;
  const bio = me.bio || '';
  return `<div class="detail-header"><button class="icon-btn" data-back="profile" aria-label="Volver">${icon('back')}</button><strong>Editar perfil</strong><span style="width:44px"></span></div>`
    + `<form id="profileForm" class="form-panel" novalidate><h2>Editar perfil</h2><p class="subtitle">Esto es lo que verán los demás.</p>`
    + `<div class="avatar-edit"><div id="avatarPreview">${avatarHtml(me, 'xl')}</div><div class="avatar-edit-actions">`
    + `<label class="button secondary file-button">${icon('camera')}Cambiar foto<input type="file" id="avatarInput" accept="image/*" class="sr-only"></label>`
    + `<button type="button" class="button ghost" data-remove-avatar ${safeAvatarUrl(me.avatar_url) ? '' : 'hidden'}>Quitar foto</button>`
    + `<small class="help-text">La que quieras: se recorta en cuadrado desde el centro.</small></div></div>`
    + `<div class="field" id="fieldDisplayName"><label for="displayName">Nombre</label><input id="displayName" name="displayName" maxlength="40" value="${escapeHtml(me.display_name || '')}" autocomplete="nickname" placeholder="Cómo quieres que te llamen"></div>`
    + `<div class="field" id="fieldUsername"><label for="username">Nombre de usuario *</label><div class="input-prefix"><span aria-hidden="true">@</span><input id="username" name="username" maxlength="20" value="${escapeHtml(me.username)}" autocapitalize="none" autocomplete="username" spellcheck="false" aria-describedby="usernameHint"></div>`
    + `<small class="help-text" id="usernameHint">Con él te encuentran tus amigos. 3–20 caracteres: letras sin tildes, números, punto o guion bajo.</small></div>`
    + `<div class="field" id="fieldBio"><label for="bio">Descripción</label><textarea id="bio" name="bio" maxlength="160" placeholder="Cuéntales qué zapatillas te gustan…" aria-describedby="bioCount">${escapeHtml(bio)}</textarea><small class="help-text counter" id="bioCount">${bio.length}/160</small></div>`
    + `<div class="form-actions"><button type="button" class="button secondary" data-back="profile">Cancelar</button><button class="button" type="submit">Guardar perfil</button></div></form>`;
}

// Recorta la foto elegida a un cuadrado de 400×400 y la comprime (pesa unos 30–60 KB).
async function makeAvatar(file) {
  if (!file.type.startsWith('image/')) throw new Error('Ese archivo no es una imagen.');
  if (file.size > 20 * 1024 * 1024) throw new Error('La imagen es demasiado grande (máximo 20 MB).');
  let source;
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('No se ha podido abrir esa imagen. Prueba con una JPG o PNG.'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = source.width, h = source.height, side = Math.min(w, h), size = 400;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
  const toBlob = (type, q) => new Promise(resolve => canvas.toBlob(resolve, type, q));
  let blob = await toBlob('image/webp', 0.86);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.88);
  if (!blob) throw new Error('No se ha podido preparar la foto.');
  return blob;
}

async function onAvatarChosen(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    pendingAvatar = await makeAvatar(file);
    removeAvatar = false;
    $('avatarPreview').innerHTML = `<span class="avatar avatar-xl"><img src="${URL.createObjectURL(pendingAvatar)}" alt="Vista previa de tu nueva foto"></span>`;
    document.querySelector('[data-remove-avatar]')?.removeAttribute('hidden');
    notify('Foto lista. Pulsa “Guardar perfil” para usarla.');
  } catch (err) {
    notify(err.message || 'No se ha podido usar esa imagen.', 'error');
  }
}

async function uploadAvatar(blob) {
  const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
  const path = `${me.id}/avatar-${Date.now()}.${ext}`;
  const { error } = await sb.storage.from('avatars').upload(path, blob, { contentType: blob.type, cacheControl: '31536000', upsert: false });
  if (error) throw error;
  return sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
}
function deleteAvatarFile(url) {
  const safe = safeAvatarUrl(url);
  if (!safe) return;
  const path = decodeURIComponent(safe.slice(AVATAR_PREFIX.length).split('?')[0]);
  if (path.startsWith(me.id + '/')) sb.storage.from('avatars').remove([path]).catch(() => {});
}

function fieldError(id, msg) {
  const el = $(id);
  el.classList.add('invalid');
  el.insertAdjacentHTML('beforeend', `<small class="field-error" role="alert">${escapeHtml(msg)}</small>`);
  const input = el.querySelector('input, textarea');
  input?.setAttribute('aria-invalid', 'true');
  input?.focus();
}

async function saveProfile(form) {
  form.querySelectorAll('.field').forEach(el => {
    el.classList.remove('invalid');
    el.querySelector('.field-error')?.remove();
    el.querySelectorAll('[aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
  });
  const username = normUsername(form.elements.username.value);
  const display = form.elements.displayName.value.trim().slice(0, 40);
  const bio = form.elements.bio.value.trim().slice(0, 160);
  const problem = usernameProblem(username);
  if (problem) return fieldError('fieldUsername', problem);

  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  submit.classList.add('is-loading');
  let uploaded = null;
  try {
    if (username !== me.username && await usernameTaken(username, me.id)) return fieldError('fieldUsername', `@${username} ya está cogido. Prueba con otro.`);
    const oldUrl = me.avatar_url;
    let avatar_url = oldUrl;
    if (pendingAvatar) avatar_url = uploaded = await uploadAvatar(pendingAvatar);
    else if (removeAvatar) avatar_url = null;
    const { data, error } = await sb.from('profiles')
      .update({ username, display_name: display || username, bio, avatar_url })
      .eq('id', me.id).select().single();
    if (error) throw error;
    me = { ...me, ...data };
    if (oldUrl && oldUrl !== avatar_url) deleteAvatarFile(oldUrl);
    pendingAvatar = null;
    publicCache.clear();
    updateAccountUi();
    notify('Perfil guardado');
    navigate('profile');
  } catch (err) {
    console.error('ZAPS: error guardando el perfil', err);
    if (uploaded) deleteAvatarFile(uploaded);
    if (err?.code === '23505') fieldError('fieldUsername', `@${username} ya está cogido. Prueba con otro.`);
    else notify(err?.statusCode === '413' || /size|large/i.test(err?.message) ? 'La foto pesa demasiado.' : cloudErrorMessage(err), 'error');
  } finally {
    submit.disabled = false;
    submit.classList.remove('is-loading');
  }
}

async function copyProfileLink(username) {
  const link = profileLink(username);
  try {
    await navigator.clipboard.writeText(link);
    notify('Enlace copiado. ¡Compártelo con tus amigos!');
  } catch {
    modal(`<h2>Enlace a tu perfil</h2><p>Cópialo y compártelo:</p><input class="copy-input" readonly value="${escapeHtml(link)}" aria-label="Enlace a tu perfil"><button class="button" data-close>Hecho</button>`, 'Enlace a tu perfil');
    document.querySelector('.copy-input')?.select();
  }
}

function confirmDeleteAccount() {
  modal(`<h2>Eliminar mi cuenta</h2><p>Se borrarán tu perfil, tu foto y todas tus zapatillas guardadas. <strong>No se puede deshacer.</strong></p>`
    + `<div class="button-row"><button class="button secondary" data-close>Cancelar</button><button class="button danger" data-confirm-delete-account>Eliminar para siempre</button></div>`,
    'Eliminar mi cuenta');
}
async function deleteAccount(btn) {
  btn.disabled = true;
  try {
    const { data: files } = await sb.storage.from('avatars').list(me.id);
    if (files?.length) await sb.storage.from('avatars').remove(files.map(f => `${me.id}/${f.name}`));
    const { error } = await sb.rpc('delete_my_account');
    if (error) throw error;
    mode = null;
    me = null;
    closeModal();
    showAuth();
    await sb.auth.signOut({ scope: 'local' }).catch(() => {});
    notify('Tu cuenta se ha eliminado.');
  } catch (err) {
    console.error('ZAPS: error eliminando la cuenta', err);
    btn.disabled = false;
    notify(cloudErrorMessage(err), 'error');
  }
}

/* ───────────────────────── Amigos ───────────────────────── */

// Tus amistades (solo con cuenta): { id, requester, addressee, status, created_at, other: perfil de la otra persona }
let friendships = [];
let friendsLoadedAt = 0;

async function loadFriends() {
  if (mode !== 'cloud' || !sb) { friendships = []; return; }
  const { data: rows, error } = await sb.from('friendships').select('id, requester, addressee, status, created_at');
  if (error) throw error;
  const ids = [...new Set(rows.map(r => (r.requester === me.id ? r.addressee : r.requester)))];
  let people = [];
  if (ids.length) {
    const res = await sb.from('profiles').select('id, username, display_name, bio, avatar_url').in('id', ids);
    if (res.error) throw res.error;
    people = res.data;
  }
  const byId = Object.fromEntries(people.map(p => [p.id, p]));
  friendships = rows.map(r => ({ ...r, other: byId[r.requester === me.id ? r.addressee : r.requester] })).filter(r => r.other);
  friendsLoadedAt = Date.now();
}

const friendsOf = kind => friendships.filter(f => (kind === 'friends' ? f.status === 'accepted'
  : kind === 'received' ? f.status === 'pending' && f.addressee === me.id
  : f.status === 'pending' && f.requester === me.id))
  .sort((a, b) => (a.other.display_name || a.other.username).localeCompare(b.other.display_name || b.other.username, 'es'));

function relationWith(profileId) {
  const row = friendships.find(f => f.requester === profileId || f.addressee === profileId);
  if (!row) return { state: 'none' };
  if (row.status === 'accepted') return { state: 'friends', row };
  return { state: row.requester === me.id ? 'sent' : 'received', row };
}

const pendingCount = () => (mode === 'cloud' ? friendsOf('received').length : 0);

// Botones de amistad para el perfil de otra persona.
function friendActions(profileRow) {
  if (mode !== 'cloud') {
    return CLOUD && sb ? `<button class="button" data-need-account>${icon('userPlus')}Añadir amigo</button>` : '';
  }
  const { state, row } = relationWith(profileRow.id);
  const name = escapeHtml(profileRow.display_name || profileRow.username);
  if (state === 'friends') return `<button class="button secondary" data-friend-remove="${row.id}" aria-label="Sois amigos. Eliminar a ${name} de tus amigos">${icon('check')}Amigos</button>`;
  if (state === 'sent') return `<button class="button secondary" data-friend-cancel="${row.id}" aria-label="Solicitud enviada. Cancelar solicitud a ${name}">${icon('clock')}Solicitud enviada · Cancelar</button>`;
  if (state === 'received') {
    return `<button class="button" data-friend-accept="${row.id}">${icon('check')}Aceptar solicitud</button>`
      + `<button class="button secondary" data-friend-reject="${row.id}">Rechazar</button>`;
  }
  return `<button class="button" data-friend-add="${profileRow.id}">${icon('userPlus')}Añadir amigo</button>`;
}

function friendErrorMessage(err) {
  if (err?.code === '23505') return 'Ya hay una solicitud entre vosotros. Mira en Amigos → Solicitudes.';
  if (err?.code === 'PGRST116') return 'Esa solicitud ya no existe (puede que la hayan cancelado).';
  return cloudErrorMessage(err).replace('No se ha podido guardar', 'No se ha podido completar');
}

// Ejecuta una acción de amistad, vuelve a cargar la lista y repinta la pantalla.
async function friendAction(btn, op, okMessage) {
  btn.disabled = true;
  btn.classList.add('is-loading');
  try {
    const { error } = await op();
    if (error) throw error;
    notify(okMessage);
  } catch (err) {
    console.error('ZAPS: error con amigos', err);
    notify(friendErrorMessage(err), 'error');
  }
  try { await loadFriends(); } catch (err) { console.error(err); }
  publicCache.clear();
  closeModal();
  refresh();
}

function onFriendButton(btn, d) {
  const nameOf = id => {
    const f = friendships.find(x => x.id === id);
    return f ? (f.other.display_name || f.other.username) : '';
  };
  if (d.friendAdd) return friendAction(btn, () => sb.from('friendships').insert({ requester: me.id, addressee: d.friendAdd }), 'Solicitud de amistad enviada');
  if (d.friendAccept) {
    const name = nameOf(d.friendAccept);
    return friendAction(btn, () => sb.from('friendships').update({ status: 'accepted', responded_at: new Date().toISOString() }).eq('id', d.friendAccept).select('id').single(),
      name ? `¡Ahora ${name} y tú sois amigos!` : '¡Ahora sois amigos!');
  }
  if (d.friendReject) return friendAction(btn, () => sb.from('friendships').delete().eq('id', d.friendReject), 'Solicitud rechazada');
  if (d.friendCancel) return friendAction(btn, () => sb.from('friendships').delete().eq('id', d.friendCancel), 'Solicitud cancelada');
  if (d.friendRemove) {
    const name = escapeHtml(nameOf(d.friendRemove));
    return modal(`<h2>Eliminar amigo</h2><p>¿Quieres eliminar a <strong>${name}</strong> de tus amigos? Podréis volver a añadiros cuando queráis.</p>`
      + `<div class="button-row"><button class="button secondary" data-close>Cancelar</button><button class="button danger" data-friend-remove-confirm="${d.friendRemove}">Eliminar</button></div>`, 'Eliminar amigo');
  }
  if (d.friendRemoveConfirm) return friendAction(btn, () => sb.from('friendships').delete().eq('id', d.friendRemoveConfirm), 'Amigo eliminado');
  return null;
}

// Bloque de la pestaña Amigos (sin búsqueda): solicitudes, amigos y enviadas.
function friendsSection() {
  if (mode !== 'cloud') {
    return CLOUD && sb ? `<div class="friends-cta"><p>Crea una cuenta para añadir amigos y que te encuentren.</p><button class="button" data-leave-guest="register">Crear una cuenta</button></div>` : '';
  }
  const received = friendsOf('received');
  const mine = friendsOf('friends');
  const sent = friendsOf('sent');
  const row = (f, actions) => `<div class="person-row">${personRow(f.other)}${actions ? `<div class="person-actions">${actions}</div>` : ''}</div>`;
  let html = '';
  if (received.length) {
    html += `<h2 class="section-title">Solicitudes recibidas <span class="count-pill">${received.length}</span></h2><div class="people-list">`
      + received.map(f => row(f, `<button class="button small" data-friend-accept="${f.id}">Aceptar</button><button class="button secondary small" data-friend-reject="${f.id}">Rechazar</button>`)).join('') + '</div>';
  }
  html += `<h2 class="section-title">Mis amigos <span class="count-pill">${mine.length}</span></h2>`;
  html += mine.length ? `<div class="people-list">${mine.map(f => row(f, '')).join('')}</div>`
    : `<p class="empty-inline">Aún no tienes amigos en ZAPS. Búscalos por su usuario y pulsa “Añadir amigo”.</p>`;
  if (sent.length) {
    html += `<h2 class="section-title">Solicitudes enviadas <span class="count-pill">${sent.length}</span></h2><div class="people-list">`
      + sent.map(f => row(f, `<button class="button secondary small" data-friend-cancel="${f.id}">Cancelar</button>`)).join('') + '</div>';
  }
  return html;
}

// Pequeña etiqueta en los resultados de búsqueda.
function relationTag(profileId) {
  if (mode !== 'cloud' || profileId === me?.id) return '';
  const { state } = relationWith(profileId);
  const text = { friends: 'Amigos', sent: 'Solicitud enviada', received: 'Quiere ser tu amigo' }[state];
  return text ? `<span class="relation-tag ${state}">${text}</span>` : '';
}

// Cada minuto (con la pestaña visible) se miran las solicitudes nuevas para el aviso de "Amigos".
setInterval(async () => {
  if (mode !== 'cloud' || document.visibilityState !== 'visible' || Date.now() - friendsLoadedAt < 55000) return;
  const before = pendingCount();
  const sig = JSON.stringify(friendships.map(f => f.id + f.status));
  try { await loadFriends(); } catch { return; }
  if (JSON.stringify(friendships.map(f => f.id + f.status)) === sig) return;
  const route = currentRoute();
  if (route === 'people' && !peopleQuery.trim()) refresh();
  else nav(route.split('/')[0]);
  if (pendingCount() > before) notify('Tienes una nueva solicitud de amistad');
}, 15000);

/* ───────────────────────── Buscar amigos y perfiles públicos ───────────────────────── */

let peopleQuery = '';
let peopleSeq = 0;
let peopleTimer;

function peoplePage() {
  if (!CLOUD || !sb) return header('Buscar amigos', 'Encuentra a otros coleccionistas') + cloudOffNotice();
  return header('Buscar amigos', 'Encuentra a otros coleccionistas y mira sus zapatillas')
    + `<label class="searchbox">${icon('search')}<input id="peopleSearch" type="search" placeholder="Buscar por @usuario o nombre" value="${escapeHtml(peopleQuery)}" aria-label="Buscar personas por usuario o nombre" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search"></label>`
    + `<div id="friendsBlock"${peopleQuery.trim() ? ' hidden' : ''}>${friendsSection()}</div>`
    + `<h2 class="section-title" id="peopleHeading">${peopleQuery.trim() ? 'Resultados' : 'Gente en ZAPS'}</h2>`
    + `<p class="list-summary people-status" id="peopleStatus" role="status" aria-live="polite"></p><div id="peopleResults" class="people-list"></div>`;
}

function personRow(p) {
  const mine = mode === 'cloud' && p.id === me?.id;
  return `<a class="person" href="#u/${encodeURIComponent(p.username)}">${avatarHtml(p, 'md')}<span class="person-text">`
    + `<strong>${escapeHtml(p.display_name || p.username)}</strong><span class="person-handle">@${escapeHtml(p.username)}${mine ? ' · tú' : ''}</span>${relationTag(p.id)}`
    + (p.bio ? `<span class="person-bio">${escapeHtml(p.bio)}</span>` : '') + `</span>${icon('chevron', 'person-chevron')}</a>`;
}

// Al abrir Amigos se refrescan las solicitudes; si algo ha cambiado, se repinta ese bloque.
async function refreshFriendsBlock() {
  if (mode !== 'cloud') return;
  const sig = JSON.stringify(friendships.map(f => f.id + f.status));
  try { await loadFriends(); } catch { return; }
  if (JSON.stringify(friendships.map(f => f.id + f.status)) === sig) return;
  if ($('friendsBlock')) $('friendsBlock').innerHTML = friendsSection();
  nav(currentRoute().split('/')[0]);
}

async function searchPeople() {
  const root = $('peopleResults');
  if (!root || !sb) return;
  const seq = ++peopleSeq;
  const searching = Boolean(peopleQuery.trim());
  if ($('friendsBlock')) $('friendsBlock').hidden = searching;
  if ($('peopleHeading')) $('peopleHeading').textContent = searching ? 'Resultados' : 'Gente en ZAPS';
  // Solo letras, números, espacios, punto, guion y guion bajo: evita romper el filtro de búsqueda.
  const q = peopleQuery.trim().replace(/^@+/, '').replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 40).trim();
  $('peopleStatus').textContent = 'Buscando…';
  let req = sb.from('profiles').select('id, username, display_name, bio, avatar_url');
  req = q ? req.or(`username.ilike.*${q}*,display_name.ilike.*${q}*`).order('username').limit(30)
    : req.order('created_at', { ascending: false }).limit(12);
  const { data, error } = await req;
  if (seq !== peopleSeq || !$('peopleResults')) return;
  if (error) {
    console.error('ZAPS: error buscando personas', error);
    $('peopleStatus').textContent = 'No se ha podido buscar. Revisa tu conexión.';
    root.innerHTML = '';
    return;
  }
  $('peopleStatus').textContent = q ? `${data.length} ${data.length === 1 ? 'persona encontrada' : 'personas encontradas'}` : 'Las últimas personas en unirse';
  root.innerHTML = data.length ? data.map(personRow).join('')
    : `<div class="empty">${icon('people')}<h2>No hay nadie con ese nombre</h2><p>Comprueba cómo se escribe su usuario o pídele el enlace a su perfil.</p></div>`;
}

const publicCache = new Map();   // usuario → { profile, records, at }
let publicTab = 'collection';
let publicUser = '';

async function fetchPublicProfile(username) {
  const hit = publicCache.get(username);
  if (hit && Date.now() - hit.at < 30000) return hit;
  const { data: profileRow, error } = await sb.from('profiles').select('id, username, display_name, bio, avatar_url').eq('username', username).maybeSingle();
  if (error) throw error;
  if (!profileRow) return { profile: null, records: [] };
  const [res, count] = await Promise.all([
    sb.rpc('get_public_records', { p_user: profileRow.id }),
    sb.rpc('get_friend_count', { p_user: profileRow.id })
  ]);
  if (res.error) throw res.error;
  const out = { profile: profileRow, friendCount: count.error ? null : count.data, records: res.data.filter(r => catalogById(OLD_IDS[r.shoe_id] || r.shoe_id)), at: Date.now() };
  publicCache.set(username, out);
  return out;
}

function publicProfilePage(username) {
  if (!CLOUD || !sb) return header('Perfil') + cloudOffNotice();
  username = normUsername(username);
  if (username !== publicUser) { publicUser = username; publicTab = 'collection'; }
  const key = currentRoute();
  // Con cuenta, se refrescan también las amistades (por si te han aceptado o rechazado mientras tanto).
  Promise.all([fetchPublicProfile(username), mode === 'cloud' ? loadFriends().catch(() => {}) : null])
    .then(([res]) => {
      if (currentRoute() !== key || !$('publicProfile')) return;
      $('publicProfile').innerHTML = renderPublicProfile(res);
      if (res.profile) document.title = `${res.profile.display_name || res.profile.username} (@${res.profile.username}) · ZAPS`;
    })
    .catch(err => {
      console.error('ZAPS: error cargando perfil', err);
      if (currentRoute() !== key || !$('publicProfile')) return;
      $('publicProfile').innerHTML = `<div class="empty">${icon('people')}<h2>No se ha podido cargar el perfil</h2><p>Revisa tu conexión y vuelve a intentarlo.</p><button class="button" data-reload-profile>Reintentar</button></div>`;
    });
  return `<div class="detail-header"><button class="icon-btn" data-back="people" aria-label="Volver">${icon('back')}</button><strong>Perfil</strong><span style="width:44px"></span></div>`
    + `<div id="publicProfile">${loadingHtml('Cargando perfil…')}</div>`;
}

function publicGrid(res) {
  const name = escapeHtml(res.profile.display_name || res.profile.username);
  const list = res.records.filter(r => r.list === publicTab);
  if (!list.length) return `<p class="empty-inline">${name} aún no tiene zapatillas en su ${publicTab === 'collection' ? 'colección' : 'wishlist'}.</p>`;
  return `<div class="sneaker-grid">${list.map(r => {
    const shoe = catalogById(OLD_IDS[r.shoe_id] || r.shoe_id);
    const note = r.list === 'collection'
      ? [r.size && `Talla EU ${r.size}`, r.condition].filter(Boolean).join(' · ') || 'En su colección'
      : r.size ? `Busca la EU ${r.size}` : 'En su wishlist';
    return sneakerCard(shoe, note);
  }).join('')}</div>`;
}

function renderPublicProfile(res) {
  if (!res.profile) {
    return `<div class="empty">${icon('people')}<h2>Este perfil no existe</h2><p>Puede que haya cambiado su nombre de usuario o eliminado su cuenta.</p><button class="button" data-route="people">Buscar amigos</button></div>`;
  }
  const p = res.profile;
  const mine = mode === 'cloud' && me?.id === p.id;
  const nCol = res.records.filter(r => r.list === 'collection').length;
  const nWish = res.records.filter(r => r.list === 'wishlist').length;
  const tab = (id, label, n) => `<button class="ptab${publicTab === id ? ' active' : ''}" role="tab" id="ptab-${id}" aria-controls="publicGrid" aria-selected="${publicTab === id}" tabindex="${publicTab === id ? 0 : -1}" data-ptab="${id}">${label} <span class="ptab-count">${n}</span></button>`;
  return `<section class="profile-hero">${avatarHtml(p, 'xl')}<div class="profile-hero-text"><h1>${escapeHtml(p.display_name || p.username)}</h1>`
    + `<p class="profile-handle">@${escapeHtml(p.username)}${mine ? ' · tú' : ''}</p>${p.bio ? `<p class="profile-bio">${escapeHtml(p.bio)}</p>` : ''}`
    + `<p class="profile-counts">${res.friendCount != null ? `<span><strong>${res.friendCount}</strong> ${res.friendCount === 1 ? 'amigo' : 'amigos'}</span>` : ''}<span><strong>${nCol}</strong> en colección</span><span><strong>${nWish}</strong> en wishlist</span></p></div></section>`
    + `<div class="profile-actions">${mine ? `<button class="button" data-route="profile/edit">${icon('edit')}Editar perfil</button>` : friendActions(p)}`
    + `<button class="button secondary" data-copy-profile="${escapeHtml(p.username)}">${icon('link')}Copiar enlace al perfil</button></div>`
    + `<div class="ptabs" role="tablist" aria-label="Zapatillas de ${escapeHtml(p.display_name || p.username)}">${tab('collection', 'Colección', nCol)}${tab('wishlist', 'Wishlist', nWish)}</div>`
    + `<div id="publicGrid" role="tabpanel" aria-labelledby="ptab-${publicTab}">${publicGrid(res)}</div>`;
}

function switchPublicTab(id) {
  publicTab = id;
  const res = publicCache.get(publicUser);
  if (!res?.profile) return;
  document.querySelectorAll('.ptab').forEach(b => {
    const on = b.dataset.ptab === id;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
    b.tabIndex = on ? 0 : -1;
  });
  const grid = $('publicGrid');
  grid.setAttribute('aria-labelledby', `ptab-${id}`);
  grid.innerHTML = publicGrid(res);
}

function formPage(shoeId, recordId, forcedList) {
  const editing = recordId ? records.find(r => r.id === recordId) : null;
  if (recordId && !editing) return noResults();
  const s = catalogById(editing?.shoeId || shoeId) || CATALOG[0];
  const list = forcedList || editing?.list || 'collection';
  const back = editing?.list || 'explore';
  const title = editing ? 'Editar zapatilla' : 'Añadir zapatilla';
  const v = key => escapeHtml(editing?.[key] ?? '');
  const sel = (value) => editing?.condition === value ? 'selected' : '';
  return `<div class="detail-header"><button class="icon-btn" data-back="${back}" aria-label="Volver">${icon('back')}</button><strong>${title}</strong><span style="width:44px"></span></div>`
    + `<form id="sneakerForm" class="form-panel" novalidate><h2>${title}</h2><p class="subtitle">${editing ? 'Modifica los datos de tu zapatilla' : 'Completa los detalles de tu nueva zapatilla'}</p>`
    + `<div class="field" id="fieldShoe"><label for="shoeId">Modelo de zapatilla *</label><select id="shoeId" name="shoeId" required>${CATALOG.map(x => `<option value="${x.id}" ${x.id === s.id ? 'selected' : ''}>${escapeHtml(x.brand + ' · ' + x.model)}</option>`).join('')}</select></div>`
    + `<div class="field"><span class="field-label" id="listLabel">Añadir a *</span><div class="segment" role="radiogroup" aria-labelledby="listLabel">`
    + `<label><input type="radio" name="list" value="collection" ${list === 'collection' ? 'checked' : ''}>Mi colección</label>`
    + `<label><input type="radio" name="list" value="wishlist" ${list === 'wishlist' ? 'checked' : ''}>Wishlist</label></div></div>`
    + `<div class="form-grid"><div class="field" id="fieldSize"><label for="size" id="sizeLabel">${list === 'wishlist' ? 'Talla deseada (EU)' : 'Talla EU *'}</label><input id="size" name="size" type="number" inputmode="decimal" min="20" max="55" step="0.5" placeholder="Ej. 42" value="${v('size')}"></div>`
    + `<div class="field purchase-only" id="fieldCondition"><label for="condition">Estado *</label><select id="condition" name="condition"><option value="">Seleccionar</option><option value="Nueva" ${sel('Nueva')}>Nueva</option><option value="Usada" ${sel('Usada')}>Usada</option></select></div></div>`
    + `<div class="form-grid purchase-only"><div class="field" id="fieldPrice"><label for="price">Precio pagado (€)</label><input id="price" name="price" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Ej. 250" value="${v('price')}"></div>`
    + `<div class="field"><label for="date">Fecha de compra</label><input id="date" name="date" type="date" value="${v('date')}"></div></div>`
    + `<div class="field"><label for="notes">Notas personales</label><textarea id="notes" name="notes" maxlength="500" placeholder="Añade detalles de tu zapatilla...">${v('notes')}</textarea></div>`
    + `<div class="form-actions"><button type="button" class="button secondary" data-back="${back}">Cancelar</button><button class="button" type="submit">${editing ? 'Guardar cambios' : 'Guardar zapatilla'}</button></div></form>`;
}

/* ───────────────────────── Modales ───────────────────────── */

let modalReturnFocus = null;

function modal(html, label) {
  modalReturnFocus = document.activeElement;
  $('modalRoot').innerHTML = `<div class="modal-overlay" data-overlay><div class="modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(label)}">${html}</div></div>`;
  document.querySelector('.modal button')?.focus();
}

function closeModal() {
  if (!$('modalRoot').innerHTML) return;
  $('modalRoot').innerHTML = '';
  if (modalReturnFocus?.isConnected) modalReturnFocus.focus();
  modalReturnFocus = null;
}

function showMenu(recordId) {
  const r = records.find(x => x.id === recordId);
  if (!r) return;
  const s = catalogById(r.shoeId);
  modal(`<h2 style="color:var(--ink)">${escapeHtml(s.model)}</h2><p>¿Qué quieres hacer con este registro?</p><div class="stack">`
    + `<button class="button secondary" data-detail="${s.id}">${icon('search')}Ver ficha del modelo</button>`
    + `<button class="button secondary" data-edit="${r.id}">${icon('edit')}Editar registro</button>`
    + (r.list === 'wishlist' ? `<button class="button secondary" data-move="${r.id}">${icon('collection')}Mover a mi colección</button>` : '')
    + `<button class="button danger" data-delete="${r.id}">${icon('trash')}Eliminar registro</button><button class="button ghost" data-close>Cancelar</button></div>`,
    `Opciones de ${s.model}`);
}

function confirmDelete(id) {
  const r = records.find(x => x.id === id);
  if (!r) return;
  modal(`<h2>Eliminar registro</h2><p>¿Quieres eliminar esta zapatilla de tu ${r.list === 'wishlist' ? 'Wishlist' : 'colección'}? El modelo seguirá disponible en el catálogo de ZAPS.</p>`
    + `<div class="button-row"><button class="button secondary" data-close>Cancelar</button><button class="button danger" data-confirm-delete="${id}">Eliminar</button></div>`,
    'Eliminar registro');
}

// Mantiene el foco del teclado dentro del modal abierto.
function trapFocus(e) {
  const dialog = document.querySelector('.modal');
  if (!dialog || e.key !== 'Tab') return;
  const items = [...dialog.querySelectorAll('button, [href], input, select, textarea')].filter(el => !el.disabled);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/* ───────────────────────── Acciones ───────────────────────── */

const pendingFav = new Set();   // evita dobles clics mientras se guarda
async function toggleWish(shoeId) {
  if (pendingFav.has(shoeId)) return;
  pendingFav.add(shoeId);
  const existing = records.find(r => r.shoeId === shoeId && r.list === 'wishlist');
  const added = existing ? null : { id: uid(), shoeId, list: 'wishlist', size: '', condition: '', price: '', date: '', notes: '', createdAt: Date.now() };
  const saving = commit(existing ? records.filter(r => r.id !== existing.id) : records.concat(added),
    () => (existing ? deleteRow(existing.id) : upsertRow(added)));
  refresh();
  const ok = await saving;
  pendingFav.delete(shoeId);
  if (ok) notify(existing ? 'Zapatilla eliminada de Wishlist' : 'Zapatilla añadida a Wishlist');
  else if (mode !== 'cloud') refresh();
}

async function saveForm(form) {
  form.querySelectorAll('.field').forEach(el => {
    el.classList.remove('invalid');
    el.querySelector('small')?.remove();
    el.querySelectorAll('[aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
  });
  const data = new FormData(form);
  const list = data.get('list');
  const shoeId = data.get('shoeId');
  const size = data.get('size').trim();
  const condition = data.get('condition');
  const price = data.get('price').trim();
  let firstBad = null;
  const err = (id, msg) => {
    const el = $(id);
    if (!el) return;
    el.classList.add('invalid');
    el.insertAdjacentHTML('beforeend', `<small role="alert">${escapeHtml(msg)}</small>`);
    const input = el.querySelector('input, select');
    input?.setAttribute('aria-invalid', 'true');
    firstBad = firstBad || input;
  };

  if (!catalogById(shoeId)) err('fieldShoe', 'Selecciona un modelo válido.');
  const n = Number(size);
  const badSize = !Number.isFinite(n) || n < 20 || n > 55;
  if (list === 'collection') {
    if (!size || badSize) err('fieldSize', 'Introduce una talla EU válida (20–55).');
    if (!condition) err('fieldCondition', 'Selecciona el estado.');
  } else if (size && badSize) {
    err('fieldSize', 'Introduce una talla EU válida (20–55) o déjala vacía.');
  }
  if (price && (!Number.isFinite(Number(price)) || Number(price) < 0)) err('fieldPrice', 'Introduce un precio válido.');
  if (firstBad) {
    firstBad.focus();
    notify('Revisa los campos marcados en rojo.', 'error');
    return;
  }

  const route = currentRoute().split('/');
  const old = route[1] === 'edit' ? records.find(r => r.id === route[2]) : null;
  const duplicate = records.find(r => r.shoeId === shoeId && r.list === list && r.id !== old?.id);
  if (duplicate) return notify('Este modelo ya está en esa lista. Puedes editar su registro.', 'error');

  const inCollection = list === 'collection';
  const record = {
    id: old?.id || uid(), shoeId, list,
    size,
    condition: inCollection ? condition : '',
    price: inCollection ? price : '',
    date: inCollection ? data.get('date') : '',
    notes: data.get('notes').trim(),
    createdAt: old?.createdAt || Date.now()
  };
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  const ok = await commit(old ? records.map(r => (r.id === old.id ? record : r)) : records.concat(record), () => upsertRow(record));
  submit.disabled = false;
  if (!ok) return;
  notify(old ? 'Cambios guardados' : 'Zapatilla guardada');
  navigate(old ? 'item/' + record.id : list);
}

async function deleteRecord(id, btn) {
  const removed = records.find(r => r.id === id);
  if (!removed) return closeModal();
  btn.disabled = true;
  const ok = await commit(records.filter(r => r.id !== id), () => deleteRow(id));
  closeModal();
  if (!ok) return;
  notify('Registro eliminado');
  if (currentRoute().startsWith('item/')) {
    history.replaceState(null, '', '#' + removed.list);
    return render();
  }
  refresh();
}

function exportData() {
  const who = mode === 'cloud' ? { username: me.username, email: me.email } : activeEmail;
  const payload = { exportedAt: new Date().toISOString(), user: who, records: records.map(r => ({ ...r, model: catalogById(r.shoeId)?.model })) };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'zaps-mis-datos.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ───────────────────────── Render ───────────────────────── */

function render() {
  closeModal();
  const route = currentRoute().split('/');
  let page = route[0];
  let html;
  switch (page) {
    case 'explore': html = explore(); break;
    case 'collection':
    case 'wishlist': html = listPage(page); break;
    case 'detail': html = detail(route[1]); break;
    case 'item': html = itemPage(route[1]); break;
    case 'form': html = formPage(route[2], route[1] === 'edit' ? route[2] : null, route[3]); break;
    case 'profile': html = route[1] === 'edit' ? profileEdit() : profile(); break;
    case 'people': html = peoplePage(); break;
    case 'u': html = publicProfilePage(route[1] || ''); break;
    default: html = dashboard(); page = 'dashboard';
  }
  const item = page === 'item' ? records.find(x => x.id === route[1]) : null;
  nav(item ? item.list : page === 'item' ? 'collection' : page);
  $('app').innerHTML = `<div class="page">${html}</div>`;
  if (page === 'explore') updateCatalog();
  if (page === 'collection' || page === 'wishlist') updateList(page);
  if (page === 'form') updatePurchaseFields();
  if (page === 'people') { searchPeople(); refreshFriendsBlock(); }

  const shoe = page === 'detail' ? catalogById(route[1]) : item ? catalogById(item.shoeId) : null;
  document.title = `${shoe ? shoe.model : PAGE_TITLES[page] || 'ZAPS'} · ZAPS`;

  // Al cambiar de pantalla: arriba del todo y foco en el contenido (útil con lector de pantalla).
  const routeKey = route.join('/');
  if (routeKey !== lastRoute) {
    prevRoute = lastRoute;
    window.scrollTo(0, 0);
    if (lastRoute !== null) $('app').focus({ preventScroll: true });
  }
  lastRoute = routeKey;
}

// Vuelve a pintar la pantalla actual sin moverla (p. ej. al marcar un favorito).
function refresh() {
  const y = window.scrollY;
  const focusedFav = document.activeElement?.dataset?.fav;
  render();
  window.scrollTo(0, y);
  if (focusedFav) document.querySelector(`[data-fav="${focusedFav}"]`)?.focus({ preventScroll: true });
}

function updatePurchaseFields() {
  const label = $('sizeLabel');
  if (!label) return;
  const wishlist = document.querySelector('input[name="list"]:checked')?.value === 'wishlist';
  document.querySelectorAll('.purchase-only').forEach(el => el.classList.toggle('hidden', wishlist));
  label.textContent = wishlist ? 'Talla deseada (EU)' : 'Talla EU *';
}

/* ───────────────────────── Eventos ───────────────────────── */

document.addEventListener('click', ev => {
  const card = ev.target.closest('[data-shoe-card]');
  const saved = ev.target.closest('[data-record]');
  const btn = ev.target.closest('button');
  if (!btn && saved) {
    if (!ev.target.closest('a')) navigate('item/' + saved.dataset.record);
    return;
  }
  if (!btn && !card) {
    if (ev.target.matches('[data-overlay]')) closeModal();
    return;
  }
  if (!btn) {
    // Clic en cualquier parte de la tarjeta (el enlace del título ya navega por sí mismo).
    if (!ev.target.closest('a')) navigate('detail/' + card.dataset.shoeCard);
    return;
  }
  const d = btn.dataset;
  if (btn.hasAttribute('data-theme-toggle')) return toggleTheme();
  if (d.authGo) return setAuthMode(d.authGo);
  if (btn.hasAttribute('data-enter-guest')) return enterZapsGuest();
  if (btn.hasAttribute('data-logout')) return logout();
  if (d.leaveGuest) return leaveGuest(d.leaveGuest);
  if (btn.hasAttribute('data-retry-sync')) return enterCloud(me);
  if (btn.hasAttribute('data-import-guest')) return importGuest(btn);
  if (btn.hasAttribute('data-skip-import')) { store.set(`zaps.import.asked.${me.id}`, '1'); return closeModal(); }
  if (d.copyProfile) return copyProfileLink(d.copyProfile);
  if (btn.hasAttribute('data-delete-account')) return confirmDeleteAccount();
  if (btn.hasAttribute('data-confirm-delete-account')) return deleteAccount(btn);
  if (d.ptab) return switchPublicTab(d.ptab);
  if (btn.hasAttribute('data-need-account')) { notify('Crea una cuenta para añadir amigos'); return leaveGuest('register'); }
  if (d.friendAdd || d.friendAccept || d.friendReject || d.friendCancel || d.friendRemove || d.friendRemoveConfirm) return onFriendButton(btn, d);
  if (btn.hasAttribute('data-reload-profile')) { publicCache.delete(publicUser); return render(); }
  if (btn.hasAttribute('data-remove-avatar')) {
    pendingAvatar = null;
    removeAvatar = true;
    $('avatarPreview').innerHTML = avatarHtml({ ...me, avatar_url: null }, 'xl');
    btn.hidden = true;
    return notify('Pulsa “Guardar perfil” para quitar la foto.');
  }
  if (d.route) return navigate(d.route);
  if (d.back) return goBack(d.back);
  if (d.fav) return toggleWish(d.fav);
  if (d.add) {
    const existing = records.find(r => r.shoeId === d.add && r.list === 'collection');
    return navigate(existing ? 'form/edit/' + existing.id : 'form/add/' + d.add);
  }
  if (d.menu) return showMenu(d.menu);
  if (d.detail) return navigate('detail/' + d.detail);
  if (d.edit) return navigate('form/edit/' + d.edit);
  if (d.delete) return confirmDelete(d.delete);
  if (d.confirmDelete) return deleteRecord(d.confirmDelete, btn);
  if (d.move) {
    const r = records.find(x => x.id === d.move);
    if (!r) return;
    if (records.some(x => x.shoeId === r.shoeId && x.list === 'collection')) return notify('La zapatilla ya está en tu colección.', 'error');
    notify('Completa los datos para añadirla a tu colección');
    return navigate('form/edit/' + r.id + '/collection');
  }
  if (btn.hasAttribute('data-rarity-help')) return rarityHelp();
  if (btn.hasAttribute('data-close')) return closeModal();
  if (btn.hasAttribute('data-clear-filters')) {
    filterState = { ...filterState, q: '', brand: '', rarity: '', year: '' };
    return render();
  }
  if (d.resetList) {
    listSearch[d.resetList] = '';
    return render();
  }
  if (btn.id === 'exportData') return exportData();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
  if (e.target.classList?.contains('ptab') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    const next = e.target.dataset.ptab === 'collection' ? 'wishlist' : 'collection';
    switchPublicTab(next);
    document.querySelector(`[data-ptab="${next}"]`)?.focus();
  }
  trapFocus(e);
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'catalogSearch') { filterState.q = t.value; updateCatalog(); }
  if (t.dataset.listSearch) { listSearch[t.dataset.listSearch] = t.value; updateList(t.dataset.listSearch); }
  if (t.id === 'peopleSearch') { peopleQuery = t.value; clearTimeout(peopleTimer); peopleTimer = setTimeout(searchPeople, 250); }
  if (t.id === 'bio') $('bioCount').textContent = `${t.value.length}/160`;
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'brandFilter') { filterState.brand = t.value; updateCatalog(); }
  if (t.id === 'rarityFilter') { filterState.rarity = t.value; updateCatalog(); }
  if (t.id === 'yearFilter') { filterState.year = t.value; updateCatalog(); }
  if (t.id === 'sortFilter') { filterState.sort = t.value; updateCatalog(); }
  if (t.name === 'list') updatePurchaseFields();
  if (t.id === 'avatarInput') onAvatarChosen(t);
});

document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'authForm') handleAuth(e.target);
  if (e.target.id === 'sneakerForm') saveForm(e.target);
  if (e.target.id === 'profileForm') saveProfile(e.target);
});

// Imagen rota → prueba la alternativa; si tampoco carga, se quita y aparece "Imagen no disponible".
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.parentNode?.classList.contains('sneaker-photo')) {
    if (img.dataset.fallback) {
      img.src = img.dataset.fallback;
      delete img.dataset.fallback;
      return;
    }
    img.parentNode.classList.add('photo-unavailable');
    img.remove();
  }
}, true);

window.addEventListener('hashchange', () => { if (mode) render(); });

// Si la app está abierta en otra pestaña y cambian los datos, se sincroniza.
window.addEventListener('storage', e => {
  if (!activeEmail || mode === 'cloud' || e.key !== storageKey()) return;
  records = loadRecords();
  refresh();
});

// Con cuenta real: al volver a la pestaña, trae los cambios hechos desde otros dispositivos.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || mode !== 'cloud' || Date.now() - lastSync < 30000) return;
  const route = currentRoute();
  if (route.startsWith('form') || route.startsWith('profile/edit') || $('modalRoot').innerHTML) return;
  try { await syncFromCloud(); refresh(); } catch (err) { console.error(err); }
});

/* ───────────────────────── Arranque ───────────────────────── */

applyTheme(currentTheme());
// Si no hay elección manual, sigue los cambios del sistema en directo.
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', e => {
  const saved = store.get(THEME_KEY);
  if (saved !== 'dark' && saved !== 'light') applyTheme(e.matches ? 'dark' : 'light');
});

async function loadCatalog() {
  const res = await fetch(CATALOG_URL, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || !data.length) throw new Error('catálogo vacío');
  return data.filter(s => s && s.id && s.brand && s.model);
}

function showStartupError() {
  const local = location.protocol === 'file:';
  $('authWelcome').insertAdjacentHTML('afterbegin',
    `<p class="auth-error" role="alert">No se ha podido cargar el catálogo de zapatillas.${local
      ? ' Has abierto el archivo directamente: el navegador bloquea la lectura de catalogo.json. Pruébalo en GitHub Pages o con un servidor local (mira LEEME.txt).'
      : ' Comprueba que catalogo.json está subido junto a index.html y recarga la página.'}</p>`);
  document.querySelectorAll('.welcome-actions button').forEach(b => { b.disabled = true; });
}

// Enlaces de los correos de Supabase con error (p. ej. caducados): se explica y se limpia la dirección.
function readAuthLinkError() {
  if (!/error_description=|error_code=/.test(location.hash)) return '';
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search + '#dashboard');
  return /expired|invalid/i.test(params.get('error_code') + params.get('error_description'))
    ? 'El enlace del correo ha caducado o ya se usó. Inicia sesión o pide uno nuevo.'
    : 'No se ha podido completar el enlace del correo. Inténtalo de nuevo.';
}

(async () => {
  const linkError = readAuthLinkError();
  const recoveryLink = /type=recovery/.test(location.hash);
  const confirmLink = /type=(signup|email|invite|magiclink)/.test(location.hash);
  try {
    CATALOG = await loadCatalog();
  } catch (err) {
    console.error('ZAPS: error cargando el catálogo', err);
    showAuth();
    showStartupError();
    return;
  }
  let session = null;
  if (CLOUD) {
    try { session = await initCloud(); } catch (err) { console.error('ZAPS: no se pudo conectar con Supabase', err); }
  }
  if (session && recoveryLink) { showAuth(); setAuthMode('newpass'); return; }
  if (session) {
    if (/access_token|^#?$/.test(location.hash)) history.replaceState(null, '', '#dashboard');
    await enterCloud(session.user);
    if (confirmLink && mode === 'cloud') notify('¡Correo confirmado! Tu cuenta ya está activa.');
    return;
  }
  const saved = store.get(SESSION_KEY);
  if (saved === GUEST_ID) showApp(saved);
  else if (!CLOUD && saved && getUsers()[saved]?.hash) showApp(saved);
  else if (CLOUD && sb && currentRoute().startsWith('u/')) enterZapsGuest(true);
  else {
    showAuth();
    if (linkError) { setAuthMode('login'); setAuthError(linkError); }
  }
})();
