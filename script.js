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
const IMG_VERSION = 6;
const USERS_KEY = 'zaps.local.users.v2';
const SESSION_KEY = 'zaps.local.session.v2';
const GUEST_ID = 'invitado@zaps.demo';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-z0-9._]{3,20}$/;
const SUPABASE_JS = 'vendor/supabase.js?v=2.120.0';
const CFG = window.ZAPS_CONFIG || {};
const CLOUD = Boolean(CFG.supabaseUrl && CFG.supabaseKey);   // ¿cuentas reales activadas?
const AVATAR_PREFIX = CLOUD ? `${String(CFG.supabaseUrl).replace(/\/+$/, '')}/storage/v1/object/public/avatars/` : '';
const SUGG_PREFIX = CLOUD ? `${String(CFG.supabaseUrl).replace(/\/+$/, '')}/storage/v1/object/public/suggestions/` : '';
const QR_JS = 'vendor/qrcode.js?v=1.4.4';
// IDs antiguos del catálogo → IDs actuales (para no perder datos guardados con versiones previas).
const OLD_IDS = { 'nike-paris': 'ZAPS001', 'asics-kayano': 'ZAPS015', 'nb-2002r': 'ZAPS012', 'nike-travis': 'ZAPS007', 'salomon-xt6': 'ZAPS018', 'adidas-samba': 'ZAPS010' };

let CATALOG = [];
let BASE_CATALOG = [];   // catalogo.json
let reviewPending = 0;  // propuestas por revisar (solo revisores)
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
// "Nike · 2021" (las propuestas sin año muestran solo la marca).
const brandYear = s => escapeHtml(s.brand) + (s.year ? ` · ${s.year}` : '');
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
  folders = loadLocalFolders();
  folderFilter = '';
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
  folders = [];
  folderFilter = '';
  showShell();
  $('app').innerHTML = `<div class="page">${skeleton('Cargando tu colección…', `<span class="sk sk-title"></span><div class="stats sk-stats" aria-hidden="true">${'<span class="sk sk-stat"></span>'.repeat(4)}</div>${skeletonRows(3)}`)}</div>`;
  try {
    await syncFromCloud();
  } catch (err) {
    console.error('ZAPS: error cargando datos de la nube', err);
    $('app').innerHTML = `<div class="page">${emptyBox('profile', 'No se han podido cargar tus datos', 'Revisa tu conexión a internet y vuelve a intentarlo.', `<button class="button" data-retry-sync>Reintentar</button><button class="button ghost" data-logout>Cerrar sesión</button>`)}</div>`;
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
  notifications = []; unreadNotes = 0; notesLoadedAt = 0; notesSeenNow.clear(); friendsShoes = new Map();
  liked = []; likedLoaded = false; myFolderLikes = {}; collectionCache = null;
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
  notes: r.notes || '',
  folder_id: r.list === 'collection' && r.folderId ? r.folderId : null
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
  folderId: row.folder_id || '',
  createdAt: Date.parse(row.created_at) || Date.now()
});

async function syncFromCloud() {
  const [profileRes, recordsRes, foldersRes, adminRes] = await Promise.all([
    sb.from('profiles').select('*').eq('id', me.id).maybeSingle(),
    sb.from('records').select('*').order('created_at', { ascending: true }),
    sb.from('folders').select('id, name, created_at, color, cover_kind, cover_value').eq('user_id', me.id).order('created_at', { ascending: true }),
    sb.rpc('is_admin'),
    loadCommunityCatalog()
  ]);
  if (profileRes.error) throw profileRes.error;
  if (recordsRes.error) throw recordsRes.error;
  // Si la base de datos aún no tiene carpetas, la app sigue funcionando sin ellas.
  folders = foldersRes.error ? [] : foldersRes.data.map(folderFromRow);
  let profileRow = profileRes.data;
  if (!profileRow) {
    // Cuentas creadas antes de preparar la base de datos: se les crea el perfil ahora.
    const username = `user${me.id.replace(/-/g, '').slice(0, 8)}`;
    const created = await sb.from('profiles').insert({ id: me.id, username, display_name: username }).select().single();
    if (created.error) throw created.error;
    profileRow = created.data;
  }
  me = { ...me, ...profileRow, isAdmin: !adminRes.error && adminRes.data === true };
  if (me.isAdmin) await countPendingReviews();
  try { await loadFriends(); } catch (err) { console.error('ZAPS: error cargando amigos', err); }
  await Promise.all([loadFriendsShoes(), loadNotifications(), loadMyFolderLikes(), loadLiked()]);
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
  // Carpetas del invitado → carpetas de la cuenta (reutiliza las que ya tengan el mismo nombre).
  const guestFolders = loadLocalFolders(GUEST_ID);
  const folderMap = {};
  for (const gf of guestFolders) {
    const same = folders.find(f => f.name.toLocaleLowerCase('es') === gf.name.toLocaleLowerCase('es'));
    try { folderMap[gf.id] = (same || await createFolder(gf.name, { color: gf.color, coverKind: gf.coverKind === 'photo' ? 'icon' : gf.coverKind, coverValue: gf.coverKind === 'photo' ? 'sneaker' : gf.coverValue })).id; } catch (err) { console.error(err); }
  }
  const list = guestRecords().filter(g => !records.some(r => r.shoeId === g.shoeId && r.list === g.list))
    .map(g => ({ ...g, folderId: folderMap[g.folderId] || '' }));
  const seen = new Set();
  const rows = list.filter(g => !seen.has(g.shoeId + g.list) && seen.add(g.shoeId + g.list))
    .map(g => ({ ...toRow({ ...g, id: uid() }), created_at: new Date(g.createdAt || Date.now()).toISOString() }));
  if (rows.length) {
    const { error } = await sb.from('records').insert(rows);
    if (error) { btn.disabled = false; return notify(cloudErrorMessage(error), 'error'); }
  }
  store.remove(GUEST_KEY);
  store.remove(foldersKey(GUEST_ID));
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
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  notifications: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h1M20 14h1"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  review: '<path d="M9 4h6v3H9z"/><path d="M8 5H5v16h14V5h-3"/><path d="m8.5 14 2.5 2.5L16 11.5"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  flip: '<path d="M12 3v18"/><path d="M8 7 3 12l5 5V7ZM16 7l5 5-5 5V7Z"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M12 10v6M9 13h6"/>'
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
const PAGE_TITLES = { c: 'Colección', liked: 'Colecciones que te han gustado', notifications: 'Avisos', 404: 'Página no encontrada', propose: 'Proponer una zapatilla', review: 'Revisar propuestas', item: 'Mi zapatilla', dashboard: 'Dashboard', explore: 'Explorar', collection: 'Mi colección', wishlist: 'Wishlist', profile: 'Mi perfil', form: 'Añadir zapatilla', people: 'Buscar amigos', u: 'Perfil' };

function nav(current) {
  const active = current === 'detail' || current === 'form' || current === 'propose' ? 'explore' : current === 'u' ? 'people' : current === 'liked' || current === 'c' ? 'collection' : current;
  const attrs = route => `data-route="${route}" class="${active === route ? 'active' : ''}"${active === route ? ' aria-current="page"' : ''}`;
  const pending = pendingCount();
  const badge = route => (route === 'people' && pending
    ? `<span class="nav-badge" aria-hidden="true">${pending > 9 ? '9+' : pending}</span><span class="sr-only">, ${pending} ${pending === 1 ? 'solicitud de amistad' : 'solicitudes de amistad'}</span>`
    : route === 'notifications' && unreadNotes ? `<span class="nav-badge" aria-hidden="true">${unreadNotes > 9 ? '9+' : unreadNotes}</span><span class="sr-only">, ${unreadNotes} sin leer</span>`
    : route === 'review' && reviewPending ? `<span class="nav-badge" aria-hidden="true">${reviewPending > 9 ? '9+' : reviewPending}</span><span class="sr-only">, ${reviewPending} por revisar</span>` : '');
  const desktopItems = NAV_ITEMS.concat(mode === 'cloud' ? [['notifications', 'Avisos']] : [], mode === 'cloud' && me?.isAdmin ? [['review', 'Revisar']] : [], [['profile', 'Perfil']]);
  updateNotesUi();
  $('bottomNav').innerHTML = NAV_ITEMS.map(([route]) => `<button ${attrs(route)}><span class="nav-icon">${routeIcon(route)}${badge(route)}</span><span>${SHORT_LABELS[route]}</span></button>`).join('');
  $('desktopNav').innerHTML = desktopItems.map(([route, label]) => `<button ${attrs(route)}>${routeIcon(route)} ${label}${badge(route)}</button>`).join('');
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
  return `<div class="${cls} sneaker-photo${src ? '' : ' photo-unavailable'}" role="img" aria-label="${name}">`
    + (src ? `<img loading="${large ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer" src="${escapeHtml(src)}"${fallback} alt="">` : '')
    + `<span class="photo-fallback">${icon('shoe')}<small>Imagen no disponible</small></span></div>`;
}

function sneakerCard(shoe, stateText = null, noteText = '') {
  const owned = records.some(r => r.shoeId === shoe.id && r.list === 'collection');
  const wish = records.some(r => r.shoeId === shoe.id && r.list === 'wishlist');
  const favLabel = wish ? 'Quitar de wishlist' : 'Añadir a wishlist';
  return `<article class="sneaker-card" data-shoe-card="${shoe.id}">${sneakerImage(shoe)}`
    + `<div class="sneaker-meta"><span class="eyebrow">${brandYear(shoe)}</span>${rarityPill(shoe)}</div>`
    + `<h3><a class="card-link" href="#detail/${shoe.id}">${escapeHtml(shoe.model)}</a></h3><p>${escapeHtml(shoe.colorway)}</p>`
    + (noteText ? `<p class="card-note"><span class="sr-only">Su nota: </span>“${escapeHtml(noteText)}”</p>` : '')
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
  const note = r.notes ? `<p class="record-note"><span>“${escapeHtml(r.notes)}”</span></p>` : '';
  const folder = r.list === 'collection' && !folderFilter && folderById(r.folderId)
    ? `<span class="folder-tag">${folderCover(folderById(r.folderId), 'xxs')}${folderTitle(folderById(r.folderId))}</span>` : '';
  return `<article class="record" data-record="${escapeHtml(r.id)}">${sneakerImage(s)}<div class="record-info"><div class="eyebrow">${brandYear(s)}</div>`
    + `<div class="record-name"><a class="card-link" href="#item/${escapeHtml(r.id)}">${escapeHtml(s.model)}</a></div><p>${info}</p>${note}${folder}${r.list === 'wishlist' ? friendHasTag(r.shoeId) : ''}<span class="record-state">${r.list === 'collection' ? 'EN MI COLECCIÓN' : 'EN WISHLIST'}</span></div>`
    + `<div class="record-actions"><button class="icon-btn" data-menu="${escapeHtml(r.id)}" aria-label="Opciones de ${escapeHtml(s.model)}" aria-haspopup="dialog">${icon('more')}</button></div></article>`;
}

function emptyState(kind) {
  const isWish = kind === 'wishlist';
  return isWish
    ? emptyBox('wishlist', 'Tu Wishlist está vacía', 'Pulsa el corazón de cualquier zapatilla para guardarla aquí y tenerla siempre a mano.', `<button class="button" data-route="explore">${icon('search')}Explorar zapatillas</button>`)
    : emptyBox('collection', 'Tu colección empieza aquí', 'Añade tus primeras zapatillas y organízalas en colecciones, con tu talla, estado y notas.', `<button class="button" data-route="explore">${icon('search')}Explorar zapatillas</button>`);
}

function noResults() {
  return emptyBox('search', 'No encontramos zapatillas', 'Prueba con otro modelo o quita los filtros. ¿No está en ZAPS? Puedes proponerla.',
    `<button class="button" data-clear-filters>Limpiar filtros</button><button class="button secondary" data-route="propose">${icon('plus')}Proponer zapatilla</button>`);
}

function makeOptions(values, selected, label) {
  return `<option value="">${label}</option>` + values.map(x => `<option value="${escapeHtml(x)}" ${x === selected ? 'selected' : ''}>${escapeHtml(x)}</option>`).join('');
}

/* ───────────────────────── Colecciones dentro de "Mi colección" ───────────────────────── */
// (En la base de datos se llaman "folders".) Cada una tiene nombre, color del título y portada:
// un símbolo, una de sus zapatillas o una foto propia.

let folders = [];          // tus colecciones: { id, name, createdAt, color, coverKind, coverValue }
let folderFilter = '';     // en "Mi colección": '' = todas · 'none' = sin colección · id
const foldersKey = (email = activeEmail) => `zaps.user.${email}.folders.v1`;
const COVER_PREFIX = CLOUD ? `${String(CFG.supabaseUrl).replace(/\/+$/, '')}/storage/v1/object/public/covers/` : '';
const FOLDER_COLORS = [['blue', 'Azul'], ['red', 'Rojo'], ['green', 'Verde'], ['orange', 'Naranja'], ['purple', 'Morado'], ['pink', 'Rosa'], ['teal', 'Turquesa'], ['ink', 'Negro']];
const COVER_ICONS = {
  sneaker: ['Zapatilla', '<path d="M2 17c0-3.5 1-7.5 3-9.5h4.2c1.1 2.2 3.2 3.6 6.3 4.1l3.6.6c2.2.4 3.4 1.6 3.9 3.3V17z"/><path d="M2 20h20.5"/><path d="M9.5 10.2l1.2 2M12.3 11.3l1 1.9"/>'],
  sport: ['Sport', '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18M5.7 5.7c3.4 3.4 3.4 9.2 0 12.6M18.3 5.7c-3.4 3.4-3.4 9.2 0 12.6"/>'],
  runner: ['Runner', '<circle cx="15" cy="4.5" r="2"/><path d="M9.5 21l2.7-5.4 3 2.4v3.5"/><path d="M5.5 11.5l3-3.3 4.5.8 2 3.2 3.5 1.3"/><path d="M12.2 15.6l1.3-6.4"/>'],
  training: ['Entrenamiento', '<path d="M6.5 7v10M3.5 9.5v5M17.5 7v10M20.5 9.5v5M6.5 12h11"/>'],
  collection: ['Colección', '<rect x="3" y="13.5" width="8" height="6.5" rx="1"/><rect x="13" y="13.5" width="8" height="6.5" rx="1"/><rect x="8" y="5" width="8" height="6.5" rx="1"/>'],
  exclusive: ['Exclusiva', '<path d="M6.5 4h11l3.5 5-9 11L3 9z"/><path d="M3 9h18M9.5 4L12 9l2.5-5M12 20 9 9M12 20l3-11"/>'],
  crown: ['Joya', '<path d="M3 8l4.5 4.5L12 5l4.5 7.5L21 8l-2 11H5z"/><path d="M5 19h14"/>'],
  fire: ['Hype', '<path d="M12 21c-4 0-7-2.8-7-6.8 0-4.4 4.2-6.4 4.2-10.2 3 1.7 4.3 4 4.3 6.3 1-.8 1.8-2 2-3.6 2.8 2 4.5 4.8 4.5 7.8 0 3.8-3.4 6.5-8 6.5z"/>']
};
const coverIcon = key => `<svg viewBox="0 0 24 24" aria-hidden="true">${(COVER_ICONS[key] || COVER_ICONS.sneaker)[1]}</svg>`;
const safeColor = c => (FOLDER_COLORS.some(([k]) => k === c) ? c : 'blue');
const safeCoverUrl = url => {
  const u = String(url || '');
  if (COVER_PREFIX && u.startsWith(COVER_PREFIX)) return u;
  if (!CLOUD && /^data:image\/(webp|jpeg|png);base64,/.test(u)) return u;   // modo local: la foto va dentro del navegador
  return '';
};
const folderFromRow = f => ({ id: f.id, name: f.name, createdAt: Date.parse(f.created_at) || 0, color: safeColor(f.color), coverKind: f.cover_kind || 'icon', coverValue: f.cover_value || 'sneaker' });

// Portada: símbolo de color, una de sus zapatillas o una foto.
function folderCover(f, size = 'md') {
  const cls = `cover cover-${size} col-${safeColor(f?.color)}`;
  if (f?.coverKind === 'photo' && safeCoverUrl(f.coverValue)) return `<span class="${cls} cover-photo" aria-hidden="true"><img src="${escapeHtml(safeCoverUrl(f.coverValue))}" alt="" loading="lazy" decoding="async"></span>`;
  if (f?.coverKind === 'shoe' && catalogById(f.coverValue)) return `<span class="${cls} cover-shoe" aria-hidden="true">${sneakerImage(catalogById(f.coverValue))}</span>`;
  return `<span class="${cls} cover-icon" aria-hidden="true">${coverIcon(f?.coverKind === 'icon' ? f.coverValue : 'sneaker')}</span>`;
}
const folderTitle = (f, tag = 'span', extra = '') => `<${tag} class="folder-title col-text-${safeColor(f.color)}${extra ? ' ' + extra : ''}">${escapeHtml(f.name)}</${tag}>`;

function loadLocalFolders(email = activeEmail) {
  try {
    const list = JSON.parse(store.get(foldersKey(email)) || '[]');
    return Array.isArray(list) ? list.filter(f => f && f.id && typeof f.name === 'string')
      .map(f => ({ color: 'blue', coverKind: 'icon', coverValue: 'sneaker', ...f, color: safeColor(f.color) })) : [];
  } catch { return []; }
}
function persistFolders() {
  if (store.set(foldersKey(), JSON.stringify(folders))) return true;
  notify('El navegador no permite guardar más datos (prueba con una foto más pequeña).', 'error');
  return false;
}
const sortedFolders = () => folders.slice().sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
const folderById = id => folders.find(f => f.id === id);
const folderCount = id => records.filter(r => r.list === 'collection' && (id === 'none' ? !folderById(r.folderId) : r.folderId === id)).length;

function folderNameProblem(raw, exceptId = null) {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return 'Escribe un nombre para la colección.';
  if (name.length > 40) return 'El nombre puede tener como máximo 40 caracteres.';
  if (folders.some(f => f.id !== exceptId && f.name.toLocaleLowerCase('es') === name.toLocaleLowerCase('es'))) return 'Ya tienes una colección con ese nombre.';
  return '';
}

async function createFolder(name, extra = {}) {
  const look = { color: safeColor(extra.color), coverKind: extra.coverKind || 'icon', coverValue: extra.coverValue || 'sneaker' };
  if (mode === 'cloud') {
    const { data, error } = await sb.from('folders').insert({ user_id: me.id, name, color: look.color, cover_kind: look.coverKind, cover_value: look.coverValue })
      .select('id, name, created_at, color, cover_kind, cover_value').single();
    if (error) throw error;
    const f = folderFromRow(data);
    folders = folders.concat(f);
    return f;
  }
  const f = { id: uid(), name, createdAt: Date.now(), ...look };
  folders = folders.concat(f);
  if (!persistFolders()) { folders = folders.filter(x => x.id !== f.id); throw new Error('storage'); }
  return f;
}

async function updateFolder(id, patch) {
  if (mode === 'cloud') {
    const row = {};
    if ('name' in patch) row.name = patch.name;
    if ('color' in patch) row.color = patch.color;
    if ('coverKind' in patch) row.cover_kind = patch.coverKind;
    if ('coverValue' in patch) row.cover_value = patch.coverValue;
    const { error } = await sb.from('folders').update(row).eq('id', id);
    if (error) throw error;
  }
  const before = folders;
  folders = folders.map(f => (f.id === id ? { ...f, ...patch } : f));
  if (mode !== 'cloud' && !persistFolders()) { folders = before; throw new Error('storage'); }
}

function deleteCoverFile(url) {
  if (mode !== 'cloud' || !COVER_PREFIX || !String(url || '').startsWith(COVER_PREFIX)) return;
  const path = decodeURIComponent(url.slice(COVER_PREFIX.length).split('?')[0]);
  if (path.startsWith(me.id + '/')) sb.storage.from('covers').remove([path]).catch(() => {});
}

async function deleteFolder(id) {
  const f = folderById(id);
  if (mode === 'cloud') {
    const { error } = await sb.from('folders').delete().eq('id', id);
    if (error) throw error;   // la base de datos deja sus zapatillas "sin colección" sola
    if (f?.coverKind === 'photo') deleteCoverFile(f.coverValue);
  }
  folders = folders.filter(x => x.id !== id);
  records = records.map(r => (r.folderId === id ? { ...r, folderId: '' } : r));
  if (mode !== 'cloud') { persistFolders(); persist(); }
}

async function setRecordFolder(recordId, folderId) {
  const r = records.find(x => x.id === recordId);
  if (!r) return false;
  const updated = { ...r, folderId: folderId || '' };
  return commit(records.map(x => (x.id === recordId ? updated : x)), () => upsertRow(updated));
}

// ── Editor de colección (crear / editar): nombre, color y portada ──
let folderDraft = null;   // { color, coverKind, icon, shoe, photoBlob, photoUrl, existingPhoto }

// Foto de portada: cuadrada (600×600), como las fotos de perfil.
async function makeCoverPhoto(file) {
  const source = await openImage(file);
  const side = Math.min(source.width, source.height), size = 600;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, size, size);
  const toBlob = (type, q) => new Promise(resolve => canvas.toBlob(resolve, type, q));
  // En modo local la foto se guarda dentro del navegador: más pequeña.
  if (mode !== 'cloud') {
    const small = document.createElement('canvas');
    small.width = small.height = 320;
    small.getContext('2d').drawImage(canvas, 0, 0, 320, 320);
    return { blob: null, url: small.toDataURL('image/jpeg', 0.82) };
  }
  let blob = await toBlob('image/webp', 0.86);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.88);
  if (!blob) throw new Error('No se ha podido preparar la foto.');
  return { blob, url: URL.createObjectURL(blob) };
}

function coverShoeChoices(folderId) {
  const inFolder = folderId ? records.filter(r => r.list === 'collection' && r.folderId === folderId) : [];
  const pool = inFolder.length ? inFolder : records.filter(r => r.list === 'collection');
  return { list: pool.map(r => catalogById(r.shoeId)).filter(Boolean), fromFolder: Boolean(inFolder.length) };
}

function draftFolder() {
  const d = folderDraft;
  const name = $('folderName')?.value.trim() || 'Nueva colección';
  const value = d.coverKind === 'photo' ? (d.photoUrl || d.existingPhoto || '') : d.coverKind === 'shoe' ? d.shoe : d.icon;
  // Vista previa: la foto recién elegida aún no tiene dirección pública.
  const f = { name, color: d.color, coverKind: d.coverKind, coverValue: value };
  if (d.coverKind === 'photo' && d.photoUrl && !safeCoverUrl(d.photoUrl)) {
    return { ...f, preview: `<span class="cover cover-lg col-${d.color} cover-photo" aria-hidden="true"><img src="${escapeHtml(d.photoUrl)}" alt=""></span>` };
  }
  return f;
}
function updateFolderPreview() {
  const box = $('folderPreview');
  if (!box || !folderDraft) return;
  const f = draftFolder();
  box.innerHTML = (f.preview || folderCover(f, 'lg')) + folderTitle(f, 'span', 'folder-preview-title');
  document.querySelectorAll('[data-cover-panel]').forEach(p => { p.hidden = p.dataset.coverPanel !== folderDraft.coverKind; });
}

function folderFormModal(mode_, folder = null, assignRecord = '') {
  const editing = mode_ === 'rename' || mode_ === 'edit';
  folderDraft = {
    color: folder?.color || 'blue',
    coverKind: folder?.coverKind || 'icon',
    icon: folder?.coverKind === 'icon' ? folder.coverValue : 'sneaker',
    shoe: folder?.coverKind === 'shoe' ? folder.coverValue : '',
    photoBlob: null, photoUrl: '',
    existingPhoto: folder?.coverKind === 'photo' ? folder.coverValue : ''
  };
  const { list: shoes, fromFolder } = coverShoeChoices(folder?.id);
  if (!folderDraft.shoe && shoes[0]) folderDraft.shoe = shoes[0].id;
  const radio = (name, value, checked, inner, label) => `<label class="pick" title="${escapeHtml(label)}"><input type="radio" name="${name}" value="${escapeHtml(value)}" ${checked ? 'checked' : ''}>${inner}<span class="sr-only">${escapeHtml(label)}</span></label>`;
  modal(`<h2 class="ink">${editing ? 'Editar colección' : 'Nueva colección'}</h2>`
    + `<form id="folderForm" class="folder-editor" novalidate data-folder="${folder ? escapeHtml(folder.id) : ''}" data-assign="${escapeHtml(assignRecord)}">`
    + `<div class="folder-preview" id="folderPreview" aria-hidden="true"></div>`
    + `<div class="field" id="fieldFolderName"><label for="folderName">Nombre de la colección</label>`
    + `<input id="folderName" name="folderName" maxlength="40" autocomplete="off" placeholder="Ej. Sport, Jordan, Para el día a día…" value="${folder ? escapeHtml(folder.name) : ''}"></div>`
    + `<fieldset class="pick-group"><legend>Color del título</legend><div class="pick-row swatches">`
    + FOLDER_COLORS.map(([k, l]) => radio('folderColor', k, folderDraft.color === k, `<span class="swatch col-${k}"></span>`, l)).join('') + `</div></fieldset>`
    + `<fieldset class="pick-group"><legend>Portada</legend><div class="segment cover-kinds">`
    + [['icon', 'Símbolo'], ['shoe', 'Una zapatilla'], ['photo', 'Foto']].map(([k, l]) => `<label><input type="radio" name="coverKind" value="${k}" ${folderDraft.coverKind === k ? 'checked' : ''}>${l}</label>`).join('') + `</div>`
    + `<div data-cover-panel="icon"><div class="pick-row icons">`
    + Object.entries(COVER_ICONS).map(([k, [l]]) => radio('coverIcon', k, folderDraft.icon === k, `<span class="pick-icon col-${folderDraft.color}">${coverIcon(k)}<small aria-hidden="true">${l}</small></span>`, l)).join('') + `</div></div>`
    + `<div data-cover-panel="shoe">` + (shoes.length
      ? `<p class="small muted">${fromFolder ? 'Zapatillas de esta colección:' : 'Zapatillas de tu colección:'}</p><div class="pick-row shoes">`
        + shoes.map(s => radio('coverShoe', s.id, folderDraft.shoe === s.id, `<span class="pick-shoe">${sneakerImage(s)}</span>`, `${s.brand} ${s.model}`)).join('') + `</div>`
      : `<p class="small muted">Cuando tengas zapatillas en tu colección podrás usar una como portada.</p>`) + `</div>`
    + `<div data-cover-panel="photo"><label class="button secondary file-button">${icon('camera')}Elegir foto<input type="file" id="coverInput" accept="image/*" class="sr-only"></label>`
    + `<small class="help-text">La que quieras: se recorta en cuadrado desde el centro.</small></div></fieldset>`
    + `<div class="button-row"><button type="button" class="button secondary" data-close>Cancelar</button><button class="button" type="submit">${editing ? 'Guardar' : 'Crear colección'}</button></div></form>`,
    editing ? 'Editar colección' : 'Nueva colección');
  updateFolderPreview();
  $('folderName').focus();
}

function onFolderEditorChange(t) {
  if (!folderDraft) return;
  if (t.name === 'folderColor') {
    folderDraft.color = t.value;
    document.querySelectorAll('.pick-icon').forEach(el => { el.className = `pick-icon col-${t.value}`; });
  }
  if (t.name === 'coverKind') folderDraft.coverKind = t.value;
  if (t.name === 'coverIcon') folderDraft.icon = t.value;
  if (t.name === 'coverShoe') folderDraft.shoe = t.value;
  updateFolderPreview();
}
async function onCoverChosen(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file || !folderDraft) return;
  try {
    const { blob, url } = await makeCoverPhoto(file);
    folderDraft.photoBlob = blob;
    folderDraft.photoUrl = url;
    folderDraft.coverKind = 'photo';
    updateFolderPreview();
  } catch (err) { notify(err.message || 'No se ha podido usar esa imagen.', 'error'); }
}

async function submitFolderForm(form) {
  const field = $('fieldFolderName');
  field.classList.remove('invalid');
  field.querySelector('.field-error')?.remove();
  const name = form.elements.folderName.value.trim().replace(/\s+/g, ' ');
  const id = form.dataset.folder;
  const problem = folderNameProblem(name, id || null);
  if (problem) return fieldError('fieldFolderName', problem);
  const d = folderDraft;
  if (d.coverKind === 'photo' && !d.photoUrl && !d.existingPhoto) return notify('Elige una foto para la portada o cambia a “Símbolo”.', 'error');
  if (d.coverKind === 'shoe' && !catalogById(d.shoe)) d.coverKind = 'icon';
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  submit.classList.add('is-loading');
  let uploaded = '';
  try {
    let coverValue = d.coverKind === 'shoe' ? d.shoe : d.coverKind === 'icon' ? d.icon : d.existingPhoto;
    if (d.coverKind === 'photo' && d.photoUrl) {
      if (mode === 'cloud') {
        const path = `${me.id}/cover-${Date.now()}.${d.photoBlob.type === 'image/webp' ? 'webp' : 'jpg'}`;
        const up = await sb.storage.from('covers').upload(path, d.photoBlob, { contentType: d.photoBlob.type, cacheControl: '31536000', upsert: false });
        if (up.error) throw up.error;
        coverValue = uploaded = sb.storage.from('covers').getPublicUrl(path).data.publicUrl;
      } else {
        coverValue = d.photoUrl;
      }
    }
    const look = { color: d.color, coverKind: d.coverKind, coverValue };
    if (id) {
      const old = folderById(id);
      await updateFolder(id, { name, ...look });
      if (old?.coverKind === 'photo' && old.coverValue !== coverValue) deleteCoverFile(old.coverValue);
      closeModal();
      notify('Colección guardada');
    } else {
      const f = await createFolder(name, look);
      const assign = form.dataset.assign;
      closeModal();
      if (assign) {
        if (await setRecordFolder(assign, f.id)) notify(`Guardada en «${f.name}»`);
      } else {
        folderFilter = f.id;
        notify(`Colección «${f.name}» creada`);
      }
    }
    folderDraft = null;
    refresh();
  } catch (err) {
    console.error('ZAPS: error con la colección', err);
    if (uploaded) deleteCoverFile(uploaded);
    submit.disabled = false;
    submit.classList.remove('is-loading');
    if (err?.code === '23505') fieldError('fieldFolderName', 'Ya tienes una colección con ese nombre.');
    else if (err?.message !== 'storage') notify(cloudErrorMessage(err), 'error');
  }
}

function confirmDeleteFolder(id) {
  const f = folderById(id);
  if (!f) return;
  const n = folderCount(id);
  modal(`<h2>Eliminar colección</h2><p>¿Eliminar la colección <strong>${escapeHtml(f.name)}</strong>? `
    + (n ? `Sus ${n === 1 ? 'zapatilla seguirá' : `${n} zapatillas seguirán`} en “Mi colección”, sin colección.` : 'Está vacía.') + `</p>`
    + `<div class="button-row"><button class="button secondary" data-close>Cancelar</button><button class="button danger" data-folder-delete-confirm="${escapeHtml(id)}">Eliminar colección</button></div>`,
    'Eliminar colección');
}

async function doDeleteFolder(id, btn) {
  btn.disabled = true;
  try {
    const name = folderById(id)?.name || '';
    await deleteFolder(id);
    if (folderFilter === id) folderFilter = '';
    closeModal();
    notify(`Colección «${name}» eliminada`);
    refresh();
  } catch (err) {
    console.error(err);
    btn.disabled = false;
    notify(cloudErrorMessage(err), 'error');
  }
}

// Elegir colección para una zapatilla.
function chooseFolderModal(recordId) {
  const r = records.find(x => x.id === recordId);
  if (!r) return;
  const s = catalogById(r.shoeId);
  const current = folderById(r.folderId) ? r.folderId : '';
  const option = (f, label) => {
    const id = f?.id || '';
    return `<button class="folder-option${current === id ? ' current' : ''}" data-set-folder="${escapeHtml(id || 'none')}" data-record="${escapeHtml(recordId)}" aria-pressed="${current === id}">`
      + (f ? folderCover(f, 'xs') + folderTitle(f) : `${icon('collection')}<span>${escapeHtml(label)}</span>`)
      + (current === id ? `<span class="folder-current">${icon('check')}<span class="sr-only">(actual)</span></span>` : '') + `</button>`;
  };
  modal(`<h2 class="ink">Guardar en una colección</h2><p>${escapeHtml(s.model)}</p><div class="folder-options">`
    + option(null, 'Sin colección') + sortedFolders().map(f => option(f)).join('')
    + `<button class="folder-option new" data-folder-new="${escapeHtml(recordId)}">${icon('folderPlus')}<span>Nueva colección…</span></button>`
    + `</div><button class="button ghost" data-close>Cancelar</button>`, 'Guardar en una colección');
}

// Barra de colecciones de "Mi colección".
let myFolderLikes = {};   // id → número de "me gusta" (con cuenta)
async function loadMyFolderLikes() {
  if (mode !== 'cloud') { myFolderLikes = {}; return; }
  const { data, error } = await sb.rpc('get_folder_likes', { p_user: me.id });
  if (!error) myFolderLikes = Object.fromEntries(data.map(x => [x.folder_id, x.likes]));
}
function folderBar() {
  const total = records.filter(r => r.list === 'collection').length;
  const list = sortedFolders();
  if (folderFilter && folderFilter !== 'none' && !folderById(folderFilter)) folderFilter = '';
  const chip = (id, label, n, f) => `<button class="folder-chip${folderFilter === id ? ' active' : ''}" data-folder-filter="${escapeHtml(id || 'all')}" aria-pressed="${folderFilter === id}">`
    + `${f ? folderCover(f, 'xs') : ''}<span class="folder-chip-name${f ? ` col-text-${safeColor(f.color)}` : ''}">${escapeHtml(label)}</span><span class="folder-chip-count">${n}</span></button>`;
  let html = `<div class="folder-bar" role="group" aria-label="Colecciones dentro de Mi colección">`
    + chip('', 'Todas', total)
    + list.map(f => chip(f.id, f.name, folderCount(f.id), f)).join('')
    + (list.length && folderCount('none') ? chip('none', 'Sin colección', folderCount('none')) : '')
    + `<button class="folder-chip add" data-folder-new>${icon('folderPlus')}<span>Nueva colección</span></button></div>`;
  const f = folderById(folderFilter);
  if (f) {
    const likes = myFolderLikes[f.id] || 0;
    html += `<div class="folder-head">${folderCover(f, 'lg')}<div class="folder-head-text">${folderTitle(f, 'h2')}`
      + `<p class="small muted">${folderCount(f.id)} ${folderCount(f.id) === 1 ? 'zapatilla' : 'zapatillas'}${mode === 'cloud' ? ` · <a href="#c/${escapeHtml(f.id)}">${icon('heart')}${likes} ${likes === 1 ? 'me gusta' : 'me gusta'}</a>` : ''}</p></div>`
      + `<div class="folder-head-actions"><button class="button secondary small" data-folder-rename="${escapeHtml(f.id)}">${icon('edit')}Editar colección</button>`
      + `<button class="button ghost small danger-text" data-folder-delete="${escapeHtml(f.id)}">${icon('trash')}Eliminar</button></div></div>`;
  }
  return html;
}

/* ───────────────────────── Ilustraciones, carga y 404 ───────────────────────── */

// Dibujos propios (una zapatilla genérica con la punta a la derecha) para pantallas vacías, errores y 404.
const ART_SHOE = '<path class="art-fill" d="M24 76c0-17 3-31 10-40h15c4 9 14 15 28 17l29 6c18 3 32 8 37 16v5H24z"/>'
  + '<path class="art-line" d="M60 45l6 10M70 48l5 9M80 51l4 8M34 37c0 11 3 23 11 31"/>'
  + '<path class="art-sole" d="M19 80h128a4 4 0 0 1 4 4v1a7 7 0 0 1-7 7H26a7 7 0 0 1-7-7v-5z"/>';
const ART_EXTRA = {
  collection: '<path class="art-accent" d="M134 22v12M128 28h12M118 8v7M114.5 11.5h7M150 44v6M147 47h6"/>',
  wishlist: '<path class="art-heart" d="M140 40s-15-8.5-15-18a8 8 0 0 1 15-4 8 8 0 0 1 15 4c0 9.5-15 18-15 18z"/>',
  folder: '<path class="art-back" d="M8 30a6 6 0 0 1 6-6h28l8 8h84a6 6 0 0 1 6 6v52H8z"/>',
  search: '<circle class="art-glass" cx="128" cy="30" r="16"/><path class="art-line" d="m140 42 12 12"/>',
  friends: '<circle class="art-back" cx="126" cy="22" r="10"/><path class="art-back" d="M108 50a18 18 0 0 1 36 0z"/><circle class="art-accent-fill" cx="148" cy="30" r="7"/>',
  notfound: '<path class="art-bubble" d="M112 6h40a8 8 0 0 1 8 8v20a8 8 0 0 1-8 8h-24l-10 9v-9h-6a8 8 0 0 1-8-8V14a8 8 0 0 1 8-8z"/><text class="art-q" x="132" y="33" text-anchor="middle">?</text>',
  propose: '<circle class="art-accent-fill" cx="140" cy="26" r="15"/><path class="art-plus" d="M140 18v16M132 26h16"/>',
  profile: '<circle class="art-back" cx="132" cy="20" r="11"/><path class="art-back" d="M112 50a20 20 0 0 1 40 0z"/>',
  bell: '<path class="art-back" d="M124 40V27a14 14 0 0 1 28 0v13l5 6h-38z"/><path class="art-line" d="M133 50a5 5 0 0 0 10 0"/><circle class="art-accent-fill" cx="153" cy="14" r="6"/>',
  review: '<rect class="art-back" x="116" y="6" width="34" height="42" rx="5"/><path class="art-check" d="m124 28 6 6 12-13"/>'
};
// Fondo de carpeta detrás de la zapatilla; el resto, delante.
const art = kind => `<svg class="art art-${kind}" viewBox="0 0 168 100" aria-hidden="true" focusable="false">`
  + (kind === 'folder' || kind === 'friends' || kind === 'profile' ? (ART_EXTRA[kind] || '') + ART_SHOE : ART_SHOE + (ART_EXTRA[kind] || '')) + '</svg>';

// Pantalla vacía con dibujo, texto y botón.
const emptyBox = (kind, title, text, actions = '', headingTag = 'h2') =>
  `<div class="empty">${art(kind)}<${headingTag}>${title}</${headingTag}>${text ? `<p>${text}</p>` : ''}${actions ? `<div class="empty-actions">${actions}</div>` : ''}</div>`;

// Esqueletos mientras carga (en lugar de huecos en blanco).
const skLine = (w = '100%', h = 12) => `<span class="sk sk-line" style="width:${w};height:${h}px"></span>`;
const skeletonCards = (n = 4) => `<div class="sneaker-grid sk-grid" aria-hidden="true">${Array.from({ length: n }, () =>
  `<div class="sk-card"><span class="sk sk-photo"></span>${skLine('45%', 10)}${skLine('80%', 14)}${skLine('60%', 10)}</div>`).join('')}</div>`;
const skeletonRows = (n = 3) => `<div class="sk-rows" aria-hidden="true">${Array.from({ length: n }, () =>
  `<div class="sk-row"><span class="sk sk-circle"></span><span class="sk-row-text">${skLine('55%', 13)}${skLine('35%', 10)}</span><span class="sk sk-thumb"></span></div>`).join('')}</div>`;
const skeleton = (text, body) => `<div class="sk-wrap" role="status"><span class="sr-only">${escapeHtml(text)}</span>${body}</div>`;
const profileSkeleton = () => skeleton('Cargando perfil…', `<div class="profile-hero sk-hero" aria-hidden="true"><span class="sk sk-avatar"></span><span class="sk-row-text">${skLine('40%', 20)}${skLine('25%', 12)}${skLine('70%', 12)}</span></div>${skeletonCards(4)}`);

const NOT_FOUND = {
  page: ['Esta página no existe', 'Puede que el enlace esté mal escrito o que la página ya no esté. Vuelve al inicio o sigue explorando.'],
  shoe: ['Esta zapatilla no está en el catálogo', 'Puede que el enlace esté mal o que el modelo se haya retirado. Busca otras en Explorar.'],
  record: ['No encontramos ese registro', 'Puede que lo hayas eliminado o que el enlace sea de otra cuenta.']
};
function notFoundPage(kind = 'page') {
  const [title, text] = NOT_FOUND[kind] || NOT_FOUND.page;
  return `<section class="not-found" aria-labelledby="nfTitle">${art('notfound')}<p class="nf-code" aria-hidden="true">404</p>`
    + `<h1 id="nfTitle">${title}</h1><p>${text}</p><div class="empty-actions">`
    + `<button class="button" data-route="dashboard">${icon('dashboard')}Ir al inicio</button><button class="button secondary" data-route="explore">${icon('search')}Explorar zapatillas</button></div></section>`;
}

// "hace 5 minutos", "ayer"…
function timeAgo(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const sec = (Date.now() - t) / 1000;
  if (sec < 60) return 'ahora mismo';
  const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });
  const steps = [[60, 'minute'], [24, 'hour'], [7, 'day'], [4.35, 'week'], [12, 'month'], [Infinity, 'year']];
  let v = sec / 60;
  for (const [size, unit] of steps) {
    if (Math.abs(v) < size) return rtf.format(-Math.round(v), unit);
    v /= size;
  }
  return '';
}

/* ───────────────────────── Catálogo de la comunidad ───────────────────────── */
// Las zapatillas propuestas y aprobadas se suman al catálogo de todos (su id empieza por "C-").

const safeSuggUrl = url => (url && SUGG_PREFIX && String(url).startsWith(SUGG_PREFIX) ? url : '');
const suggToShoe = s => ({
  id: 'C-' + s.id, brand: s.brand.trim(), model: s.model.trim(), year: s.year || '', colorway: s.colorway || '',
  category: s.category || 'Lifestyle', rarity: s.rarity || 'Media', limited: Boolean(s.limited),
  description: s.description || 'Zapatilla propuesta por la comunidad de ZAPS.', sku: s.sku || '—',
  imageUrl: safeSuggUrl(s.image_url), imageLocal: '', community: true
});
async function loadCommunityCatalog() {
  if (!sb) return;
  try {
    const { data, error } = await sb.from('sneaker_suggestions')
      .select('id, brand, model, year, colorway, sku, category, image_url, rarity, limited, description')
      .eq('status', 'approved').order('created_at', { ascending: true });
    if (error) throw error;
    CATALOG = BASE_CATALOG.concat(data.map(suggToShoe));
  } catch (err) {
    console.warn('ZAPS: no se han podido cargar las zapatillas de la comunidad', err);
  }
}

/* ───────────────────────── Novedades de tus amigos ───────────────────────── */

let feedCache = null;
function feedSection() {
  if (mode !== 'cloud') return '';
  setTimeout(loadFeed, 0);
  return `<section class="feed" aria-labelledby="feedTitle"><h2 class="section-title" id="feedTitle">Novedades de tus amigos</h2>`
    + `<div id="feedList">${feedCache ? feedHtml(feedCache) : skeleton('Cargando novedades…', skeletonRows(3))}</div></section>`;
}
async function loadFeed() {
  const { data, error } = await sb.rpc('get_friends_feed', { p_limit: 12 });
  if (!$('feedList')) return;
  if (error) {
    console.error('ZAPS: error cargando novedades', error);
    if (!feedCache) $('feedList').innerHTML = `<p class="empty-inline">No se han podido cargar las novedades. Prueba a recargar.</p>`;
    return;
  }
  feedCache = data;
  $('feedList').innerHTML = feedHtml(data);
}
function feedHtml(rows) {
  const items = rows.map(r => ({ ...r, shoe: catalogById(OLD_IDS[r.shoe_id] || r.shoe_id) })).filter(r => r.shoe).slice(0, 8);
  if (!items.length) {
    const has = friendsOf('friends').length;
    return `<div class="feed-empty">${art('friends')}<div><p class="feed-empty-title">${has ? 'Tus amigos aún no han guardado zapatillas' : 'Aquí verás lo que guardan tus amigos'}</p>`
      + `<p class="small muted">${has ? 'Cuando añadan algo a su colección o wishlist, aparecerá aquí.' : 'Busca a tus amigos por su usuario y envíales una solicitud.'}</p>`
      + (has ? '' : `<button class="button small" data-route="people">${icon('userPlus')}Buscar amigos</button>`) + `</div></div>`;
  }
  return `<ul class="feed-list">${items.map(r => {
    const name = escapeHtml(r.display_name || r.username);
    const user = `#u/${encodeURIComponent(r.username)}`;
    return `<li class="feed-item"><a class="feed-avatar" href="${user}" aria-label="Perfil de ${name}">${avatarHtml(r, 'md')}</a>`
      + `<div class="feed-text"><p><a class="feed-name" href="${user}">${name}</a> ${r.list === 'collection' ? 'ha añadido a su colección' : 'ha guardado en su wishlist'}</p>`
      + `<a class="feed-shoe" href="#detail/${escapeHtml(r.shoe.id)}">${escapeHtml(r.shoe.brand)} ${escapeHtml(r.shoe.model)}</a>`
      + `<time class="feed-time" datetime="${escapeHtml(r.created_at)}">${timeAgo(r.created_at)}</time></div>`
      + `<a class="feed-thumb" href="#detail/${escapeHtml(r.shoe.id)}" tabindex="-1" aria-hidden="true">${sneakerImage(r.shoe)}</a></li>`;
  }).join('')}</ul>`;
}

/* ───────────────────────── Compartir perfil ───────────────────────── */

async function qrModules(text) {
  if (!window.qrcode) await loadScript(QR_JS);
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return { n, dark: (r, c) => qr.isDark(r, c) };
}
function qrSvg({ n, dark }) {
  const q = 4, size = n + q * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (dark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  return `<svg class="qr-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Código QR del enlace al perfil" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#101010"/></svg>`;
}
let shareQr = null;
async function shareProfile(username) {
  const link = profileLink(username);
  const mine = mode === 'cloud' && me?.username === username;
  modal(`<h2 class="ink">${mine ? 'Comparte tu perfil' : 'Compartir perfil'}</h2><p>${mine ? 'Que tus amigos escaneen el código o envíales el enlace.' : `Enlace al perfil de @${escapeHtml(username)}.`}</p>`
    + `<div class="qr-box" id="qrBox">${skeleton('Creando código QR…', '<span class="sk sk-qr"></span>')}</div>`
    + `<label class="field-label" for="shareLink">Enlace</label><div class="copy-row"><input class="copy-input" id="shareLink" readonly value="${escapeHtml(link)}">`
    + `<button class="button secondary small" data-copy-link>${icon('link')}Copiar</button></div>`
    + `<div class="share-actions">${navigator.share ? `<button class="button" data-native-share="${escapeHtml(username)}">${icon('share')}Compartir…</button>` : ''}`
    + `<button class="button secondary" data-download-qr="${escapeHtml(username)}" disabled>${icon('download')}Descargar QR</button>`
    + `<button class="button ghost" data-close>Cerrar</button></div>`, 'Compartir perfil');
  try {
    shareQr = await qrModules(link);
    if ($('qrBox')) $('qrBox').innerHTML = qrSvg(shareQr);
    document.querySelector('[data-download-qr]')?.removeAttribute('disabled');
  } catch (err) {
    console.error('ZAPS: error creando el QR', err);
    if ($('qrBox')) $('qrBox').innerHTML = `<p class="small muted">No se ha podido crear el código QR, pero puedes copiar el enlace.</p>`;
  }
}
async function copyShareLink() {
  const input = $('shareLink');
  if (!input) return;
  try { await navigator.clipboard.writeText(input.value); notify('Enlace copiado'); }
  catch { input.select(); notify('Selecciónalo y cópialo (Ctrl+C)'); }
}
async function nativeShare(username) {
  try { await navigator.share({ title: `@${username} en ZAPS`, text: `Mira la colección de zapatillas de @${username} en ZAPS`, url: profileLink(username) }); }
  catch (err) { if (err?.name !== 'AbortError') notify('No se ha podido abrir el menú de compartir.', 'error'); }
}
function downloadQr(username) {
  if (!shareQr) return;
  const q = 4, scale = 12, size = (shareQr.n + q * 2) * scale;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#101010';
  for (let r = 0; r < shareQr.n; r++) for (let c = 0; c < shareQr.n; c++) if (shareQr.dark(r, c)) ctx.fillRect((c + q) * scale, (r + q) * scale, scale, scale);
  canvas.toBlob(blob => {
    if (!blob) return notify('No se ha podido crear la imagen.', 'error');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `zaps-${username}-qr.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');
}

/* ───────────────────────── Proponer una zapatilla ───────────────────────── */

let proposalSource = null;   // imagen elegida (ya cargada)
let proposalFlip = false;
let proposalBlob = null;     // foto preparada: 900×720, fondo blanco
const norm = t => String(t || '').toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

async function openImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('Ese archivo no es una imagen.');
  if (file.size > 20 * 1024 * 1024) throw new Error('La imagen es demasiado grande (máximo 20 MB).');
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('No se ha podido abrir esa imagen. Prueba con una JPG o PNG.'));
      img.src = URL.createObjectURL(file);
    });
  }
}
// Igual que las fotos del catálogo: 900×720, fondo blanco, zapatilla centrada (y volteada si hace falta).
async function makeSneakerPhoto(source, flip) {
  const W = 900, H = 720;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  const k = Math.min((W * 0.87) / source.width, (H * 0.89) / source.height);
  const w = source.width * k, h = source.height * k;
  ctx.imageSmoothingQuality = 'high';
  ctx.save();
  if (flip) { ctx.translate(W, 0); ctx.scale(-1, 1); }
  ctx.drawImage(source, (W - w) / 2, (H - h) / 2, w, h);
  ctx.restore();
  const toBlob = (type, q) => new Promise(resolve => canvas.toBlob(resolve, type, q));
  let blob = await toBlob('image/webp', 0.88);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.9);
  if (!blob) throw new Error('No se ha podido preparar la foto.');
  return blob;
}
async function refreshProposalPhoto() {
  const box = $('proposalPhoto');
  if (!box) return;
  if (!proposalSource) {
    proposalBlob = null;
    box.innerHTML = `<div class="photo-drop">${icon('camera')}<span>Sin foto</span></div>`;
    document.querySelectorAll('[data-photo-only]').forEach(b => { b.hidden = true; });
    return;
  }
  proposalBlob = await makeSneakerPhoto(proposalSource, proposalFlip);
  box.innerHTML = `<div class="placeholder sneaker-photo proposal-preview is-loaded"><img src="${URL.createObjectURL(proposalBlob)}" alt="Vista previa de la foto${proposalFlip ? ' (volteada)' : ''}"></div>`;
  document.querySelectorAll('[data-photo-only]').forEach(b => { b.hidden = false; });
}
async function onProposalPhoto(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    proposalSource = await openImage(file);
    proposalFlip = false;
    await refreshProposalPhoto();
    notify('Foto lista. Si la punta mira a la izquierda, pulsa “Voltear”.');
  } catch (err) { notify(err.message || 'No se ha podido usar esa imagen.', 'error'); }
}

function proposePage() {
  const top = `<div class="detail-header"><button class="icon-btn" data-back="explore" aria-label="Volver">${icon('back')}</button><strong>Proponer zapatilla</strong><span style="width:44px"></span></div>`;
  if (!CLOUD || !sb) return top + emptyBox('propose', 'Disponible con cuentas reales', 'Para proponer zapatillas hay que activar las cuentas de ZAPS (Supabase).');
  if (mode !== 'cloud') {
    return top + emptyBox('propose', 'Crea una cuenta para proponer zapatillas', '¿Falta un modelo en el catálogo? Con una cuenta puedes proponerlo y, cuando se revise, lo verá todo el mundo.',
      `<button class="button" data-leave-guest="register">Crear una cuenta</button><button class="button secondary" data-leave-guest="login">Ya tengo cuenta</button>`);
  }
  proposalSource = null; proposalFlip = false; proposalBlob = null;
  const brands = [...new Set(CATALOG.map(s => s.brand))].sort((a, b) => a.localeCompare(b, 'es'));
  const cats = [...new Set(CATALOG.map(s => s.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const f = (id, label, attrs, hint = '') => `<div class="field" id="field-${id}"><label for="${id}">${label}</label><input id="${id}" name="${id}" ${attrs}${hint ? ` aria-describedby="${id}Hint"` : ''}>${hint ? `<small class="help-text" id="${id}Hint">${hint}</small>` : ''}</div>`;
  setTimeout(loadMyProposals, 0);
  return top + `<form id="proposeForm" class="form-panel" novalidate><h2>Proponer una zapatilla</h2>`
    + `<p class="subtitle">¿Falta un modelo? Propónlo y, cuando se revise, aparecerá en el catálogo de todos.</p>`
    + `<p class="info-note">${icon('search')}<span>Antes de nada, <a href="#explore">búscala en Explorar</a> por si ya está.</span></p>`
    + `<div class="form-grid">${f('pBrand', 'Marca *', 'maxlength="40" autocomplete="off" list="brandList" placeholder="Ej. Nike"')}${f('pModel', 'Modelo *', 'maxlength="80" autocomplete="off" placeholder="Ej. Air Max 90 Infrared"')}</div>`
    + `<datalist id="brandList">${brands.map(b => `<option value="${escapeHtml(b)}">`).join('')}</datalist>`
    + `<div class="form-grid">${f('pYear', 'Año de lanzamiento *', `type="number" inputmode="numeric" min="1900" max="${new Date().getFullYear() + 1}" placeholder="Ej. 1990"`, 'Si no lo sabes seguro, pon el aproximado.')}`
    + f('pColorway', 'Colores', 'maxlength="80" autocomplete="off" placeholder="Ej. White / Infrared"') + `</div>`
    + `<div class="form-grid">${f('pSku', 'Código (SKU)', 'maxlength="30" autocomplete="off" placeholder="Ej. CT1685-100"', 'Viene en la etiqueta de la caja o de la lengüeta.')}`
    + f('pCategory', 'Categoría', 'maxlength="30" autocomplete="off" list="catList" placeholder="Ej. Running"') + `</div>`
    + `<datalist id="catList">${cats.map(c => `<option value="${escapeHtml(c)}">`).join('')}</datalist>`
    + `<div class="field"><span class="field-label" id="photoLabel">Foto (opcional)</span><div class="proposal-photo-row" role="group" aria-labelledby="photoLabel"><div id="proposalPhoto"><div class="photo-drop">${icon('camera')}<span>Sin foto</span></div></div>`
    + `<div class="avatar-edit-actions"><label class="button secondary file-button">${icon('camera')}Elegir foto<input type="file" id="proposalInput" accept="image/*" class="sr-only"></label>`
    + `<button type="button" class="button secondary" data-flip-photo data-photo-only hidden>${icon('flip')}Voltear</button><button type="button" class="button ghost" data-remove-photo data-photo-only hidden>Quitar foto</button>`
    + `<small class="help-text">De lado, con la punta mirando a la derecha y, si puede ser, con fondo blanco.</small></div></div></div>`
    + `<div class="field" id="field-pComment"><label for="pComment">Comentario para quien la revise</label><textarea id="pComment" name="pComment" maxlength="300" placeholder="Ej. Salió en una tirada limitada para…"></textarea></div>`
    + `<div class="form-actions"><button type="button" class="button secondary" data-back="explore">Cancelar</button><button class="button" type="submit">${icon('plus')}Enviar propuesta</button></div></form>`
    + `<h2 class="section-title">Mis propuestas</h2><div id="myProposals">${skeleton('Cargando tus propuestas…', skeletonRows(2))}</div>`;
}

const SUGG_STATUS = { pending: ['Pendiente de revisión', 'pending'], approved: ['Aprobada', 'approved'], rejected: ['No aprobada', 'rejected'] };
async function loadMyProposals() {
  const { data, error } = await sb.from('sneaker_suggestions').select('id, brand, model, year, status, review_note, image_url, created_at')
    .eq('user_id', me.id).order('created_at', { ascending: false });
  const root = $('myProposals');
  if (!root) return;
  if (error) { root.innerHTML = `<p class="empty-inline">No se han podido cargar tus propuestas.</p>`; return; }
  if (!data.length) { root.innerHTML = `<p class="empty-inline">Aún no has propuesto ninguna zapatilla.</p>`; return; }
  root.innerHTML = `<ul class="proposal-list">${data.map(s => {
    const [label, cls] = SUGG_STATUS[s.status] || SUGG_STATUS.pending;
    const shoe = { brand: s.brand, model: s.model, imageUrl: safeSuggUrl(s.image_url) };
    return `<li class="proposal-item">${sneakerImage(shoe)}<div class="proposal-text"><span class="eyebrow">${escapeHtml(s.brand)}${s.year ? ` · ${s.year}` : ''}</span><strong>${escapeHtml(s.model)}</strong>`
      + `<span class="status-pill ${cls}">${label}</span>${s.status === 'rejected' && s.review_note ? `<span class="small muted">Motivo: ${escapeHtml(s.review_note)}</span>` : ''}`
      + `<span class="small muted">Enviada ${timeAgo(s.created_at)}</span></div><div class="proposal-actions">`
      + (s.status === 'approved' ? `<button class="button secondary small" data-detail="C-${escapeHtml(s.id)}">Ver ficha</button>` : '')
      + (s.status === 'pending' ? `<button class="button ghost small danger-text" data-withdraw="${escapeHtml(s.id)}">Retirar</button>` : '')
      + `</div></li>`;
  }).join('')}</ul>`;
}

function proposalPath(url) {
  const safe = safeSuggUrl(url);
  return safe ? decodeURIComponent(safe.slice(SUGG_PREFIX.length).split('?')[0]) : '';
}
async function submitProposal(form) {
  form.querySelectorAll('.field').forEach(el => {
    el.classList.remove('invalid');
    el.querySelector('.field-error')?.remove();
    el.querySelectorAll('[aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
  });
  const v = name => form.elements[name].value.trim().replace(/\s+/g, ' ');
  const brand = v('pBrand'), model = v('pModel'), yearRaw = v('pYear');
  const year = Number(yearRaw);
  const maxYear = new Date().getFullYear() + 1;
  if (!brand) return fieldError('field-pBrand', 'Escribe la marca.');
  if (!model) return fieldError('field-pModel', 'Escribe el modelo.');
  if (!yearRaw || !Number.isInteger(year) || year < 1900 || year > maxYear) return fieldError('field-pYear', `Escribe un año entre 1900 y ${maxYear}.`);
  const dup = CATALOG.find(s => norm(s.brand) === norm(brand) && norm(s.model) === norm(model));
  if (dup) {
    fieldError('field-pModel', 'Esta zapatilla ya está en el catálogo.');
    return modal(`<h2 class="ink">Ya está en el catálogo</h2><p><strong>${escapeHtml(dup.brand)} ${escapeHtml(dup.model)}</strong> ya existe en ZAPS.</p><div class="button-row"><button class="button secondary" data-close>Seguir editando</button><button class="button" data-detail="${escapeHtml(dup.id)}">Ver ficha</button></div>`, 'Ya está en el catálogo');
  }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  submit.classList.add('is-loading');
  let path = '';
  try {
    let image_url = null;
    if (proposalBlob) {
      path = `${me.id}/${Date.now()}.${proposalBlob.type === 'image/webp' ? 'webp' : 'jpg'}`;
      const up = await sb.storage.from('suggestions').upload(path, proposalBlob, { contentType: proposalBlob.type, cacheControl: '31536000', upsert: false });
      if (up.error) throw up.error;
      image_url = sb.storage.from('suggestions').getPublicUrl(path).data.publicUrl;
    }
    const row = { brand, model, year, colorway: v('pColorway'), sku: v('pSku'), category: v('pCategory'), comment: form.elements.pComment.value.trim(), image_url };
    const { error } = await sb.from('sneaker_suggestions').insert(row);
    if (error) throw error;
    notify('¡Gracias! Tu propuesta está pendiente de revisión.');
    render();
  } catch (err) {
    console.error('ZAPS: error enviando la propuesta', err);
    if (path) sb.storage.from('suggestions').remove([path]).catch(() => {});
    submit.disabled = false;
    submit.classList.remove('is-loading');
    notify(err?.code === '42501' ? 'Tienes 10 propuestas pendientes. Espera a que se revisen para enviar más.'
      : err?.statusCode === '413' || /size|large/i.test(err?.message) ? 'La foto pesa demasiado.' : cloudErrorMessage(err), 'error');
  }
}
async function withdrawProposal(id, btn) {
  btn.disabled = true;
  const { data } = await sb.from('sneaker_suggestions').select('image_url').eq('id', id).maybeSingle();
  const { error } = await sb.from('sneaker_suggestions').delete().eq('id', id);
  if (error) { btn.disabled = false; return notify(cloudErrorMessage(error), 'error'); }
  const path = proposalPath(data?.image_url);
  if (path) sb.storage.from('suggestions').remove([path]).catch(() => {});
  notify('Propuesta retirada');
  loadMyProposals();
}

/* ───────────────────────── Revisar propuestas (solo revisores) ───────────────────────── */

let reviewTab = 'pending';
async function countPendingReviews() {
  const { data, error } = await sb.from('sneaker_suggestions').select('id').eq('status', 'pending');
  reviewPending = error ? 0 : data.length;
}
function reviewPage() {
  if (mode !== 'cloud' || !me?.isAdmin) return notFoundPage();
  setTimeout(loadReview, 0);
  const tab = (id, label) => `<button class="ptab${reviewTab === id ? ' active' : ''}" role="tab" id="rtab-${id}" aria-controls="reviewList" aria-selected="${reviewTab === id}" tabindex="${reviewTab === id ? 0 : -1}" data-rtab="${id}">${label}${id === 'pending' && reviewPending ? ` <span class="ptab-count">${reviewPending}</span>` : ''}</button>`;
  return header('Revisar propuestas', 'Aprueba las zapatillas que propone la gente: al aprobarlas aparecen en el catálogo de todos.')
    + `<div class="ptabs" role="tablist" aria-label="Propuestas">${tab('pending', 'Pendientes')}${tab('approved', 'Aprobadas')}${tab('rejected', 'Rechazadas')}</div>`
    + `<datalist id="reviewCats">${[...new Set(CATALOG.map(c => c.category).filter(Boolean))].map(c => `<option value="${escapeHtml(c)}">`).join('')}</datalist>`
    + `<div id="reviewList" role="tabpanel" aria-labelledby="rtab-${reviewTab}">${skeleton('Cargando propuestas…', skeletonRows(3))}</div>`;
}
async function loadReview() {
  const { data, error } = await sb.from('sneaker_suggestions').select('*').eq('status', reviewTab).order('created_at', { ascending: reviewTab === 'pending' });
  const root = $('reviewList');
  if (!root) return;
  if (error) { root.innerHTML = emptyBox('review', 'No se han podido cargar', 'Revisa tu conexión y vuelve a intentarlo.'); return; }
  if (reviewTab === 'pending') {
    reviewPending = data.length;
    nav('review');
    const t = document.querySelector('[data-rtab="pending"]');
    if (t) t.innerHTML = `Pendientes${reviewPending ? ` <span class="ptab-count">${reviewPending}</span>` : ''}`;
  }
  if (!data.length) {
    root.innerHTML = emptyBox('review', reviewTab === 'pending' ? '¡Todo revisado!' : 'No hay ninguna', reviewTab === 'pending' ? 'Cuando alguien proponga una zapatilla, aparecerá aquí.' : '');
    return;
  }
  const ids = [...new Set(data.map(s => s.user_id))];
  const people = await sb.from('profiles').select('id, username, display_name').in('id', ids);
  const byId = Object.fromEntries((people.data || []).map(p => [p.id, p]));
  root.innerHTML = data.map(s => reviewCard(s, byId[s.user_id])).join('');
}
function reviewCard(s, author) {
  const id = escapeHtml(s.id);
  const input = (name, label, value, attrs = '') => `<div class="field"><label for="${name}-${id}">${label}</label><input id="${name}-${id}" name="${name}" value="${escapeHtml(value ?? '')}" ${attrs}></div>`;
  const dup = BASE_CATALOG.concat(CATALOG.filter(c => c.id !== 'C-' + s.id))
    .find(c => norm(c.brand) === norm(s.brand) && (norm(c.model) === norm(s.model) || (s.sku && norm(c.sku) === norm(s.sku))));
  const actions = s.status === 'pending'
    ? `<button type="button" class="button secondary" data-review-action="reject">Rechazar</button><button type="button" class="button" data-review-action="approve">${icon('check')}Aprobar y publicar</button>`
    : s.status === 'approved'
      ? `<button type="button" class="button ghost danger-text" data-review-action="unpublish">Retirar del catálogo</button><button type="button" class="button" data-review-action="save">Guardar cambios</button>`
      : `<button type="button" class="button ghost danger-text" data-review-action="delete">${icon('trash')}Eliminar</button><button type="button" class="button" data-review-action="approve">${icon('check')}Aprobar y publicar</button>`;
  return `<form class="review-card" data-review="${id}" novalidate><div class="review-head">${sneakerImage({ brand: s.brand, model: s.model, imageUrl: safeSuggUrl(s.image_url) })}`
    + `<div class="review-meta"><strong>${escapeHtml(s.brand)} ${escapeHtml(s.model)}</strong><span class="small muted">Propuesta por ${author ? `<a href="#u/${encodeURIComponent(author.username)}">@${escapeHtml(author.username)}</a>` : 'alguien'} · ${timeAgo(s.created_at)}</span>`
    + (s.comment ? `<p class="review-comment">“${escapeHtml(s.comment)}”</p>` : '')
    + (dup ? `<p class="review-warn">${icon('search')}<span>Parece repetida: <a href="#detail/${escapeHtml(dup.id)}">${escapeHtml(dup.brand)} ${escapeHtml(dup.model)}</a> ya está en el catálogo.</span></p>` : '')
    + (s.image_url ? '' : `<p class="small muted">Sin foto: en el catálogo aparecerá con el aviso “Imagen no disponible”.</p>`)
    + `</div></div><div class="form-grid">${input('brand', 'Marca', s.brand, 'maxlength="40"')}${input('model', 'Modelo', s.model, 'maxlength="80"')}</div>`
    + `<div class="form-grid">${input('year', 'Año', s.year, 'type="number" min="1900" max="2100"')}${input('colorway', 'Colores', s.colorway, 'maxlength="80"')}</div>`
    + `<div class="form-grid">${input('sku', 'SKU', s.sku, 'maxlength="30"')}${input('category', 'Categoría', s.category, 'maxlength="30" list="reviewCats"')}</div>`
    + `<div class="form-grid"><div class="field"><label for="rarity-${id}">Rareza</label><select id="rarity-${id}" name="rarity">${Object.entries(RARITY_INFO).map(([k, info]) => `<option value="${k}" ${s.rarity === k ? 'selected' : ''}>${'◆'.repeat(info.level)} ${info.label}</option>`).join('')}</select></div>`
    + `<div class="field check-field"><label><input type="checkbox" name="limited" ${s.limited ? 'checked' : ''}> Edición limitada</label></div></div>`
    + `<div class="field"><label for="description-${id}">Descripción del catálogo</label><textarea id="description-${id}" name="description" maxlength="600" placeholder="Unas líneas sobre el modelo: origen, colaboración, por qué es especial…">${escapeHtml(s.description)}</textarea></div>`
    + `<div class="field"><label for="note-${id}">Nota para quien la propuso <span class="muted">(la verá si la rechazas)</span></label><input id="note-${id}" name="review_note" maxlength="300" value="${escapeHtml(s.review_note)}" placeholder="Ej. Ya está en el catálogo con otro nombre"></div>`
    + `<div class="form-actions review-actions">${actions}</div></form>`;
}
async function reviewAction(btn) {
  const form = btn.closest('[data-review]');
  const id = form.dataset.review;
  const action = btn.dataset.reviewAction;
  const val = n => form.elements[n].value.trim().replace(/\s+/g, ' ');
  if (action === 'delete' || action === 'unpublish') {
    const del = action === 'delete';
    return modal(`<h2>${del ? 'Eliminar propuesta' : 'Retirar del catálogo'}</h2><p>${del ? 'Se borrará la propuesta y su foto. No se puede deshacer.'
      : 'Dejará de aparecer en el catálogo y en las colecciones de quien la tenga guardada (sus datos no se borran: si la vuelves a aprobar, reaparecen).'}</p>`
      + `<div class="button-row"><button class="button secondary" data-close>Cancelar</button><button class="button danger" data-review-confirm="${escapeHtml(action)}" data-id="${escapeHtml(id)}">${del ? 'Eliminar' : 'Retirar'}</button></div>`, del ? 'Eliminar propuesta' : 'Retirar del catálogo');
  }
  const year = Number(val('year'));
  if (!val('brand') || !val('model')) return notify('La marca y el modelo no pueden estar vacíos.', 'error');
  if (val('year') && (!Number.isInteger(year) || year < 1900 || year > 2100)) return notify('Revisa el año.', 'error');
  const patch = {
    brand: val('brand'), model: val('model'), year: val('year') ? year : null, colorway: val('colorway'), sku: val('sku'), category: val('category'),
    rarity: form.elements.rarity.value, limited: form.elements.limited.checked,
    description: form.elements.description.value.trim(), review_note: val('review_note')
  };
  if (action === 'approve') Object.assign(patch, { status: 'approved', reviewed_at: new Date().toISOString() });
  if (action === 'reject') Object.assign(patch, { status: 'rejected', reviewed_at: new Date().toISOString() });
  await saveReview(id, patch, btn, { approve: 'Aprobada: ya está en el catálogo', reject: 'Propuesta rechazada', save: 'Cambios guardados' }[action]);
}
async function saveReview(id, patch, btn, okMessage) {
  btn.disabled = true;
  btn.classList.add('is-loading');
  const { data, error } = await sb.from('sneaker_suggestions').update(patch).eq('id', id).select('id').maybeSingle();
  if (error || !data) {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    console.error('ZAPS: error revisando', error);
    return notify(error ? cloudErrorMessage(error) : 'No tienes permiso para revisar propuestas.', 'error');
  }
  await loadCommunityCatalog();
  closeModal();
  notify(okMessage);
  loadReview();
}
async function reviewConfirm(btn) {
  const id = btn.dataset.id;
  if (btn.dataset.reviewConfirm === 'unpublish') return saveReview(id, { status: 'rejected', reviewed_at: new Date().toISOString() }, btn, 'Retirada del catálogo');
  btn.disabled = true;
  const { data } = await sb.from('sneaker_suggestions').select('image_url').eq('id', id).maybeSingle();
  const { error } = await sb.from('sneaker_suggestions').delete().eq('id', id);
  if (error) { btn.disabled = false; return notify(cloudErrorMessage(error), 'error'); }
  const path = proposalPath(data?.image_url);
  if (path) sb.storage.from('suggestions').remove([path]).catch(() => {});
  closeModal();
  notify('Propuesta eliminada');
  loadReview();
}
function switchReviewTab(id) {
  reviewTab = id;
  refresh();
  document.querySelector(`[data-rtab="${id}"]`)?.focus();
}

/* ───────────────────────── Zapatillas de tus amigos ───────────────────────── */
// Qué amigos tienen o quieren cada modelo (solo lista y talla, como en su perfil).

let friendsShoes = new Map();   // id de zapatilla → [{ list, size, user_id, username, display_name, avatar_url }]
async function loadFriendsShoes() {
  if (mode !== 'cloud' || !sb) { friendsShoes = new Map(); return; }
  const { data, error } = await sb.rpc('get_friends_shoes');
  if (error) { console.warn('ZAPS: no se han podido cargar las zapatillas de tus amigos', error); return; }
  const map = new Map();
  for (const r of data) {
    const id = OLD_IDS[r.shoe_id] || r.shoe_id;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(r);
  }
  for (const list of map.values()) list.sort((a, b) => a.username.localeCompare(b.username, 'es'));
  friendsShoes = map;
}
const friendsWith = (shoeId, list) => (friendsShoes.get(shoeId) || []).filter(r => r.list === list);

function friendsHaveBlock(shoeId) {
  if (mode !== 'cloud') return '';
  const have = friendsWith(shoeId, 'collection');
  const want = friendsWith(shoeId, 'wishlist').filter(r => !have.some(h => h.user_id === r.user_id));
  if (!have.length && !want.length) return '';
  const chip = r => `<a class="friend-chip" href="#u/${encodeURIComponent(r.username)}">${avatarHtml(r, 'sm')}<span>@${escapeHtml(r.username)}`
    + (r.list === 'collection' && r.size ? `<span class="friend-chip-size"> · EU ${escapeHtml(r.size)}</span>` : '') + `</span></a>`;
  const iWant = records.some(r => r.shoeId === shoeId && r.list === 'wishlist');
  const iHave = records.some(r => r.shoeId === shoeId && r.list === 'collection');
  let tip = '';
  if (iWant && have.length) tip = have.length === 1 ? `¡@${escapeHtml(have[0].username)} la tiene! Pregúntale qué tal le queda antes de comprarla.` : 'Varios amigos la tienen: pregúntales qué tal les queda antes de comprarla.';
  else if (iHave && want.length) tip = want.length === 1 ? `@${escapeHtml(want[0].username)} la está buscando y tú la tienes.` : 'Varios amigos la buscan y tú la tienes.';
  return `<section class="friends-have" aria-labelledby="fhTitle"><h2 class="fh-title" id="fhTitle">${icon('people')}Tus amigos y esta zapatilla</h2>`
    + (tip ? `<p class="fh-tip">${tip}</p>` : '')
    + (have.length ? `<p class="fh-label">${have.length === 1 ? 'La tiene' : `La tienen ${have.length}`}</p><div class="friend-chips">${have.map(chip).join('')}</div>` : '')
    + (want.length ? `<p class="fh-label">${want.length === 1 ? 'También la quiere' : `También la quieren ${want.length}`}</p><div class="friend-chips">${want.map(chip).join('')}</div>` : '')
    + `</section>`;
}
// Al abrir una ficha se actualiza (por si un amigo acaba de guardarla).
function refreshFriendsHave(shoeId) {
  if (mode !== 'cloud') return;
  const key = currentRoute();
  loadFriendsShoes().then(() => {
    const box = $('friendsHave');
    if (currentRoute() === key && box) box.innerHTML = friendsHaveBlock(shoeId);
  });
}
// Etiqueta para las tarjetas de tu wishlist: "La tiene @ruben".
function friendHasTag(shoeId) {
  const have = mode === 'cloud' ? friendsWith(shoeId, 'collection') : [];
  if (!have.length) return '';
  return `<span class="friend-tag">${icon('people')}La tiene @${escapeHtml(have[0].username)}${have.length > 1 ? ` y ${have.length - 1} más` : ''}</span>`;
}

/* ───────────────────────── Avisos ───────────────────────── */

let notifications = [];
let unreadNotes = 0;
let notesLoadedAt = 0;
let notesSeenNow = new Set();   // avisos que estaban sin leer al abrir la pantalla (se siguen resaltando)

async function loadNotifications() {
  if (mode !== 'cloud' || !sb) { notifications = []; unreadNotes = 0; return; }
  const { data, error } = await sb.from('notifications')
    .select('id, kind, actor_id, shoe_id, suggestion_id, folder_id, detail, read_at, created_at')
    .order('created_at', { ascending: false }).limit(50);
  if (error) { console.warn('ZAPS: no se han podido cargar los avisos', error); return; }
  const ids = [...new Set(data.map(n => n.actor_id).filter(Boolean))];
  let people = [];
  if (ids.length) {
    const res = await sb.from('profiles').select('id, username, display_name, avatar_url').in('id', ids);
    people = res.data || [];
  }
  const byId = Object.fromEntries(people.map(p => [p.id, p]));
  notifications = data.map(n => ({ ...n, actor: byId[n.actor_id] })).filter(n => !n.actor_id || n.actor);
  unreadNotes = notifications.filter(n => !n.read_at).length;
  notesLoadedAt = Date.now();
  updateNotesUi();
  if (!$('appShell').hidden) {   // el número del menú lateral también
    const route = currentRoute().split('/');
    const item = route[0] === 'item' ? records.find(x => x.id === route[1]) : null;
    nav(item ? item.list : route[0]);
  }
}
function updateNotesUi() {
  const btn = document.querySelector('.notes-trigger');
  if (btn) {
    btn.hidden = mode !== 'cloud';
    btn.setAttribute('aria-label', unreadNotes ? `Avisos, ${unreadNotes} sin leer` : 'Avisos');
    btn.querySelector('.nav-badge')?.remove();
    if (unreadNotes) btn.insertAdjacentHTML('beforeend', `<span class="nav-badge" aria-hidden="true">${unreadNotes > 9 ? '9+' : unreadNotes}</span>`);
  }
}
function noteView(n) {
  const name = n.actor ? `<strong>${escapeHtml(n.actor.display_name || n.actor.username)}</strong>` : '';
  const user = n.actor ? `#u/${encodeURIComponent(n.actor.username)}` : '';
  switch (n.kind) {
    case 'friend_request': return { html: `${name} quiere ser tu amigo.`, href: '#people', ic: 'userPlus', action: 'Ver solicitud' };
    case 'friend_accepted': return { html: `${name} ha aceptado tu solicitud. ¡Ya sois amigos!`, href: user, ic: 'check', action: 'Ver su perfil' };
    case 'same_shoe': {
      const shoe = catalogById(OLD_IDS[n.shoe_id] || n.shoe_id);
      if (!shoe) return null;
      const mine = records.find(r => r.shoeId === shoe.id && r.list === 'collection') ? 'que tú también tienes'
        : records.find(r => r.shoeId === shoe.id) ? 'que está en tu wishlist' : 'que tú también guardaste';
      return { html: `${name} ha ${n.detail === 'collection' ? 'añadido a su colección' : 'guardado en su wishlist'} <strong>${escapeHtml(shoe.brand)} ${escapeHtml(shoe.model)}</strong>, ${mine}.`, href: `#detail/${escapeHtml(shoe.id)}`, ic: n.detail === 'collection' ? 'collection' : 'heart', shoe, action: 'Ver zapatilla' };
    }
    case 'collection_like': return { html: `A ${name} le gusta tu colección <strong>«${escapeHtml(n.detail)}»</strong>.`, href: n.folder_id ? `#c/${escapeHtml(n.folder_id)}` : '#collection', ic: 'heart', action: 'Ver colección' };
    case 'proposal_approved': return { html: `Han aprobado tu propuesta <strong>${escapeHtml(n.detail)}</strong>: ya está en el catálogo de todos.`, href: n.suggestion_id && catalogById('C-' + n.suggestion_id) ? `#detail/C-${escapeHtml(n.suggestion_id)}` : '#propose', ic: 'check', action: 'Ver ficha' };
    case 'proposal_rejected': return { html: `Tu propuesta <strong>${escapeHtml(n.detail)}</strong> no se ha aprobado. Mira el motivo en tus propuestas.`, href: '#propose', ic: 'review', action: 'Ver mis propuestas' };
    default: return null;
  }
}
function notesHtml() {
  const items = notifications.map(n => ({ n, v: noteView(n) })).filter(x => x.v);
  if (!items.length) return emptyBox('bell', 'No tienes avisos', 'Aquí te avisaremos cuando alguien quiera ser tu amigo, cuando revisen tus propuestas o cuando un amigo guarde una zapatilla que tú también tienes.');
  return `<ul class="notes-list">${items.map(({ n, v }) => {
    const unread = !n.read_at || notesSeenNow.has(n.id);
    const visual = n.actor ? avatarHtml(n.actor, 'md') : `<span class="note-icon">${icon(v.ic)}</span>`;
    return `<li class="note${unread ? ' unread' : ''}"><a class="note-link" href="${v.href}">${visual}<span class="note-text"><span>${v.html}</span>`
      + `<time datetime="${escapeHtml(n.created_at)}">${timeAgo(n.created_at)}</time></span>`
      + (v.shoe ? `<span class="note-thumb">${sneakerImage(v.shoe)}</span>` : '')
      + (unread ? `<span class="note-dot" aria-hidden="true"></span><span class="sr-only">(nuevo)</span>` : '') + `</a></li>`;
  }).join('')}</ul>`;
}
function notificationsPage() {
  if (!CLOUD || !sb) return header('Avisos') + emptyBox('bell', 'Disponible con cuentas reales', 'Los avisos funcionan cuando están activadas las cuentas de ZAPS (Supabase).');
  if (mode !== 'cloud') {
    return header('Avisos') + emptyBox('bell', 'Crea una cuenta para recibir avisos', 'Te avisaremos cuando alguien quiera ser tu amigo o cuando un amigo guarde una zapatilla que tú también tienes.',
      `<button class="button" data-leave-guest="register">Crear una cuenta</button>`);
  }
  setTimeout(openNotifications, 0);
  return header('Avisos', 'Lo último de tus amigos y de tus propuestas')
    + `<div class="notes-actions" id="notesActions"${notifications.length ? '' : ' hidden'}><button class="button ghost small danger-text" data-clear-notes>${icon('trash')}Borrar todos</button></div>`
    + `<div id="notesList">${notesLoadedAt ? notesHtml() : skeleton('Cargando avisos…', skeletonRows(3))}</div>`;
}
async function openNotifications() {
  await loadNotifications();
  const unread = notifications.filter(n => !n.read_at).map(n => n.id);
  unread.forEach(id => notesSeenNow.add(id));
  if (!$('notesList')) return;
  $('notesList').innerHTML = notesHtml();
  if ($('notesActions')) $('notesActions').hidden = !notifications.length;
  if (!unread.length) return;
  const { error } = await sb.from('notifications').update({ read_at: new Date().toISOString() }).in('id', unread);
  if (error) return console.warn('ZAPS: no se han podido marcar los avisos', error);
  const now = new Date().toISOString();
  notifications = notifications.map(n => (unread.includes(n.id) ? { ...n, read_at: now } : n));
  unreadNotes = 0;
  updateNotesUi();
  nav('notifications');
}
async function clearNotes(btn) {
  btn.disabled = true;
  const ids = notifications.map(n => n.id);
  const { error } = await sb.from('notifications').delete().in('id', ids);
  if (error) { btn.disabled = false; return notify(cloudErrorMessage(error), 'error'); }
  notifications = []; unreadNotes = 0; notesSeenNow.clear();
  closeModal();
  updateNotesUi();
  notify('Avisos borrados');
  refresh();
}

/* ───────────────────────── Ordenar, filtrar y resumen de tus listas ───────────────────────── */

const listView = { collection: { sort: 'recent', brand: '', rarity: '' }, wishlist: { sort: 'recent', brand: '', rarity: '' } };
let summaryOpen = true;
const LIST_SORTS = [['recent', 'Añadidas recientemente'], ['old', 'Añadidas hace más tiempo'], ['brand', 'Marca (A–Z)'], ['rarity', 'Más raras primero'],
  ['year-new', 'Año: más nuevas'], ['year-old', 'Año: más antiguas'], ['price-high', 'Precio pagado: mayor'], ['price-low', 'Precio pagado: menor']];
function listTools(kind) {
  const all = records.filter(r => r.list === kind);
  if (!all.length) return '';
  const v = listView[kind];
  const shoes = all.map(r => catalogById(r.shoeId)).filter(Boolean);
  const brands = [...new Set(shoes.map(s => s.brand))].sort((a, b) => a.localeCompare(b, 'es'));
  const rarities = [...new Set(shoes.map(s => s.rarity))].sort((a, b) => (RARITY_ORDER[a] ?? 9) - (RARITY_ORDER[b] ?? 9));
  const sorts = LIST_SORTS.filter(([k]) => kind === 'collection' || !k.startsWith('price'));
  return `<div class="list-tools" role="group" aria-label="Ordenar y filtrar">`
    + `<select class="select-filter" data-list-sort="${kind}" aria-label="Ordenar">${sorts.map(([k, l]) => `<option value="${k}" ${v.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`
    + `<select class="select-filter" data-list-brand="${kind}" aria-label="Filtrar por marca"><option value="">Todas las marcas</option>${brands.map(b => `<option value="${escapeHtml(b)}" ${v.brand === b ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}</select>`
    + `<select class="select-filter" data-list-rarity="${kind}" aria-label="Filtrar por rareza"><option value="">Todas las rarezas</option>${rarities.map(r => `<option value="${escapeHtml(r)}" ${v.rarity === r ? 'selected' : ''}>${'◆'.repeat(rarityInfo(r).level)} ${rarityInfo(r).label}</option>`).join('')}</select>`
    + `</div><p class="list-count" id="listCount" aria-live="polite"></p>`;
}
function sortRecords(list, sort) {
  const shoe = r => catalogById(r.shoeId) || {};
  const byPrice = dir => (a, b) => {
    const pa = priceOf(a), pb = priceOf(b);
    if (pa === null && pb === null) return 0;
    if (pa === null) return 1;
    if (pb === null) return -1;
    return dir * (pa - pb);
  };
  const sorters = {
    recent: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
    old: (a, b) => (a.createdAt || 0) - (b.createdAt || 0),
    brand: (a, b) => (shoe(a).brand || '').localeCompare(shoe(b).brand || '', 'es') || (shoe(a).model || '').localeCompare(shoe(b).model || '', 'es'),
    rarity: (a, b) => (RARITY_ORDER[shoe(a).rarity] ?? 9) - (RARITY_ORDER[shoe(b).rarity] ?? 9) || (b.createdAt || 0) - (a.createdAt || 0),
    'year-new': (a, b) => (shoe(b).year || 0) - (shoe(a).year || 0),
    'year-old': (a, b) => (shoe(a).year || 9999) - (shoe(b).year || 9999),
    'price-high': byPrice(-1),
    'price-low': byPrice(1)
  };
  return list.slice().sort(sorters[sort] || sorters.recent);
}
function collectionSummary() {
  const owned = records.filter(r => r.list === 'collection' && catalogById(r.shoeId));
  if (!owned.length) return '';
  const bar = (n, max) => `<span class="sum-bar" aria-hidden="true"><span style="width:${Math.max(4, Math.round((n / max) * 100))}%"></span></span>`;
  const rar = ['Muy alta', 'Alta', 'Media'].map(k => [k, owned.filter(r => catalogById(r.shoeId).rarity === k).length]);
  const maxR = Math.max(1, ...rar.map(x => x[1]));
  const brands = new Map();
  for (const r of owned) {
    const b = catalogById(r.shoeId).brand;
    const row = brands.get(b) || { n: 0, spent: 0 };
    row.n++;
    const p = priceOf(r);
    if (p !== null) row.spent += p;
    brands.set(b, row);
  }
  let rows = [...brands].sort((a, b) => b[1].n - a[1].n || b[1].spent - a[1].spent || a[0].localeCompare(b[0], 'es'));
  if (rows.length > 6) {
    const rest = rows.slice(5).reduce((acc, [, x]) => ({ n: acc.n + x.n, spent: acc.spent + x.spent }), { n: 0, spent: 0 });
    rows = rows.slice(0, 5).concat([[`Otras (${rows.length - 5})`, rest]]);
  }
  const maxB = Math.max(1, ...rows.map(([, x]) => x.n));
  const totalSpent = rows.reduce((a, [, x]) => a + x.spent, 0);
  return `<details class="collection-summary"${summaryOpen ? ' open' : ''}><summary>${icon('dashboard')}<span>Resumen de tu colección</span></summary><div class="summary-grid">`
    + `<section><h3>Por rareza</h3><ul class="sum-list">${rar.map(([k, n]) => `<li><span class="sum-name"><span class="rarity-meter rarity-${raritySlug(k)}-text">${gems(rarityInfo(k).level)}</span>${rarityInfo(k).label}</span>${bar(n, maxR)}<span class="sum-val">${n}</span></li>`).join('')}</ul></section>`
    + `<section><h3>Por marca${totalSpent ? ' · invertido' : ''}</h3><ul class="sum-list">${rows.map(([b, x]) => `<li><span class="sum-name">${escapeHtml(b)}</span>${bar(x.n, maxB)}<span class="sum-val">${x.n}${x.spent ? `<small>${euro(x.spent)}</small>` : ''}</span></li>`).join('')}</ul>`
    + (totalSpent ? '' : `<p class="small muted">Añade el precio al guardar una zapatilla para ver cuánto llevas invertido por marca.</p>`) + `</section></div></details>`;
}

/* ───────────────────────── "Me gusta" en colecciones ───────────────────────── */

let liked = [];          // colecciones que te han gustado (de get_liked_collections)
let likedLoaded = false;
async function loadLiked() {
  if (mode !== 'cloud') { liked = []; likedLoaded = false; return; }
  const { data, error } = await sb.rpc('get_liked_collections');
  if (error) { console.warn('ZAPS: no se han podido cargar las colecciones que te gustan', error); return; }
  liked = data;
  likedLoaded = true;
}
const likedFolder = row => ({ id: row.folder_id, name: row.name, color: safeColor(row.color), coverKind: row.cover_kind, coverValue: row.cover_value });

// Botón de "me gusta": solo en colecciones de tus amigos. Si no puedes darlo, se ve el número.
function likeButton(f, owner, info = { n: 0, mine: false }) {
  const n = info?.n || 0, on = Boolean(info?.mine);
  const canLike = mode === 'cloud' && owner && owner.id !== me?.id && relationWith(owner.id).state === 'friends';
  const label = `${n} ${n === 1 ? 'me gusta' : 'me gusta'}`;
  if (!canLike) return n ? `<span class="like-count" title="${label}">${icon('heart')}<span>${n}</span><span class="sr-only"> me gusta</span></span>` : '';
  return `<button class="like-btn${on ? ' on' : ''}" type="button" data-like-folder="${escapeHtml(f.id)}" data-owner="${escapeHtml(owner.username)}" aria-pressed="${on}"`
    + ` aria-label="Me gusta la colección ${escapeHtml(f.name)} (${label})">${icon('heart')}<span class="like-n">${n}</span></button>`;
}

const pendingLikes = new Set();
async function toggleFolderLike(btn) {
  const id = btn.dataset.likeFolder;
  if (pendingLikes.has(id)) return;
  pendingLikes.add(id);
  const on = btn.getAttribute('aria-pressed') === 'true';
  // Se ve el cambio al momento; si falla, se deshace.
  const setState = (state, n) => document.querySelectorAll(`[data-like-folder="${CSS.escape(id)}"]`).forEach(b => {
    b.classList.toggle('on', state);
    b.setAttribute('aria-pressed', state);
    b.querySelector('.like-n').textContent = n;
    b.setAttribute('aria-label', b.getAttribute('aria-label').replace(/\(\d+ me gusta\)/, `(${n} me gusta)`));
  });
  const n0 = Number(btn.querySelector('.like-n').textContent) || 0;
  const n1 = Math.max(0, n0 + (on ? -1 : 1));
  setState(!on, n1);
  const { error } = on
    ? await sb.from('folder_likes').delete().eq('folder_id', id).eq('user_id', me.id)
    : await sb.from('folder_likes').insert({ folder_id: id });
  pendingLikes.delete(id);
  if (error) {
    console.error('ZAPS: error con me gusta', error);
    setState(on, n0);
    return notify(error.code === '42501' ? 'Solo puedes dar “me gusta” a colecciones de tus amigos.' : cloudErrorMessage(error), 'error');
  }
  // Las copias guardadas (perfil, colección) también se actualizan.
  for (const res of publicCache.values()) if (res.likes?.[id]) res.likes[id] = { n: n1, mine: !on };
  if (collectionCache?.folder?.id === id) collectionCache.likes = { n: n1, mine: !on };
  loadLiked();
  notify(on ? 'Ya no te gusta esta colección' : 'Te gusta esta colección ♥');
}

// Acceso en "Mi colección".
function likedEntry() {
  if (mode !== 'cloud') return '';
  const n = liked.length;
  const covers = liked.slice(0, 3).map(r => folderCover(likedFolder(r), 'xs')).join('');
  return `<a class="liked-entry" href="#liked">${n ? `<span class="liked-covers">${covers}</span>` : `<span class="liked-icon">${icon('heart')}</span>`}`
    + `<span class="liked-entry-text"><strong>Colecciones que te han gustado</strong><span class="small muted">${n ? `${n} ${n === 1 ? 'colección' : 'colecciones'} de tus amigos` : 'Dale ♥ a las colecciones de tus amigos'}</span></span>${icon('chevron')}</a>`;
}

function collectionCard(f, owner, shoes, likes) {
  return `<a class="col-card" href="#c/${escapeHtml(f.id)}">${folderCover(f, 'xl')}<span class="col-card-text">${folderTitle(f, 'strong')}`
    + `<span class="col-card-owner">${avatarHtml(owner, 'sm')}@${escapeHtml(owner.username)}</span>`
    + `<span class="small muted">${shoes} ${shoes === 1 ? 'zapatilla' : 'zapatillas'}${likes != null ? ` · ${likes} me gusta` : ''}</span></span></a>`;
}

function likedPage() {
  const top = `<div class="detail-header"><button class="icon-btn" data-back="collection" aria-label="Volver">${icon('back')}</button><strong>Colecciones que te han gustado</strong><span style="width:44px"></span></div>`;
  if (!CLOUD || !sb) return top + emptyBox('heart', 'Disponible con cuentas reales', 'Para dar “me gusta” a colecciones hay que activar las cuentas de ZAPS (Supabase).');
  if (mode !== 'cloud') return top + emptyBox('heart', 'Crea una cuenta para dar “me gusta”', 'Con una cuenta puedes añadir amigos y guardar sus colecciones favoritas.', `<button class="button" data-leave-guest="register">Crear una cuenta</button>`);
  const key = currentRoute();
  loadLiked().then(() => { if (currentRoute() === key && $('likedList')) $('likedList').innerHTML = likedHtml(); });
  return top + `<p class="subtitle liked-sub">Las colecciones de tus amigos a las que has dado ♥. Entra para ver sus zapatillas.</p><div id="likedList">${likedLoaded ? likedHtml() : skeleton('Cargando colecciones…', skeletonCards(3))}</div>`;
}
function likedHtml() {
  if (!liked.length) {
    return emptyBox('heart', 'Aún no te ha gustado ninguna colección', 'Entra en el perfil de un amigo y pulsa ♥ en sus colecciones para guardarlas aquí.',
      `<button class="button" data-route="people">${icon('people')}Ver a mis amigos</button>`);
  }
  return `<div class="col-grid">${liked.map(r => collectionCard(likedFolder(r), { username: r.username, display_name: r.display_name, avatar_url: r.avatar_url }, r.shoes, null)).join('')}</div>`;
}

// ── Página de una colección (tuya o de otra persona) ──
let collectionCache = null;   // { folder, owner, records, likes, likers }
async function fetchCollection(id) {
  const { data: row, error } = await sb.from('folders').select('id, user_id, name, created_at, color, cover_kind, cover_value').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  const mine = mode === 'cloud' && row.user_id === me?.id;
  const [owner, recs, likes, likers] = await Promise.all([
    sb.from('profiles').select('id, username, display_name, avatar_url').eq('id', row.user_id).maybeSingle(),
    sb.rpc('get_public_records', { p_user: row.user_id }),
    sb.rpc('get_folder_likes', { p_user: row.user_id }),
    mine ? sb.from('folder_likes').select('user_id, created_at').eq('folder_id', id) : null
  ]);
  if (owner.error || !owner.data) throw owner.error || new Error('sin dueño');
  if (recs.error) throw recs.error;
  let likerProfiles = [];
  if (mine && likers?.data?.length) {
    const r = await sb.from('profiles').select('id, username, display_name, avatar_url').in('id', likers.data.map(l => l.user_id));
    likerProfiles = r.data || [];
  }
  const info = (likes.data || []).find(x => x.folder_id === id);
  return {
    folder: folderFromRow(row), owner: owner.data, mine,
    records: recs.data.filter(r => r.folder_id === id && r.list === 'collection' && catalogById(OLD_IDS[r.shoe_id] || r.shoe_id)),
    likes: { n: info?.likes || 0, mine: Boolean(info?.liked_by_me) }, likers: likerProfiles
  };
}
function collectionPage(id) {
  const top = `<div class="detail-header"><button class="icon-btn" data-back="collection" aria-label="Volver">${icon('back')}</button><strong>Colección</strong><span style="width:44px"></span></div>`;
  // Sin cuentas reales: solo tus colecciones, en "Mi colección".
  if (!CLOUD || !sb || mode !== 'cloud') {
    const f = folderById(id);
    if (!f) return mode === 'guest' && CLOUD ? top + emptyBox('folder', 'Crea una cuenta para ver colecciones de otros', '', `<button class="button" data-leave-guest="register">Crear una cuenta</button>`) : notFoundPage();
    folderFilter = id;
    setTimeout(() => navigate('collection'), 0);
    return top + skeleton('Abriendo colección…', skeletonCards(2));
  }
  const key = currentRoute();
  fetchCollection(id).then(res => {
    if (currentRoute() !== key || !$('collectionView')) return;
    if (!res) { $('app').innerHTML = `<div class="page">${notFoundPage()}</div>`; return; }
    collectionCache = res;
    $('collectionView').innerHTML = collectionHtml(res);
    document.title = `${res.folder.name} · @${res.owner.username} · ZAPS`;
  }).catch(err => {
    console.error('ZAPS: error cargando la colección', err);
    if (currentRoute() === key && $('collectionView')) $('collectionView').innerHTML = emptyBox('folder', 'No se ha podido cargar la colección', 'Revisa tu conexión y vuelve a intentarlo.');
  });
  return top + `<div id="collectionView">${skeleton('Cargando colección…', `<div class="col-hero sk-hero" aria-hidden="true"><span class="sk sk-avatar"></span><span class="sk-row-text">${skLine('40%', 22)}${skLine('25%', 12)}</span></div>${skeletonCards(4)}`)}</div>`;
}
function collectionHtml(res) {
  const { folder: f, owner, records: rows, likes, mine } = res;
  const name = escapeHtml(owner.display_name || owner.username);
  const n = rows.length;
  const card = r => {
    const shoe = catalogById(OLD_IDS[r.shoe_id] || r.shoe_id);
    return sneakerCard(shoe, [r.size && `Talla EU ${r.size}`, r.condition].filter(Boolean).join(' · ') || 'En su colección', r.notes || '');
  };
  return `<section class="col-hero">${folderCover(f, 'xxl')}<div class="col-hero-text">${folderTitle(f, 'h1', 'col-hero-title')}`
    + `<a class="col-owner" href="#u/${encodeURIComponent(owner.username)}">${avatarHtml(owner, 'sm')}<span>${mine ? 'Tu colección · ' : 'de '}${owner.display_name && owner.display_name !== owner.username && !mine ? `${name} · ` : ''}@${escapeHtml(owner.username)}</span></a>`
    + `<p class="small muted">${n} ${n === 1 ? 'zapatilla' : 'zapatillas'} · ${likes.n} me gusta</p>`
    + `<div class="col-hero-actions">${mine ? `<button class="button secondary small" data-folder-rename="${escapeHtml(f.id)}">${icon('edit')}Editar colección</button>`
      : likeButton(f, owner, likes)}</div></div></section>`
    + (mine && res.likers.length ? `<p class="likers">${icon('heart')}Les gusta a ${res.likers.map(p => `<a href="#u/${encodeURIComponent(p.username)}">@${escapeHtml(p.username)}</a>`).join(', ')}</p>` : '')
    + (!mine && relationWith(owner.id).state !== 'friends' ? `<p class="small muted note-visibility">${icon('people')}Si sois amigos podrás darle ♥ y leer sus notas.</p>` : '')
    + (n ? `<div class="sneaker-grid">${rows.map(card).join('')}</div>` : emptyBox('folder', 'Esta colección está vacía', mine ? 'Añade zapatillas desde su ficha y elige esta colección.' : `${name} aún no ha guardado zapatillas aquí.`, '', 'h2'));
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
    + feedSection()
    + `<h2 class="section-title">Tu colección reciente</h2>`
    + (owned.length ? `<div class="stack">${owned.slice(-4).reverse().map(recordCard).join('')}</div>` : emptyState('collection'))
    + `<h2 class="section-title">Accesos rápidos</h2><div class="quick-actions"><button class="button" data-route="explore">${icon('search')}Explorar zapatillas</button>`
    + `<button class="button secondary" data-route="collection">${icon('collection')}Ver mi colección</button>`
    + `<button class="button secondary" data-route="propose">${icon('plus')}Proponer zapatilla</button></div>`;
}

function filterCatalog() {
  const q = filterState.q.toLocaleLowerCase('es').trim();
  const list = CATALOG.filter(s =>
    (!q || [s.brand, s.model, s.colorway, s.sku, s.category, String(s.year)].join(' ').toLocaleLowerCase('es').includes(q))
    && (!filterState.brand || s.brand === filterState.brand)
    && (!filterState.rarity || s.rarity === filterState.rarity)
    && (!filterState.year || String(s.year) === filterState.year));
  const sorters = {
    new: (a, b) => (b.year || 0) - (a.year || 0),
    old: (a, b) => (a.year || 9999) - (b.year || 9999),
    rarity: (a, b) => (RARITY_ORDER[a.rarity] ?? 9) - (RARITY_ORDER[b.rarity] ?? 9),
    brand: (a, b) => a.brand.localeCompare(b.brand, 'es') || a.model.localeCompare(b.model, 'es')
  };
  return sorters[filterState.sort] ? list.slice().sort(sorters[filterState.sort]) : list;
}

const hasFilters = () => Boolean(filterState.q.trim() || filterState.brand || filterState.rarity || filterState.year);

function explore() {
  const brands = [...new Set(CATALOG.map(s => s.brand))].sort((a, b) => a.localeCompare(b, 'es'));
  const years = [...new Set(CATALOG.filter(s => s.year).map(s => String(s.year)))].sort().reverse();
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
    + `<div class="results-row"><span id="resultCount" aria-live="polite"></span><button class="text-link" id="clearFilters" data-clear-filters>Limpiar filtros</button></div></div><div id="catalogResults"></div>`
    + `<aside class="propose-cta">${art('propose')}<div><h2>¿Falta alguna zapatilla?</h2><p>Propónla y, cuando se revise, la verá todo el mundo en el catálogo.</p></div><button class="button secondary" data-route="propose">${icon('plus')}Proponer zapatilla</button></aside>`;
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
    + (isWish ? '' : collectionSummary() + likedEntry() + folderBar())
    + listTools(kind)
    + `<div id="listResults"></div>`;
}

function updateList(kind) {
  const root = $('listResults');
  if (!root) return;
  const all = records.filter(r => r.list === kind);
  const q = listSearch[kind].toLocaleLowerCase('es').trim();
  const inFolder = r => kind !== 'collection' || !folderFilter
    || (folderFilter === 'none' ? !folderById(r.folderId) : r.folderId === folderFilter);
  const v = listView[kind];
  const shown = sortRecords(all.filter(r => {
    const s = catalogById(r.shoeId);
    return s && inFolder(r) && (!v.brand || s.brand === v.brand) && (!v.rarity || s.rarity === v.rarity)
      && [s.brand, s.model, s.colorway].join(' ').toLocaleLowerCase('es').includes(q);
  }), v.sort);
  const filtered = Boolean(q || v.brand || v.rarity);
  if ($('listCount')) $('listCount').textContent = filtered && all.length ? `${shown.length} de ${all.length} ${all.length === 1 ? 'zapatilla' : 'zapatillas'}` : '';
  const folderEmpty = kind === 'collection' && folderFilter && !all.some(inFolder);
  root.innerHTML = !all.length ? emptyState(kind)
    : folderEmpty ? emptyBox('folder', 'Esta colección está vacía', 'Abre una zapatilla de “Mi colección” y pulsa “Cambiar de colección”, o elígela al añadir una zapatilla.', `<button class="button secondary" data-folder-filter="all">Ver todas</button>`)
    : !shown.length ? emptyBox('search', 'Sin resultados', 'No hay zapatillas que coincidan con tu búsqueda o tus filtros.', `<button class="button" data-reset-list="${kind}">Quitar búsqueda y filtros</button>`)
    : `<div class="stack">${shown.map(recordCard).join('')}</div>`;
}

function detail(id) {
  const s = catalogById(id);
  if (!s) return notFoundPage('shoe');
  const owned = records.some(r => r.shoeId === id && r.list === 'collection');
  const wish = records.some(r => r.shoeId === id && r.list === 'wishlist');
  const favLabel = wish ? 'Quitar de wishlist' : 'Añadir a wishlist';
  return `<div class="detail-header"><button class="icon-btn" data-back="explore" aria-label="Volver">${icon('back')}</button><strong>Detalle de zapatilla</strong>`
    + `<button class="icon-btn ${wish ? 'heart-on' : ''}" data-fav="${s.id}" aria-label="${favLabel}" aria-pressed="${wish}">${icon('heart')}</button></div>`
    + sneakerImage(s, true)
    + `<div class="detail-content"><div class="sneaker-meta"><span class="eyebrow">${brandYear(s)}</span>${rarityPill(s)}</div>`
    + `<h1>${escapeHtml(s.model)}</h1><div class="muted">${escapeHtml(s.colorway)}</div>${rarityBox(s)}`
    + (s.community ? `<p class="community-note">${icon('people')}Propuesta por la comunidad de ZAPS y revisada antes de publicarse.</p>` : '')
    + `<div id="friendsHave">${friendsHaveBlock(s.id)}</div>`
    + `<hr><strong>Sobre este modelo</strong>`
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
  if (!s) return emptyBox('collection', 'Esta zapatilla ya no está guardada', 'Puede que la hayas eliminado o que el modelo se haya retirado del catálogo.', `<button class="button" data-route="collection">Ir a mi colección</button>`);
  const inCollection = r.list === 'collection';
  const price = priceOf(r);
  const row = (label, value) => `<div class="saved-row"><dt>${label}</dt><dd>${value || '<span class="muted">Sin indicar</span>'}</dd></div>`;
  const rows = inCollection
    ? row('Talla', r.size ? `EU ${escapeHtml(r.size)}` : '') + row('Estado', escapeHtml(r.condition)) + row('Precio pagado', price !== null ? euro(price) : '') + row('Fecha de compra', fmtDate(r.date))
      + row('Colección', folderById(r.folderId) ? `<a class="row-folder" href="#c/${escapeHtml(r.folderId)}">${folderCover(folderById(r.folderId), 'xs')}${folderTitle(folderById(r.folderId))}</a>` : '')
    : row('Talla que buscas', r.size ? `EU ${escapeHtml(r.size)}` : '');
  const added = r.createdAt ? new Date(r.createdAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  return `<div class="detail-header"><button class="icon-btn" data-back="${r.list}" aria-label="Volver">${icon('back')}</button><strong>${inCollection ? 'En mi colección' : 'En mi Wishlist'}</strong><span style="width:44px"></span></div>`
    + sneakerImage(s, true)
    + `<div class="detail-content"><div class="sneaker-meta"><span class="eyebrow">${brandYear(s)}</span>${rarityPill(s)}</div>`
    + `<h1>${escapeHtml(s.model)}</h1><div class="muted">${escapeHtml(s.colorway)}</div>${rarityBox(s)}`
    + `<div id="friendsHave">${friendsHaveBlock(s.id)}</div><hr>`
    + `<h2 class="saved-title">Tus datos</h2><dl class="saved-data">${rows}</dl>`
    + `<h2 class="saved-title">Notas personales</h2>`
    + (r.notes ? `<p class="saved-note">${escapeHtml(r.notes)}</p>` : `<p class="saved-note muted">Todavía no has escrito ninguna nota.</p>`)
    + (mode === 'cloud' && r.notes ? `<p class="small muted note-visibility">${icon('people')}La ven tus amigos</p>` : '')
    + (added ? `<p class="small muted">Guardada el ${added}</p>` : '')
    + `<div class="detail-buttons"><button class="button" data-edit="${escapeHtml(r.id)}">${icon('edit')}Editar mis datos</button>`
    + (inCollection ? `<button class="button secondary" data-choose-folder="${escapeHtml(r.id)}">${icon('folder')}Cambiar de colección</button>`
      : `<button class="button secondary" data-move="${escapeHtml(r.id)}">${icon('collection')}Mover a mi colección</button>`)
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
  return emptyBox('friends', 'Disponible con cuentas reales', 'Para ver perfiles y buscar amigos hay que activar las cuentas de ZAPS (Supabase). Mientras tanto, tus datos se guardan solo en este navegador.');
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
    + `<button class="button secondary" data-share-profile="${escapeHtml(me.username)}">${icon('qr')}Compartir mi perfil</button>`
    + `<button class="button secondary" data-route="liked">${icon('heart')}Colecciones que te han gustado</button>`
    + `<button class="button secondary" data-route="propose">${icon('plus')}Proponer zapatilla</button>`
    + (me.isAdmin ? `<button class="button secondary" data-route="review">${icon('review')}Revisar propuestas${reviewPending ? ` <span class="count-pill">${reviewPending}</span>` : ''}</button>` : '') + `</div>`
    + `<h2 class="section-title">Cuenta</h2><div class="profile-card"><p class="small muted">Correo (solo lo ves tú)</p><p class="account-email">${escapeHtml(me.email || '')}</p>`
    + `<p class="help-text">Tu colección se guarda en tu cuenta: entra con este correo desde cualquier dispositivo. Los demás ven qué zapatillas tienes y buscas y tus colecciones; tus amigos, además, tus notas. Nadie ve tu correo, el precio ni la fecha de compra.</p></div>`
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
  loadFriendsShoes();
  loadNotifications();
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
    : `<div class="feed-empty">${art('friends')}<div><p class="feed-empty-title">Aún no tienes amigos en ZAPS</p><p class="small muted">Búscalos por su usuario y pulsa “Añadir amigo”, o comparte tu perfil para que te encuentren.</p>${me?.username ? `<button class="button secondary small" data-share-profile="${escapeHtml(me.username)}">${icon('qr')}Compartir mi perfil</button>` : ''}</div></div>`;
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

// Cada 15 s (con la pestaña visible) se miran los avisos nuevos.
setInterval(async () => {
  if (mode !== 'cloud' || document.visibilityState !== 'visible' || Date.now() - notesLoadedAt < 25000) return;
  const before = unreadNotes;
  const newest = notifications[0]?.id;
  await loadNotifications();
  if (currentRoute() === 'notifications') return;
  nav(currentRoute().split('/')[0]);
  const fresh = notifications.filter(n => !n.read_at && n.kind !== 'friend_request');
  if (unreadNotes > before && notifications[0]?.id !== newest && fresh.length) notify('Tienes un aviso nuevo');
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
  if (!root.children.length) root.innerHTML = skeletonRows(3);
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
    : emptyBox('friends', 'No hay nadie con ese nombre', 'Comprueba cómo se escribe su usuario o pídele el enlace a su perfil.');
}

const publicCache = new Map();   // usuario → { profile, records, at }
let publicTab = 'collection';
let publicUser = '';

async function fetchPublicProfile(username) {
  // Siempre datos frescos al abrir un perfil (fotos, carpetas y notas pueden haber cambiado).
  // La copia guardada solo se usa para cambiar de pestaña sin volver a cargar.
  const { data: profileRow, error } = await sb.from('profiles').select('id, username, display_name, bio, avatar_url').eq('username', username).maybeSingle();
  if (error) throw error;
  if (!profileRow) return { profile: null, records: [] };
  const [res, count, fol, likes] = await Promise.all([
    sb.rpc('get_public_records', { p_user: profileRow.id }),
    sb.rpc('get_friend_count', { p_user: profileRow.id }),
    sb.from('folders').select('id, name, created_at, color, cover_kind, cover_value').eq('user_id', profileRow.id).order('created_at', { ascending: true }),
    sb.rpc('get_folder_likes', { p_user: profileRow.id })
  ]);
  if (res.error) throw res.error;
  const out = {
    profile: profileRow,
    friendCount: count.error ? null : count.data,
    folders: fol.error ? [] : fol.data.map(folderFromRow),
    likes: likes.error ? {} : Object.fromEntries(likes.data.map(x => [x.folder_id, { n: x.likes, mine: x.liked_by_me }])),
    records: res.data.filter(r => catalogById(OLD_IDS[r.shoe_id] || r.shoe_id)),
    at: Date.now()
  };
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
      $('publicProfile').innerHTML = emptyBox('profile', 'No se ha podido cargar el perfil', 'Revisa tu conexión y vuelve a intentarlo.', `<button class="button" data-reload-profile>Reintentar</button>`);
    });
  return `<div class="detail-header"><button class="icon-btn" data-back="people" aria-label="Volver">${icon('back')}</button><strong>Perfil</strong><span style="width:44px"></span></div>`
    + `<div id="publicProfile">${profileSkeleton()}</div>`;
}

function publicGrid(res) {
  const name = escapeHtml(res.profile.display_name || res.profile.username);
  const list = res.records.filter(r => r.list === publicTab);
  if (!list.length) return emptyBox(publicTab === 'collection' ? 'collection' : 'wishlist', `${name} aún no tiene zapatillas en su ${publicTab === 'collection' ? 'colección' : 'wishlist'}`, '', '', 'h3');
  const card = r => {
    const shoe = catalogById(OLD_IDS[r.shoe_id] || r.shoe_id);
    const state = r.list === 'collection'
      ? [r.size && `Talla EU ${r.size}`, r.condition].filter(Boolean).join(' · ') || 'En su colección'
      : r.size ? `Busca la EU ${r.size}` : 'En su wishlist';
    return sneakerCard(shoe, state, r.notes || '');
  };
  const grid = rows => `<div class="sneaker-grid">${rows.map(card).join('')}</div>`;
  // En la colección, agrupadas por sus carpetas.
  const folderList = (res.folders || []).filter(f => list.some(r => r.folder_id === f.id));
  if (publicTab !== 'collection' || !folderList.length) return grid(list);
  const loose = list.filter(r => !folderList.some(f => f.id === r.folder_id));
  return folderList.map(f => {
    const rows = list.filter(r => r.folder_id === f.id);
    return `<section class="public-folder"><div class="public-folder-head"><a class="public-folder-link" href="#c/${escapeHtml(f.id)}">${folderCover(f, 'md')}<span>${folderTitle(f, 'h3', 'public-folder-title')}`
      + `<span class="small muted">${rows.length} ${rows.length === 1 ? 'zapatilla' : 'zapatillas'} · Ver colección</span></span></a>${likeButton(f, res.profile, res.likes?.[f.id])}</div>${grid(rows)}</section>`;
  }).join('') + (loose.length ? `<section class="public-folder"><h3 class="public-folder-title plain">Sin colección <span class="count-pill">${loose.length}</span></h3>${grid(loose)}</section>` : '');
}

function renderPublicProfile(res) {
  if (!res.profile) {
    return `<section class="not-found">${art('notfound')}<p class="nf-code" aria-hidden="true">404</p><h1>Este perfil no existe</h1><p>Puede que haya cambiado su nombre de usuario o eliminado su cuenta.</p><div class="empty-actions"><button class="button" data-route="people">${icon('people')}Buscar amigos</button></div></section>`;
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
    + `<button class="button secondary" data-share-profile="${escapeHtml(p.username)}">${icon('share')}Compartir perfil</button></div>`
    + (mine && mode === 'cloud' ? `<p class="small muted note-visibility">${icon('people')}Tus notas solo las ven tus amigos; el precio y la fecha de compra, nadie.</p>` : '')
    + (!mine && mode === 'cloud' && relationWith(p.id).state === 'friends' && res.records.some(r => r.notes) ? `<p class="small muted note-visibility">${icon('people')}Como sois amigos, ves sus notas personales.</p>` : '')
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
  if (recordId && !editing) return notFoundPage('record');
  if (!recordId && !catalogById(shoeId)) return notFoundPage('shoe');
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
    + `<div class="field purchase-only" id="fieldFolder"><label for="folderId">Colección</label><select id="folderId" name="folderId"><option value="">Sin colección</option>`
    + sortedFolders().map(f => `<option value="${escapeHtml(f.id)}" ${(editing ? editing.folderId : (folderById(folderFilter) ? folderFilter : '')) === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')
    + `<option value="__new">＋ Nueva colección…</option></select>`
    + `<div class="new-folder-inline" id="newFolderWrap" hidden><label for="newFolderName">Nombre de la nueva colección</label><input id="newFolderName" name="newFolderName" maxlength="40" autocomplete="off" placeholder="Ej. Sport, Jordan, Para el día a día…">`
    + `<small class="help-text">Se crea al guardar. Luego puedes cambiarle el color y la portada desde “Mi colección”.</small></div>`
    + (folders.length ? '' : `<small class="help-text">Agrupa tus zapatillas en colecciones: Sport, Jordan, Para el día a día…</small>`) + `</div>`
    + `<div class="field"><label for="notes">Notas personales</label><textarea id="notes" name="notes" maxlength="500" placeholder="Añade detalles de tu zapatilla..."${mode === 'cloud' ? ' aria-describedby="notesHint"' : ''}>${v('notes')}</textarea>`
    + (mode === 'cloud' ? `<small class="help-text" id="notesHint">${icon('people')}Tus amigos podrán leer esta nota. El precio y la fecha solo los ves tú.</small>` : '') + `</div>`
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
    + (r.list === 'wishlist' ? `<button class="button secondary" data-move="${r.id}">${icon('collection')}Mover a mi colección</button>`
      : `<button class="button secondary" data-choose-folder="${r.id}">${icon('folder')}Guardar en una colección</button>`)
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
    el.querySelector('small[role="alert"]')?.remove();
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
  const wantsNewFolder = list === 'collection' && data.get('folderId') === '__new';
  const newFolderName = (data.get('newFolderName') || '').trim().replace(/\s+/g, ' ');
  if (wantsNewFolder && folderNameProblem(newFolderName)) err('fieldFolder', folderNameProblem(newFolderName));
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
  let newFolder = null;
  if (wantsNewFolder) {
    try { newFolder = await createFolder(newFolderName); } catch (e) {
      console.error(e);
      return notify(e?.code === '23505' ? 'Ya tienes una colección con ese nombre.' : cloudErrorMessage(e), 'error');
    }
  }
  const record = {
    id: old?.id || uid(), shoeId, list,
    size,
    condition: inCollection ? condition : '',
    price: inCollection ? price : '',
    date: inCollection ? data.get('date') : '',
    notes: data.get('notes').trim(),
    folderId: newFolder ? newFolder.id : inCollection && folderById(data.get('folderId')) ? data.get('folderId') : '',
    createdAt: old?.createdAt || Date.now()
  };
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  const ok = await commit(old ? records.map(r => (r.id === old.id ? record : r)) : records.concat(record), () => upsertRow(record));
  submit.disabled = false;
  if (!ok) return;
  notify(newFolder ? `Guardada en tu nueva colección «${newFolder.name}»` : old ? 'Cambios guardados' : 'Zapatilla guardada');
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
  const payload = { exportedAt: new Date().toISOString(), user: who, folders, records: records.map(r => ({ ...r, model: catalogById(r.shoeId)?.model, folder: folderById(r.folderId)?.name || '' })) };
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
    case 'profile': html = !route[1] ? profile() : route[1] === 'edit' && !route[2] ? profileEdit() : notFoundPage(); if (route[1] && route[1] !== 'edit') page = '404'; break;
    case 'people': html = peoplePage(); break;
    case 'u': html = route[1] ? publicProfilePage(route[1]) : notFoundPage(); break;
    case 'propose': html = proposePage(); break;
    case 'notifications': html = notificationsPage(); break;
    case 'liked': html = likedPage(); break;
    case 'c': html = route[1] ? collectionPage(route[1]) : notFoundPage(); break;
    case 'review': html = reviewPage(); break;
    case '':
    case 'dashboard': html = dashboard(); page = 'dashboard'; break;
    default: html = notFoundPage(); page = '404';
  }
  if (html.includes('class="not-found"') && page !== 'u') page = '404';
  const item = page === 'item' ? records.find(x => x.id === route[1]) : null;
  nav(item ? item.list : page === 'item' ? 'collection' : page);
  $('app').innerHTML = `<div class="page">${html}</div>`;
  if (page === 'explore') updateCatalog();
  if (page === 'collection' || page === 'wishlist') updateList(page);
  if (page === 'form') updatePurchaseFields();
  if (page === 'people') { searchPeople(); refreshFriendsBlock(); }
  if ((page === 'detail' || page === 'item') && shoeForFriends(route)) refreshFriendsHave(shoeForFriends(route));

  const shoe = page === 'detail' ? catalogById(route[1]) : item ? catalogById(item.shoeId) : null;
  if (page === '404') document.querySelector('.not-found h1')?.setAttribute('tabindex', '-1');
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

function shoeForFriends(route) {
  if (route[0] === 'detail') return catalogById(route[1])?.id || '';
  if (route[0] === 'item') return records.find(x => x.id === route[1])?.shoeId || '';
  return '';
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
  if (d.shareProfile) return shareProfile(d.shareProfile);
  if (btn.hasAttribute('data-copy-link')) return copyShareLink();
  if (d.nativeShare) return nativeShare(d.nativeShare);
  if (d.downloadQr) return downloadQr(d.downloadQr);
  if (btn.hasAttribute('data-flip-photo')) { proposalFlip = !proposalFlip; return refreshProposalPhoto(); }
  if (btn.hasAttribute('data-remove-photo')) { proposalSource = null; proposalFlip = false; return refreshProposalPhoto(); }
  if (d.withdraw) return withdrawProposal(d.withdraw, btn);
  if (btn.hasAttribute('data-clear-notes')) {
    return modal(`<h2>Borrar todos los avisos</h2><p>Se borrarán todos tus avisos. No se puede deshacer.</p><div class="button-row"><button class="button secondary" data-close>Cancelar</button><button class="button danger" data-clear-notes-confirm>Borrar</button></div>`, 'Borrar todos los avisos');
  }
  if (btn.hasAttribute('data-clear-notes-confirm')) return clearNotes(btn);
  if (d.reviewAction) return reviewAction(btn);
  if (d.reviewConfirm) return reviewConfirm(btn);
  if (d.rtab) return switchReviewTab(d.rtab);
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
  if (d.folderFilter) { folderFilter = d.folderFilter === 'all' ? '' : d.folderFilter; return refresh(); }
  if (btn.hasAttribute('data-folder-new')) return folderFormModal('create', null, d.folderNew || '');
  if (d.folderRename) return folderFormModal('edit', folderById(d.folderRename));
  if (d.likeFolder) return toggleFolderLike(btn);
  if (d.folderDelete) return confirmDeleteFolder(d.folderDelete);
  if (d.folderDeleteConfirm) return doDeleteFolder(d.folderDeleteConfirm, btn);
  if (d.chooseFolder) return chooseFolderModal(d.chooseFolder);
  if (d.setFolder) {
    const folderId = d.setFolder === 'none' ? '' : d.setFolder;
    closeModal();
    return setRecordFolder(d.record, folderId).then(ok => {
      if (ok) { notify(folderId ? `Guardada en «${folderById(folderId)?.name}»` : 'Quitada de la colección'); refresh(); }
    });
  }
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
    listView[d.resetList] = { ...listView[d.resetList], brand: '', rarity: '' };
    return render();
  }
  if (btn.id === 'exportData') return exportData();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal();
  if (e.target.dataset?.rtab && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    const order = ['pending', 'approved', 'rejected'];
    const i = order.indexOf(e.target.dataset.rtab);
    return switchReviewTab(order[(i + (e.key === 'ArrowRight' ? 1 : 2)) % 3]);
  }
  if (e.target.classList?.contains('ptab') && e.target.dataset.ptab && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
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
  if (t.id === 'folderName') updateFolderPreview();
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'brandFilter') { filterState.brand = t.value; updateCatalog(); }
  if (t.id === 'rarityFilter') { filterState.rarity = t.value; updateCatalog(); }
  if (t.id === 'yearFilter') { filterState.year = t.value; updateCatalog(); }
  if (t.id === 'sortFilter') { filterState.sort = t.value; updateCatalog(); }
  if (t.name === 'list') updatePurchaseFields();
  if (t.id === 'avatarInput') onAvatarChosen(t);
  if (t.id === 'proposalInput') onProposalPhoto(t);
  if (t.id === 'coverInput') onCoverChosen(t);
  if (t.closest?.('#folderForm') && t.type === 'radio') onFolderEditorChange(t);
  if (t.id === 'folderId' && $('newFolderWrap')) {
    $('newFolderWrap').hidden = t.value !== '__new';
    if (t.value === '__new') $('newFolderName').focus();
  }
  if (t.dataset.listSort) { listView[t.dataset.listSort].sort = t.value; updateList(t.dataset.listSort); }
  if (t.dataset.listBrand) { listView[t.dataset.listBrand].brand = t.value; updateList(t.dataset.listBrand); }
  if (t.dataset.listRarity) { listView[t.dataset.listRarity].rarity = t.value; updateList(t.dataset.listRarity); }
});

// Recordar si el resumen de la colección está abierto o cerrado.
document.addEventListener('toggle', e => {
  if (e.target.classList?.contains('collection-summary')) summaryOpen = e.target.open;
}, true);

document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'authForm') handleAuth(e.target);
  if (e.target.id === 'sneakerForm') saveForm(e.target);
  if (e.target.id === 'profileForm') saveProfile(e.target);
  if (e.target.id === 'folderForm') submitFolderForm(e.target);
  if (e.target.id === 'proposeForm') submitProposal(e.target);
});

// Foto cargada → se quita el brillo de "cargando" y aparece con un fundido.
document.addEventListener('load', e => {
  const img = e.target;
  if (img.tagName === 'IMG') img.parentNode?.classList?.add('is-loaded');
}, true);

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
  if (!activeEmail || mode === 'cloud' || (e.key !== storageKey() && e.key !== foldersKey())) return;
  records = loadRecords();
  folders = loadLocalFolders();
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
    BASE_CATALOG = await loadCatalog();
    CATALOG = BASE_CATALOG;
  } catch (err) {
    console.error('ZAPS: error cargando el catálogo', err);
    showAuth();
    showStartupError();
    return;
  }
  let session = null;
  if (CLOUD) {
    try { session = await initCloud(); } catch (err) { console.error('ZAPS: no se pudo conectar con Supabase', err); }
    if (sb && !session) await loadCommunityCatalog();   // con sesión se cargan al sincronizar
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
