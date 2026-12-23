'use strict';
const $ = (id) => document.getElementById(id);

// Hover tips in the app's own style (green, rounded) instead of the system's plain grey ones.
// Anything with a title="" gets one; the title moves to data-tip so the system tip doesn't show as well.
(() => {
  const tip = Object.assign(document.createElement('div'), { className: 'tip', role: 'tooltip' });
  tip.hidden = true;
  document.body.appendChild(tip);
  let target = null;
  let timer = null;
  const hide = () => {
    clearTimeout(timer);
    target = null;
    tip.hidden = true;
  };
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest && e.target.closest('[title], [data-tip]');
    if (el === target) return;
    hide();
    if (!el) return;
    if (el.hasAttribute('title')) {
      el.dataset.tip = el.getAttribute('title');
      if (!el.hasAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', el.dataset.tip);
      el.removeAttribute('title');
    }
    if (!el.dataset.tip) return;
    target = el;
    timer = setTimeout(() => {
      if (target !== el || !el.isConnected) return;
      tip.textContent = el.dataset.tip;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      let top = r.bottom + 8;
      if (top + t.height > window.innerHeight - 8) top = r.top - t.height - 8; // no room below: show above
      tip.style.top = Math.max(8, top) + 'px';
      tip.style.left = Math.max(8, Math.min(r.left + r.width / 2 - t.width / 2, window.innerWidth - t.width - 8)) + 'px';
    }, 450);
  });
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
})();

// Spell check only where you write sentences (notes, reminders) — never names, usernames, websites or passwords.
document.querySelectorAll('input, textarea').forEach((el) => {
  if (el.dataset.spell !== 'on') el.spellcheck = false;
});

let entries = [];
let selectedId = null;
let editingId = null;
let creating = false;
let toastTimer = null;

// ---------- helpers ----------
function show(el) { el.classList.remove('hidden'); }
function hide(el) { el.classList.add('hidden'); }

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  show(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => hide(t), 2200);
}

function strength(pw) {
  if (!pw) return { score: 0, label: '' };
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 32;
  const bits = pw.length * Math.log2(pool || 1);
  if (bits < 40) return { score: 1, label: 'Weak' };
  if (bits < 60) return { score: 2, label: 'Fair' };
  if (bits < 80) return { score: 3, label: 'Good' };
  return { score: 4, label: 'Strong' };
}

// ---------- show / hide password (eye button) ----------
const EYE_OPEN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_CLOSED =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.6 3.5M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/></svg>';

function setEye(btn, visible) {
  const input = $(btn.dataset.target);
  input.type = visible ? 'text' : 'password';
  btn.innerHTML = visible ? EYE_CLOSED : EYE_OPEN;
  const label = visible ? 'Hide password' : 'Show password';
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

document.querySelectorAll('.eye-btn').forEach((btn) => {
  setEye(btn, false);
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the field
  btn.addEventListener('click', () => setEye(btn, $(btn.dataset.target).type === 'password'));
});

// ---------- lock screen ----------
let providers = [];
let lockScreenShownBefore = false;

async function showLockScreen(message, askBio) {
  // Touch ID / Windows Hello pops up by itself when the app opens (and after an idle lock, or after
  // the computer wakes up / unlocks: see onBioRetry). `askBio` says so explicitly for a lock.
  const appJustOpened = !lockScreenShownBefore;
  lockScreenShownBefore = true;
  const status = await window.api.status();
  creating = !status.exists && !status.missing;
  hide($('app-screen'));
  show($('lock-screen'));
  closeSyncModal();
  $('master').value = '';
  $('master-confirm').value = '';
  $('lock-error').textContent = message || '';
  document.querySelectorAll('.eye-btn').forEach((btn) => setEye(btn, false));
  entries = [];
  selectedId = null;

  // Synced vault that can't be found right now.
  $('missing-panel').classList.toggle('hidden', !status.missing);
  $('lock-form').classList.toggle('hidden', status.missing);
  $('connect-link').classList.toggle('hidden', !creating);
  $('lock-sync').classList.toggle('hidden', !status.sync.synced || status.missing);
  $('lock-sync').textContent = `Synced via ${status.sync.name}`;
  if (status.missing) {
    $('lock-subtitle').textContent = `We can't find your vault in ${status.sync.name}.`;
    $('missing-text').textContent = `Make sure ${status.sync.name} is running and has finished syncing on this computer, then try again. (Looking in ${status.sync.path})`;
    return;
  }

  $('lock-subtitle').textContent = creating
    ? 'Create a master password to set up your vault.'
    : 'Enter your master password to unlock.';
  $('lock-submit').textContent = creating ? 'Create vault' : 'Unlock';
  $('master-confirm-wrap').classList.toggle('hidden', !creating);
  $('create-warning').classList.toggle('hidden', !creating);
  $('create-location-wrap').classList.toggle('hidden', !creating);
  if (creating) await fillCreateLocations();
  $('master').focus();
  await updateBioButton(askBio === undefined ? appJustOpened && !message : askBio);
}

// ---------- Touch ID / Windows Hello ----------
async function updateBioButton(mayAutoPrompt) {
  hide($('bio-btn'));
  if (creating) return;
  const bio = await window.api.bioStatus();
  if (!bio.enabled || !bio.available) return;
  if (bio.needsPassword) {
    if (!$('lock-error').textContent) {
      $('lock-error').textContent =
        bio.reason === 'expired'
          ? `Enter your master password — ${bio.name} needs it once a week.`
          : bio.reason === 'reset'
            ? `Enter your master password once to get ${bio.name} working again.`
            : `Your master password changed. Enter it once to keep using ${bio.name}.`;
    }
    return;
  }
  $('bio-btn-label').textContent = `Unlock with ${bio.name}`;
  show($('bio-btn'));
  // When the app first opens, ask straight away so you can just touch the sensor —
  // but not while it's starting up hidden in the tray (it asks when you open the window instead).
  if (mayAutoPrompt && !justClosed() && (await window.api.isWindowVisible())) bioUnlock();
}

// Closing / quitting locks the vault while the window is still on its way out (a Mac leaves full screen first):
// don't pop Touch ID up for that.
let closedLockAt = 0;
const justClosed = () => Date.now() - closedLockAt < 4000;

// Opened from the tray, a notification or the Dock: offer Touch ID / Windows Hello right away.
window.api.onShown(() => {
  if (justClosed()) return;
  if (!$('lock-screen').classList.contains('hidden') && !creating && !bioBusy) updateBioButton(true);
});

// The computer woke up or was unlocked while this lock screen is showing: ask for Touch ID / Windows Hello now.
window.api.onBioRetry(() => {
  if (!$('lock-screen').classList.contains('hidden') && !creating && !bioBusy && !justClosed()) updateBioButton(true);
});

let bioBusy = false;
async function bioUnlock() {
  if (bioBusy) return;
  bioBusy = true;
  const btn = $('bio-btn');
  btn.disabled = true;
  $('lock-error').textContent = '';
  try {
    const res = await window.api.bioUnlock();
    if (res.ok) return openApp();
    if (res.needsPassword) {
      hide(btn);
      $('lock-error').textContent = res.error;
      $('master').focus();
    }
    // cancelled: just leave both options on screen
  } finally {
    btn.disabled = false;
    bioBusy = false;
  }
}

$('bio-btn').addEventListener('click', bioUnlock);

async function renderBio() {
  const bio = await window.api.bioStatus();
  $('bio-card').classList.toggle('hidden', !bio.available);
  if (!bio.available) return;
  $('bio-card-title').textContent = `Unlock with ${bio.name}`;
  const what = bio.platform === 'darwin' ? 'your fingerprint' : 'your fingerprint, face or PIN';
  if (bio.enabled) {
    $('bio-where').textContent = `${bio.name} is on`;
    $('bio-detail').textContent = `Unlock with ${what}. You'll still be asked for your master password once a week.`;
    $('bio-toggle').textContent = 'Turn off';
    $('bio-toggle').classList.remove('primary');
  } else {
    $('bio-where').textContent = `${bio.name} is off`;
    $('bio-detail').textContent = `Unlock Password Vault with ${what} instead of typing your master password.`;
    $('bio-toggle').textContent = 'Turn on';
    $('bio-toggle').classList.add('primary');
  }
  $('bio-toggle').dataset.enabled = bio.enabled ? '1' : '';
  $('bio-toggle').dataset.name = bio.name;
}

$('bio-toggle').addEventListener('click', async () => {
  const name = $('bio-toggle').dataset.name;
  if ($('bio-toggle').dataset.enabled) {
    await window.api.bioDisable();
    toast(`${name} turned off`);
    return renderBio();
  }
  $('bio-modal-title').textContent = `Turn on ${name}`;
  $('bio-modal-text').textContent = `Enter your master password. ${name} will then ask you to confirm it's you.`;
  $('bio-pw').value = '';
  $('bio-error').textContent = '';
  setEye(document.querySelector('[data-target="bio-pw"]'), false);
  show($('bio-modal'));
  $('bio-pw').focus();
});

function closeBioModal() {
  hide($('bio-modal'));
  $('bio-pw').value = '';
}
$('bio-cancel').addEventListener('click', closeBioModal);
$('bio-modal').addEventListener('mousedown', (e) => {
  if (e.target === $('bio-modal')) closeBioModal();
});

$('bio-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('bio-submit');
  btn.disabled = true;
  btn.textContent = 'Waiting…';
  try {
    const res = await window.api.bioEnable($('bio-pw').value);
    if (!res.ok) {
      $('bio-error').textContent = res.error;
      return;
    }
    closeBioModal();
    await afterRepaint();
    await renderBio();
    toast(`${$('bio-toggle').dataset.name} is on`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Turn on';
  }
});

async function fillCreateLocations() {
  providers = await window.api.syncProviders();
  const select = $('create-location');
  select.replaceChildren();
  const add = (value, label) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    select.appendChild(o);
  };
  add('', 'This computer only');
  providers.forEach((p, i) => add(String(i), `${p.name} — sync with my other computers`));
  add('other', 'Another synced folder…');
}

$('create-location').addEventListener('change', async () => {
  if ($('create-location').value !== 'other') return;
  const folder = await window.api.syncChooseFolder();
  if (!folder) return ($('create-location').value = '');
  providers.push({ id: 'folder', name: folder.split(/[\\/]/).pop() || folder, path: folder });
  const o = document.createElement('option');
  o.value = String(providers.length - 1);
  o.textContent = `${folder} — sync with my other computers`;
  $('create-location').insertBefore(o, $('create-location').lastElementChild);
  $('create-location').value = o.value;
});

$('lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('master').value;
  const btn = $('lock-submit');
  $('lock-error').textContent = '';

  if (creating) {
    if (pw.length < 8) return ($('lock-error').textContent = 'Use at least 8 characters (longer is better).');
    if (pw !== $('master-confirm').value) return ($('lock-error').textContent = 'Passwords do not match.');
  }

  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = creating ? 'Creating…' : 'Unlocking…';
  try {
    let res;
    if (creating) {
      const choice = $('create-location').value;
      const provider = choice && choice !== 'other' ? providers[Number(choice)] : null;
      res = await window.api.create(pw, provider ? provider.path : undefined);
      if (res.existing) {
        // A vault is already in that cloud drive (set up on another computer): unlock that one.
        res = await window.api.unlock(pw);
        if (!res.ok) {
          await showLockScreen(`You already have a vault in ${provider.name}. Unlock it with the master password you chose on your other computer.`);
          return;
        }
        toast(`Connected to your vault in ${provider.name}`);
      }
    } else {
      res = await window.api.unlock(pw);
    }
    if (!res.ok) {
      $('lock-error').textContent = res.error;
      $('master').select();
      return;
    }
    await openApp();
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
});

$('connect-link').addEventListener('click', () => openSyncModal('connect'));
$('missing-retry').addEventListener('click', () => showLockScreen());
$('missing-find').addEventListener('click', () => openSyncModal('connect'));
$('missing-local').addEventListener('click', async () => {
  const sure = await ask({
    title: 'Start a new vault here?',
    text: 'This starts a brand-new, empty vault on this computer. Your synced vault stays where it is, and you can connect to it again later.',
    ok: 'Start new vault',
    input: false,
  });
  if (!sure) return;
  await window.api.syncUseLocal();
  showLockScreen();
});

// ---------- sync pop-up (connect to an existing vault, or turn sync on) ----------
let syncMode = null; // 'connect' | 'enable'
let syncChoice = null; // folder path

// Wait until the screen has actually been redrawn (two animation frames).
const afterRepaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

function closeSyncModal() {
  hide($('sync-modal'));
  syncMode = null;
}

function initials(name) {
  return name.replace(/\(.*\)/, '').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
}

function providerButton(name, detail, folder, iconText) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'provider';
  b.setAttribute('role', 'radio');
  const icon = document.createElement('span');
  icon.className = 'provider-icon';
  icon.textContent = iconText;
  const text = document.createElement('span');
  const n = document.createElement('span');
  n.className = 'provider-name';
  n.textContent = name;
  const p = document.createElement('span');
  p.className = 'provider-path';
  p.textContent = detail;
  text.append(n, p);
  b.append(icon, text);
  b.addEventListener('click', () => selectProvider(b, folder));
  return b;
}

function selectProvider(btn, folder) {
  document.querySelectorAll('#sync-modal .provider').forEach((x) => {
    x.classList.toggle('selected', x === btn);
    x.setAttribute('aria-checked', String(x === btn));
  });
  syncChoice = folder;
  $('sync-error').textContent = '';
  $('sync-submit').disabled = false;
}

async function openSyncModal(mode) {
  syncMode = mode;
  syncChoice = null;
  const connect = mode === 'connect';
  $('sync-modal-title').textContent = connect ? 'Connect to your vault' : 'Sync with your other computers';
  $('sync-modal-text').textContent = connect
    ? 'Choose the cloud drive where your other computer keeps Password Vault. You’ll then unlock it with the same master password.'
    : 'Your vault will be kept in a “Password Vault” folder in the cloud drive you choose. It stays encrypted — the cloud company can’t read it.';
  $('sync-submit').textContent = connect ? 'Connect' : 'Start syncing';
  $('sync-submit').disabled = true;
  $('sync-error').textContent = '';
  $('sync-pw').value = '';
  setEye(document.querySelector('[data-target="sync-pw"]'), false);
  $('sync-pw-wrap').classList.toggle('hidden', connect);
  hide($('sync-bio'));
  if (!connect) {
    // Offer Touch ID / Windows Hello instead of typing the master password, when it's on.
    window.api.bioStatus().then((bio) => {
      if (syncMode !== 'enable' || !bio.available || !bio.enabled || bio.needsPassword) return;
      $('sync-bio').dataset.name = bio.name;
      $('sync-bio-label').textContent = `Use ${bio.name} instead`;
      $('sync-pw').placeholder = `Confirm it's you — or use ${bio.name}`;
      show($('sync-bio'));
    });
    $('sync-pw').placeholder = "Confirm it's you";
  }
  $('provider-other-path').textContent = 'Any folder your cloud app keeps in sync';
  $('provider-other').classList.remove('selected');

  const list = $('provider-list');
  list.replaceChildren();
  providers = await window.api.syncProviders();
  if (!providers.length) {
    const p = document.createElement('p');
    p.className = 'provider-empty';
    p.textContent = 'No cloud drives found on this computer. Install iCloud, OneDrive, Google Drive or Dropbox and sign in — or choose a synced folder yourself below.';
    list.appendChild(p);
  }
  const ICONS = { icloud: 'iC', onedrive: 'OD', 'onedrive-work': 'OD', gdrive: 'GD', dropbox: 'DB' };
  for (const p of providers) list.appendChild(providerButton(p.name, p.path, p.path, ICONS[p.id] || initials(p.name)));
  show($('sync-modal'));
}

$('provider-other').addEventListener('click', async () => {
  const folder = await window.api.syncChooseFolder();
  if (!folder) return;
  $('provider-other-path').textContent = folder;
  selectProvider($('provider-other'), folder);
});

$('sync-cancel').addEventListener('click', closeSyncModal);
$('sync-modal').addEventListener('mousedown', (e) => {
  if (e.target === $('sync-modal')) closeSyncModal();
});

$('sync-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!syncChoice) return ($('sync-error').textContent = 'Choose where your vault should be kept.');
  const btn = $('sync-submit');
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = syncMode === 'connect' ? 'Connecting…' : 'Setting up…';
  try {
    if (syncMode === 'connect') {
      const res = await window.api.syncConnect(syncChoice);
      if (!res.ok) {
        $('sync-error').textContent =
          'No Password Vault found there yet. On your other computer, open Settings → Sync and choose this cloud drive, then wait a minute for it to sync here.';
        return;
      }
      closeSyncModal();
      await showLockScreen();
      toast(`Found your vault in ${res.where.name}. Unlock it with that vault’s master password.`);
    } else {
      if (!$('sync-pw').value) {
        return ($('sync-error').textContent = $('sync-bio').classList.contains('hidden')
          ? 'Enter your master password to confirm.'
          : `Enter your master password, or use ${$('sync-bio').dataset.name} below.`);
      }
      await enableSync(false);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
});

// Turn sync on, confirming with the typed master password or Touch ID / Windows Hello.
async function enableSync(useBiometric) {
  const currentPw = useBiometric ? null : $('sync-pw').value;
  let res = await window.api.syncEnable(syncChoice, currentPw, useBiometric);
  $('sync-pw').value = '';
  if (!res.ok && res.differentPassword) {
    // That folder's vault was set up with a different master password. Say what joining it means,
    // and have them type that vault's password.
    const folder = syncChoice;
    hide($('sync-modal'));
    const typed = await ask({
      title: 'This vault has a different master password',
      text:
        'The vault in that folder was set up with a different master password from the one you use here. ' +
        'Type that vault’s master password to connect. Your logins from this computer will be combined into it, ' +
        'and from now on you’ll unlock Password Vault on this computer with that password instead of your current one. ' +
        'If you later switch to a folder whose vault has another password, it will change again.',
      placeholder: 'Master password for the vault in that folder',
      password: true,
      ok: 'Connect and change password',
      validate: async (pw) => {
        if (!pw) return 'Type the master password for the vault in that folder.';
        res = await window.api.syncEnable(folder, currentPw, false, pw);
        if (res.ok || res.locked) return null;
        return res.error || 'That isn’t the master password for the vault in that folder.';
      },
    });
    if (!typed) {
      show($('sync-modal'));
      $('sync-error').textContent = 'Not connected. Your vault and master password haven’t changed.';
      return;
    }
    if (res.locked) return;
  }
  if (!res.ok) {
    if (res.cancelled || res.locked) return;
    if (res.needsPassword) {
      hide($('sync-bio'));
      $('sync-pw').focus();
    }
    $('sync-error').textContent = res.error;
    return;
  }
  closeSyncModal();
  await afterRepaint(); // let the pop-up and its blur disappear before the card changes size
  await refreshEntries();
  await renderSync(res.status);
  if (res.passwordChanged) {
    await ask({
      title: 'Your master password has changed',
      text:
        `This computer now uses the vault in ${res.status.name}, so your master password here is now that vault’s password — ` +
        'the one you just typed. Your old master password won’t unlock Password Vault any more. ' +
        'Your logins from this computer were combined into it.',
      input: false,
      cancel: false,
      ok: 'Got it',
    });
  }
  toast(`Syncing via ${res.status.name}`);
}

$('sync-bio').addEventListener('click', async () => {
  if (!syncChoice) return ($('sync-error').textContent = 'Choose where your vault should be kept.');
  $('sync-error').textContent = '';
  const btn = $('sync-bio');
  btn.disabled = true;
  try {
    await enableSync(true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- Background & startup (Settings) ----------
async function renderBackground(p) {
  p = p || (await window.api.getPrefs());
  const mac = p.platform === 'darwin';
  $('bg-keep-title').textContent = mac ? 'Keep running in the menu bar' : 'Keep running in the system tray';
  $('bg-keep-text').textContent = `When you close the window, Password Vault locks and stays in the ${mac ? 'menu bar' : 'tray'}, so it can keep checking for updates and notify you.`;
  $('bg-login-text').textContent = !p.installed
    ? 'Only available in the installed app.'
    : mac && p.openAtLogin && p.keepRunning && p.loginStatus === 'requires-approval'
      ? 'Almost there: macOS is waiting for you to allow it. Open System Settings → General → Login Items & Extensions and turn on Password Vault.'
      : `Starts quietly in the ${mac ? 'menu bar' : 'tray'}, so you get update notifications even if you don't open it.`;
  if (Number.isInteger(p.revealSeconds) && p.revealSeconds !== revealSeconds) {
    revealSeconds = p.revealSeconds;
    renderReveal();
  }
  $('bg-keep').checked = p.keepRunning;
  $('bg-auto').checked = p.autoInstall;
  $('bg-auto-where').textContent = mac ? 'menu bar' : 'tray';
  $('bg-login').checked = p.keepRunning && p.openAtLogin;
  // Starting at sign-in only makes sense while it can stay running in the background.
  $('bg-login').disabled = !p.keepRunning || !p.installed;
  $('bg-login').closest('.switch-row').classList.toggle('disabled', $('bg-login').disabled);
}
$('bg-keep').addEventListener('change', async () => {
  const p = await window.api.setPref('keepRunning', $('bg-keep').checked);
  renderBackground(p);
  toast(p.keepRunning ? 'Password Vault will keep running when you close the window' : 'Closing the window will quit Password Vault');
});
// ---------- text size (zoom) ----------
// Ctrl / ⌘ and + - 0 are handled by the main process; this is the Settings card, the page's idea of the zoom (the
// Mac title bar needs it), and Ctrl + mouse wheel / trackpad pinch.
let zoomNow = 1;
function renderZoom(z) {
  zoomNow = z;
  $('zoom-value').textContent = `${Math.round(z * 100)}%`;
  $('zoom-out').disabled = z <= 0.6 + 0.001;
  $('zoom-in').disabled = z >= 2 - 0.001;
  $('zoom-reset').disabled = Math.abs(z - 1) < 0.001;
  document.documentElement.style.setProperty('--zoom', String(z));
  document.documentElement.style.setProperty('--zoom-inv', String(1 / z));
}
document.querySelector('.zoom-key').textContent = window.api.platform === 'darwin' ? '⌘' : 'Ctrl';
window.api.getZoom().then(renderZoom);
window.api.onZoom(renderZoom);
$('zoom-in').addEventListener('click', () => window.api.stepZoom(1));
$('zoom-out').addEventListener('click', () => window.api.stepZoom(-1));
$('zoom-reset').addEventListener('click', () => window.api.setZoom(1));
let zoomWheel = 0;
window.addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomWheel += e.deltaY;
    if (Math.abs(zoomWheel) < 40) return;
    window.api.stepZoom(zoomWheel < 0 ? 1 : -1);
    zoomWheel = 0;
  },
  { passive: false }
);

// ---------- Settings → Showing passwords: how long Show stays shown ----------
let revealSeconds = 30; // 0 = until you hide it yourself
const REVEAL_PRESETS = [0, 30, 60, 180, 300];
let revealCustomOpen = false;
function describeSeconds(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return [h && unit(h, 'hour'), m && unit(m, 'minute'), sec && unit(sec, 'second')].filter(Boolean).join(' ');
}
const wheels = () => [...document.querySelectorAll('#reveal-custom .wheel')].map((w) => ({ el: w, input: w.querySelector('.wheel-input'), part: w.dataset.part }));
const wheelValue = (input) => Math.max(0, Math.min(Number(input.max), parseInt(input.value, 10) || 0));
function wheelSeconds() {
  const v = Object.fromEntries(wheels().map((w) => [w.part, wheelValue(w.input)]));
  return v.h * 3600 + v.m * 60 + v.s;
}
function fillWheels(seconds) {
  const parts = { h: Math.floor(seconds / 3600), m: Math.floor((seconds % 3600) / 60), s: seconds % 60 };
  for (const w of wheels()) w.input.value = String(parts[w.part]);
}
function renderReveal(keepWheels) {
  const isPreset = REVEAL_PRESETS.includes(revealSeconds);
  const custom = revealCustomOpen || !isPreset;
  for (const b of document.querySelectorAll('#reveal-choices [data-sec]')) {
    const on = b.dataset.sec === 'custom' ? custom : !custom && Number(b.dataset.sec) === revealSeconds;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  }
  $('reveal-custom').classList.toggle('hidden', !custom);
  if (custom && !keepWheels && revealSeconds > 0) fillWheels(revealSeconds);
  $('reveal-summary').textContent = revealSeconds
    ? `A shown password hides itself again after ${describeSeconds(revealSeconds)}.`
    : 'A shown password stays shown until you press Hide or the vault locks.';
}
async function setReveal(seconds, keepWheels) {
  revealSeconds = seconds;
  renderReveal(keepWheels);
  await window.api.setPref('revealSeconds', seconds);
}
$('reveal-choices').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sec]');
  if (!b) return;
  if (b.dataset.sec === 'custom') {
    revealCustomOpen = true;
    if (!wheelSeconds() || REVEAL_PRESETS.includes(revealSeconds)) {
      if (revealSeconds === 0) fillWheels(60); // unlimited → start the wheels at one minute
      else fillWheels(revealSeconds);
    }
    return setReveal(wheelSeconds() || 60);
  }
  revealCustomOpen = false;
  setReveal(Number(b.dataset.sec));
});
// The custom time: hours, minutes and seconds, each a little wheel (scroll over it, click ▲ ▼, or type).
function changeWheel(w, dir) {
  const max = Number(w.input.max);
  let v = wheelValue(w.input) + dir;
  if (v > max) v = 0; // round and round, like a clock
  if (v < 0) v = max;
  w.input.value = String(v);
  wheelChanged();
}
function wheelChanged() {
  const total = wheelSeconds();
  if (total < 1) {
    $('reveal-summary').textContent = 'Choose at least 1 second.';
    return;
  }
  revealCustomOpen = true;
  setReveal(total, true);
}
for (const w of wheels()) {
  let carry = 0;
  w.el.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      carry += e.deltaY;
      if (Math.abs(carry) < 40) return; // trackpads send many tiny scrolls
      changeWheel(w, carry < 0 ? 1 : -1);
      carry = 0;
    },
    { passive: false }
  );
  w.el.querySelectorAll('.wheel-step').forEach((b) => b.addEventListener('click', () => changeWheel(w, Number(b.dataset.dir))));
  w.input.addEventListener('input', wheelChanged);
  w.input.addEventListener('change', () => {
    w.input.value = String(wheelValue(w.input)); // tidy what was typed (e.g. 75 minutes → 59)
    wheelChanged();
  });
}
window.api.getPrefs().then((p) => {
  if (Number.isInteger(p.revealSeconds)) revealSeconds = p.revealSeconds;
  renderReveal();
});

$('bg-auto').addEventListener('change', async () => {
  const p = await window.api.setPref('autoInstall', $('bg-auto').checked);
  renderBackground(p);
  toast(p.autoInstall ? 'Updates will install by themselves' : 'You’ll choose when to install updates');
});
$('bg-login').addEventListener('change', async () => {
  const p = await window.api.setPref('openAtLogin', $('bg-login').checked);
  renderBackground(p);
  toast(p.openAtLogin ? 'Password Vault will open when you sign in' : "Password Vault won't open when you sign in");
});

// ---------- sync section in Settings ----------
function timeAgo(iso) {
  if (!iso) return 'not yet';
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(iso).toLocaleString();
}

async function renderSync(status) {
  const s = status || (await window.api.syncStatus());
  $('sync-where').textContent = s.synced ? `Syncing via ${s.name}` : 'This computer only';
  $('sync-detail').textContent = s.synced
    ? `Last synced ${timeAgo(s.lastSync)} ·`
    : 'Turn on sync to use the same passwords on your other computers.';
  $('sync-path').textContent = s.folder;
  $('sync-path').title = s.folder;
  $('sync-path').classList.toggle('hidden', !s.synced);
  $('sync-open-folder').classList.toggle('hidden', !s.synced);
  $('sync-now').classList.toggle('hidden', !s.synced);
  $('sync-setup').textContent = s.synced ? 'Change folder' : 'Set up sync';
  $('sync-stop').classList.toggle('hidden', !s.synced);
  $('sync-how').classList.toggle('hidden', !s.synced);
  renderNotify();
}

// ---------- Notifications (Settings) ----------
async function renderNotify(state) {
  const s = state || (await window.api.notifyGet());
  document.querySelectorAll('[data-notify]').forEach((box) => (box.checked = !!s.prefs[box.dataset.notify]));
  // Password changes only come from other computers, so those switches need sync.
  document.querySelectorAll('.notify-change').forEach((row) => row.classList.toggle('hidden', !s.synced));
  $('notify-intro').textContent = s.synced
    ? 'Choose what Password Vault tells you about. Notifications still arrive while the window is closed or the vault is locked.'
    : 'Choose what Password Vault tells you about. Turn on sync to also hear about changes from your other computers.';
  $('notify-scope-wrap').classList.toggle('hidden', !s.synced);
  document.querySelectorAll('[data-scope]').forEach((b) => {
    const on = b.dataset.scope === s.scope;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  $('notify-scope-text').textContent =
    s.scope === 'all'
      ? 'Changes here apply to every computer that syncs this vault, unless a computer is set to “Only this computer”.'
      : 'These choices are for this computer only. Your other computers keep their own.';
}

const NOTIFY_NAMES = { added: 'new passwords', updated: 'changed passwords', deleted: 'deleted passwords', updates: 'app updates' };
document.querySelectorAll('[data-notify]').forEach((box) =>
  box.addEventListener('change', async () => {
    const s = await window.api.notifySet(box.dataset.notify, box.checked);
    if (s.locked) return;
    renderNotify(s);
    const where = s.synced && s.scope === 'all' ? ' on all your computers' : '';
    toast(`Notifications for ${NOTIFY_NAMES[box.dataset.notify]} ${box.checked ? 'on' : 'off'}${where}`);
  })
);
document.querySelectorAll('[data-scope]').forEach((b) =>
  b.addEventListener('click', async () => {
    const s = await window.api.notifyScope(b.dataset.scope);
    if (s.locked) return;
    renderNotify(s);
    toast(s.scope === 'all' ? 'These choices now apply to all your computers' : 'This computer now keeps its own choices');
  })
);
// Another computer added, edited (incl. icons) or deleted a login, or changed folders: say so inside the app too.
window.api.onRemoteChanges((msg) => {
  if (!$('app-screen').classList.contains('hidden')) toast(msg);
});

// Another computer changed the shared choices.
window.api.onNotifyChanged((s) => {
  if (!$('settings-pane').classList.contains('hidden')) renderNotify(s);
});
$('sync-setup').addEventListener('click', () => openSyncModal('enable'));
$('sync-open-folder').addEventListener('click', () => window.api.syncShowFolder());
$('sync-now').addEventListener('click', async () => {
  const b = $('sync-now');
  b.disabled = true;
  b.textContent = 'Syncing…';
  try {
    const status = await window.api.syncNow();
    await refreshEntries();
    renderSync(status);
    toast('Synced with your other computers');
  } finally {
    b.disabled = false;
    b.textContent = 'Sync now';
  }
});
$('sync-stop').addEventListener('click', async () => {
  const sure = await ask({
    title: 'Stop syncing?',
    text: 'A copy of your vault will be kept on this computer only. Your other computers keep using the copy in the cloud drive.',
    ok: 'Stop syncing',
    danger: true,
    input: false,
  });
  if (!sure) return;
  const res = await window.api.syncDisable();
  if (res.ok) {
    await renderSync(res.status);
    toast('Sync turned off on this computer');
  }
});

window.api.onSyncStatus((s) => {
  if (!$('settings-pane').classList.contains('hidden')) renderSync(s);
});

// Changes arrived from another computer.
// Fetch logins and folders together (folders can be empty, so they're stored separately).
let allFolders = [];
async function loadData() {
  [entries, allFolders] = await Promise.all([window.api.list(), window.api.folders()]);
}

async function refreshEntries() {
  await loadData();
  renderList();
  const editing = !$('edit-pane').classList.contains('hidden');
  if (selectedId && !entries.some((e) => e.id === selectedId)) {
    selectedId = null;
    if (!editing) showPane(null);
  } else if (selectedId && !$('view-pane').classList.contains('hidden')) {
    selectEntry(selectedId);
  }
}
window.api.onChanged(() => {
  if ($('app-screen').classList.contains('hidden')) return;
  refreshEntries();
});

// ---------- main app ----------
async function openApp() {
  hide($('lock-screen'));
  show($('app-screen'));
  await loadData();
  $('search').value = '';
  renderList();
  showPane(null);
  showSavedNotice();
}

function sortedFiltered() {
  const q = $('search').value.trim().toLowerCase();
  return entries
    .filter((e) => !q || [e.title, e.username, e.url, e.folder || '', ...(e.subsites || []).flatMap((s) => [s.url, s.description])].some((v) => v.toLowerCase().includes(q)))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
}

// ---------- login icons ----------
const BRANDS = window.BRAND_ICONS || [];
const brandById = new Map(BRANDS.map((b) => [b.id, b]));
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
for (const b of BRANDS) for (const a of b.alias || []) if (!brandById.has(a)) brandById.set(a, b); // e.g. td.com → TD Bank
// The library holds every logo (to search and choose), but only the common ones (`a`) are used for the automatic
// logo, so an everyday word as a login's name never picks a logo by accident.
const autoBrands = BRANDS.filter((b) => b.a);
const autoById = new Map(autoBrands.map((b) => [b.id, b]));
for (const b of autoBrands) for (const a of b.alias || []) if (!autoById.has(a)) autoById.set(a, b);
const autoByName = new Map(autoBrands.map((b) => [squash(b.title), b]));
// Long, distinctive names (8+ letters, like "Tailscale") are safe to match by name even when they aren't in the
// everyday set: an ordinary word is very unlikely to be a login's name by accident.
const LONG_NAME = 8;
const longByName = new Map();
for (const b of BRANDS) {
  const key = squash(b.title);
  if (key.length >= LONG_NAME && !autoByName.has(key) && !longByName.has(key)) longByName.set(key, b);
}

// Without a chosen icon, show a known logo when the name or website matches one (e.g. "GitHub", "netflix.com").
// Spaces and punctuation don't matter ("tail scale" finds Tailscale), and neither do extra words after a long name
// ("Tailscale admin").
function autoBrand(entry) {
  const title = squash(entry.title);
  const byTitle = autoByName.get(title) || autoById.get(title) || longByName.get(title);
  if (byTitle) return byTitle;
  const words = String(entry.title || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const key = words.slice(0, n).join('');
    if (key.length >= LONG_NAME && (autoByName.get(key) || autoById.get(key) || longByName.get(key))) return autoByName.get(key) || autoById.get(key) || longByName.get(key);
  }
  let host = '';
  try {
    host = new URL(/^https?:\/\//i.test(entry.url) ? entry.url : 'https://' + entry.url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
  const name = host.split('.').slice(-2, -1)[0];
  return name ? autoById.get(name) || autoByName.get(name) || (name.length >= LONG_NAME ? longByName.get(name) : null) || null : null;
}

// Light brand colours (e.g. Snapchat yellow) get a dark logo; dark ones get a white logo.
function contrastOn(hex) {
  const n = parseInt(hex, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? '#1a2213' : '#ffffff';
}

function brandTile(brand) {
  const div = document.createElement('div');
  div.className = 'avatar brand-logo';
  div.style.background = '#' + brand.hex;
  div.title = brand.title;
  if (brand.img) {
    // the brand's real logo (a small picture stored in the app), filling the tile
    div.classList.add('brand-img');
    const img = document.createElement('img');
    img.src = 'data:image/png;base64,' + brand.img;
    img.alt = '';
    img.draggable = false;
    div.style.background = '#fff';
    div.appendChild(img);
    return div;
  }
  if (brand.text) {
    // a lettered badge for brands with no drawn logo (e.g. SoFi, Capital One)
    div.classList.add('brand-badge', 'len-' + Math.min(brand.text.length, 4));
    div.style.color = contrastOn(brand.hex);
    div.textContent = brand.text;
    return div;
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', brand.path);
  p.setAttribute('fill', contrastOn(brand.hex));
  svg.appendChild(p);
  div.appendChild(svg);
  div.title = brand.title;
  return div;
}

/** The little picture for a login: chosen logo / emoji / image, else a matching logo, else the first letter. */
function avatarFor(entry, icon = entry.icon) {
  if (icon && icon.type === 'brand' && brandById.has(icon.id)) return brandTile(brandById.get(icon.id));
  if (icon && icon.type === 'emoji') {
    const div = document.createElement('div');
    div.className = 'avatar emoji';
    div.textContent = icon.value;
    return div;
  }
  if (icon && icon.type === 'image') {
    const div = document.createElement('div');
    div.className = 'avatar image';
    const img = document.createElement('img');
    img.src = icon.data;
    img.alt = '';
    div.appendChild(img);
    return div;
  }
  if (entry.kind === 'note' && (!icon || icon.type !== 'letter')) {
    // a note with no chosen icon gets a little page
    const div = document.createElement('div');
    div.className = 'avatar note-glyph';
    div.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h7.5L19 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z"/><path d="M14.5 3.5V8H19M9 12.5h6M9 16h6"/></svg>';
    return div;
  }
  if (!icon || icon.type !== 'letter') {
    const auto = autoBrand(entry);
    if (auto) return brandTile(auto);
  }
  const div = document.createElement('div');
  div.className = 'avatar';
  div.textContent = ((entry.title || '').trim()[0] || '?').toUpperCase();
  return div;
}

// ---------- sidebar: logins, grouped into folders ----------
let collapsedFolders = new Set();
try {
  collapsedFolders = new Set(JSON.parse(localStorage.getItem('pv-collapsed-folders') || '[]'));
} catch {
  /* storage unavailable */
}
function saveCollapsed() {
  try {
    localStorage.setItem('pv-collapsed-folders', JSON.stringify([...collapsedFolders]));
  } catch {
    /* storage unavailable */
  }
}

const ICON = {
  folderPlus:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 10.5v5M9.5 13h5"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
  key: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16 6l3 3M14 8l2 2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  note: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h7.5L19 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z"/><path d="M14.5 3.5V8H19M9 12.5h6M9 16h6"/></svg>',
  pen: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  open: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  bell: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  out: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-2"/></svg>',
};

// ---------- floating menu (right-click, folder click, sidebar click) ----------
function popupMenu(x, y, items, opts = {}) {
  const menu = $('ctx-menu');
  menu.replaceChildren();
  for (const it of items) {
    if (it === '-') {
      menu.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
      continue;
    }
    if (it.label && !it.run) {
      menu.appendChild(Object.assign(document.createElement('div'), { className: 'menu-label', textContent: it.label }));
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'menu-option' + (it.danger ? ' danger' : '') + (it.selected ? ' selected' : '');
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    if (it.icon) b.insertAdjacentHTML('afterbegin', it.icon);
    if (it.depth) b.prepend(menuIndent(it.depth));
    b.appendChild(Object.assign(document.createElement('span'), { className: 'label', textContent: it.text }));
    if (it.selected) b.appendChild(Object.assign(document.createElement('span'), { className: 'check', textContent: '✓' }));
    b.addEventListener('click', () => {
      closeMenu();
      it.run();
    });
    menu.appendChild(b);
  }
  show(menu);
  // keep it on screen
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
  // (the text-editing menu leaves the cursor where it is, so Cut / Copy / Paste act on the right text)
  const first = menu.querySelector('button:not(:disabled)');
  if (first && !opts.noFocus) first.focus({ preventScroll: true });
}
function closeMenu() {
  hide($('ctx-menu'));
}
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#ctx-menu')) closeMenu();
  if (!e.target.closest('.select-wrap')) closeFolderPicker();
});
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);
$('entry-list').addEventListener('scroll', closeMenu);

// ---------- small pop-up: name a folder / confirm ----------
// password: a hidden master-password field; validate may be async (the pop-up stays open while it shows an error);
// cancel: false for a notice with only one button.
function ask({ title, text, value = '', placeholder = '', ok, danger = false, input = true, password = false, cancel = 'Cancel', validate }) {
  return new Promise((resolve) => {
    $('ask-title').textContent = title;
    $('ask-text').textContent = text || '';
    $('ask-text').classList.toggle('hidden', !text);
    $('ask-input').classList.toggle('hidden', !input);
    $('ask-input').type = password ? 'password' : 'text';
    $('ask-input').maxLength = password ? 1024 : 60;
    $('ask-input').value = value;
    $('ask-input').placeholder = placeholder;
    $('ask-error').textContent = '';
    $('ask-ok').textContent = ok;
    $('ask-ok').disabled = false;
    $('ask-ok').classList.toggle('danger-fill', danger);
    $('ask-cancel').textContent = cancel || 'Cancel';
    $('ask-cancel').classList.toggle('hidden', cancel === false);
    show($('ask-modal'));
    if (input) {
      $('ask-input').focus();
      $('ask-input').select();
    } else $('ask-ok').focus();
    const finish = (val) => {
      hide($('ask-modal'));
      $('ask-form').onsubmit = null;
      $('ask-cancel').onclick = null;
      $('ask-input').value = '';
      askCancel = null;
      resolve(val);
    };
    askCancel = cancel === false ? null : () => finish(null);
    $('ask-cancel').onclick = () => finish(null);
    $('ask-form').onsubmit = async (e) => {
      e.preventDefault();
      if ($('ask-ok').disabled) return;
      const v = !input ? true : password ? $('ask-input').value : $('ask-input').value.trim();
      $('ask-ok').disabled = true;
      let err = null;
      try {
        err = validate ? await validate(v) : null;
      } finally {
        $('ask-ok').disabled = false;
      }
      if (err) {
        $('ask-error').textContent = err;
        if (password) $('ask-input').select();
        return;
      }
      finish(v);
    };
  });
}
let askCancel = null;
$('ask-modal').addEventListener('mousedown', (e) => {
  if (e.target === $('ask-modal') && askCancel) askCancel();
});

// ---------- folder actions ----------
const sameName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0;

// Folders can sit inside folders; each is known by its path, e.g. "Banking/Personal".
const SEP = '/';
const leafName = (p) => p.split(SEP).pop();
const parentOf = (p) => (p.includes(SEP) ? p.slice(0, p.lastIndexOf(SEP)) : '');
const depthOf = (p) => p.split(SEP).length - 1;
const insideOf = (p, folder) => p === folder || p.startsWith(folder + SEP);
const folderLabel = (p) => p.split(SEP).join(' › ');
const childPath = (parent, name) => (parent ? parent + SEP + name : name);
// Parents before children, each level alphabetical.
function treeOrder(paths) {
  return [...paths].sort((a, b) => {
    const x = a.split(SEP);
    const y = b.split(SEP);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const c = x[i].localeCompare(y[i], undefined, { sensitivity: 'base' });
      if (c) return c;
    }
    return x.length - y.length;
  });
}
const menuIndent = (depth) => Object.assign(document.createElement('span'), { className: 'menu-indent', style: `width:${depth * 14}px` });
// A folder name that would clash with another folder next to it.
const takenIn = (parent, name, except) => allFolders.some((f) => f !== except && parentOf(f) === parent && sameName(leafName(f), name));
const checkFolderName = (parent, except) => (v) =>
  !v ? 'Give the folder a name.' : v.includes(SEP) ? 'A folder name can’t contain “/”.' : takenIn(parent, v, except) ? 'There’s already a folder with that name here.' : null;

async function newFolder(thenMove, parent = '') {
  const name = await ask({
    title: parent ? `New folder inside “${leafName(parent)}”` : 'New folder',
    text: parent
      ? `It goes inside “${folderLabel(parent)}”. Drag logins or other folders onto it to add them.`
      : 'Group logins together, e.g. all your Google accounts. Drag logins (or other folders) onto the folder to add them.',
    placeholder: 'Folder name, e.g. Google accounts',
    ok: 'Create folder',
    validate: checkFolderName(parent),
  });
  if (!name) return null;
  const res = await window.api.addFolder(name, parent);
  if (res && res.locked) return null;
  collapsedFolders.delete(res);
  if (parent) collapsedFolders.delete(parent);
  saveCollapsed();
  if (thenMove) await window.api.moveToFolder(thenMove, res);
  await loadData();
  renderList();
  if (thenMove && selectedId === thenMove) selectEntry(thenMove);
  toast(thenMove ? `Moved to “${leafName(res)}”` : `Folder “${leafName(res)}” created`);
  return res;
}

// Keep folders open/closed as they were after a folder (and everything inside it) moves.
function remapCollapsed(from, to) {
  const moved = (f) => (to ? to + f.slice(from.length) : f.slice(from.length + 1));
  collapsedFolders = new Set([...collapsedFolders].map((f) => (insideOf(f, from) ? moved(f) : f)).filter(Boolean));
  saveCollapsed();
}

async function renameFolder(name) {
  const parent = parentOf(name);
  const to = await ask({
    title: 'Rename folder',
    value: leafName(name),
    ok: 'Rename',
    validate: checkFolderName(parent, name),
  });
  if (!to || to === leafName(name)) return;
  const res = await window.api.renameFolder(name, childPath(parent, to));
  if (res && res.locked) return;
  remapCollapsed(name, res);
  await loadData();
  renderList();
  if (selectedId) selectEntry(selectedId);
  toast(`Renamed to “${leafName(res)}”`);
}

async function moveFolder(name, parent) {
  if (parentOf(name) === parent || insideOf(parent, name)) return;
  if (takenIn(parent, leafName(name))) {
    const ok = await ask({
      title: `Combine with “${leafName(name)}”?`,
      text: `There’s already a folder called “${leafName(name)}” ${parent ? `in “${leafName(parent)}”` : 'at the top'}. Moving this one there combines the two.`,
      ok: 'Combine',
      input: false,
    });
    if (!ok) return;
  }
  const res = await window.api.moveFolder(name, parent);
  if (res && res.locked) return;
  remapCollapsed(name, res);
  if (parent) collapsedFolders.delete(parent);
  saveCollapsed();
  await loadData();
  renderList();
  if (selectedId) selectEntry(selectedId);
  toast(parent ? `Moved “${leafName(name)}” into “${leafName(parent)}”` : `Moved “${leafName(name)}” to the top`);
}

async function deleteFolder(name) {
  const n = entries.filter((e) => e.folder && insideOf(e.folder, name)).length;
  const subs = allFolders.filter((f) => f !== name && insideOf(f, name) && parentOf(f) === name).length;
  const parent = parentOf(name);
  const dest = parent ? `up into “${leafName(parent)}”` : subs ? 'to the top of the list' : 'out of the folder';
  const what = [n ? `${n} login${n === 1 ? '' : 's'}` : '', subs ? `${subs} folder${subs === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  const ok = await ask({
    title: `Delete “${leafName(name)}”?`,
    text: what ? `The folder is removed. Nothing in it is deleted: its ${what} move ${dest}.` : 'The folder is empty.',
    ok: 'Delete folder',
    danger: true,
    input: false,
  });
  if (!ok) return;
  const res = await window.api.deleteFolder(name);
  if (res && res.locked) return;
  collapsedFolders.delete(name);
  remapCollapsed(name, parent ? parent : '');
  await loadData();
  renderList();
  if (selectedId) selectEntry(selectedId);
  toast(`Folder “${leafName(name)}” deleted`);
}

function toggleFolder(name) {
  if (collapsedFolders.has(name)) collapsedFolders.delete(name);
  else collapsedFolders.add(name);
  saveCollapsed();
  renderList();
}

async function moveEntry(id, folder) {
  const e = entries.find((x) => x.id === id);
  if (!e || (e.folder || '') === folder) return;
  const res = await window.api.moveToFolder(id, folder);
  if (res && res.locked) return;
  if (folder) collapsedFolders.delete(folder);
  saveCollapsed();
  await loadData();
  renderList();
  if (selectedId === id) selectEntry(id);
  toast(folder ? `Moved “${e.title}” to “${leafName(folder)}”` : `Moved “${e.title}” out of its folder`);
}

function addPassword(folder) {
  closeMenu();
  selectedId = null;
  renderList();
  openEditor(null);
  setEditorFolder(folder || '');
  // (the password starts blank: click "Generate new" for one)
}

function addNote(folder) {
  closeMenu();
  selectedId = null;
  renderList();
  openEditor(null, 'note');
  setEditorFolder(folder || '');
}

// "+ Add" and a folder's "+": choose a login (username and password) or a note.
function addMenu(x, y, folder) {
  popupMenu(x, y, [
    { text: 'Login (username & password)', icon: ICON.key, run: () => addPassword(folder) },
    { text: 'Note (just text)', icon: ICON.note, run: () => addNote(folder) },
  ]);
}

function folderMenuItems(name) {
  const collapsed = collapsedFolders.has(name);
  const leaf = leafName(name);
  const parent = parentOf(name);
  const items = [
    { label: folderLabel(name) },
    { text: 'Rename folder…', icon: ICON.pen, run: () => renameFolder(name) },
    { text: 'Delete folder…', icon: ICON.trash, danger: true, run: () => deleteFolder(name) },
    '-',
    { text: `Add a password to “${leaf}”`, icon: ICON.plus, run: () => addPassword(name) },
    { text: `Add a note to “${leaf}”`, icon: ICON.note, run: () => addNote(name) },
    { text: `New folder inside “${leaf}”…`, icon: ICON.folderPlus, run: () => newFolder(null, name) },
    { text: collapsed ? 'Open folder' : 'Close folder', icon: ICON.open, run: () => toggleFolder(name) },
  ];
  if (parent) items.push({ text: `Move out of “${leafName(parent)}”`, icon: ICON.out, run: () => moveFolder(name, parentOf(parent)) });
  return items;
}

function entryMenuItems(entry) {
  const items = [
    { label: entry.title },
    { text: 'Open', icon: entry.kind === 'note' ? ICON.note : ICON.key, run: () => selectEntry(entry.id) },
    { text: 'Edit', icon: ICON.pen, run: () => editLogin(entry) },
    { text: 'Remind me…', icon: ICON.bell, run: () => openReminder(entry) },
    { text: 'Delete…', icon: ICON.trash, danger: true, run: () => deleteLogin(entry) },
    '-',
    { label: 'Move to folder' },
  ];
  for (const f of treeOrder(allFolders))
    items.push({ text: leafName(f), depth: depthOf(f), icon: ICON.folder, selected: entry.folder === f, run: () => moveEntry(entry.id, f) });
  items.push({ text: 'New folder…', icon: ICON.folderPlus, run: () => newFolder(entry.id) });
  if (entry.folder) items.push('-', { text: 'Remove from folder', icon: ICON.out, run: () => moveEntry(entry.id, '') });
  return items;
}

function sidebarMenuItems() {
  return [
    { text: 'New folder…', icon: ICON.folderPlus, run: () => newFolder() },
    { text: 'Add a password', icon: ICON.plus, run: () => addPassword('') },
    { text: 'Add a note', icon: ICON.note, run: () => addNote('') },
  ];
}

// ---------- drag & drop ----------
let draggingId = null; // a login being dragged
let draggingFolder = null; // or a folder being dragged
function clearDropMarks() {
  document.querySelectorAll('#entry-list .drop-target').forEach((el) => el.classList.remove('drop-target'));
  $('entry-list').classList.remove('drop-unfiled');
}
// Where a drop over `target` would put the login / folder: a folder path, '' for "no folder", or null.
function dropFolderFor(target) {
  const row = target.closest('#entry-list li');
  let folder = null;
  if (row && row.dataset.folder !== undefined) folder = row.dataset.folder;
  else if (target.closest('#entry-list')) folder = '';
  // A folder can't go inside itself, and dropping it where it already is does nothing.
  if (draggingFolder && folder !== null && (insideOf(folder, draggingFolder) || parentOf(draggingFolder) === folder)) return null;
  return folder;
}
$('entry-list').addEventListener('dragover', (e) => {
  if (!draggingId && !draggingFolder) return;
  const folder = dropFolderFor(e.target);
  if (folder === null) return clearDropMarks();
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  clearDropMarks();
  if (folder) {
    const head = document.querySelector(`#entry-list .folder-head[data-folder="${CSS.escape(folder)}"]`);
    if (head) head.classList.add('drop-target');
  } else {
    $('entry-list').classList.add('drop-unfiled');
  }
});
$('entry-list').addEventListener('dragleave', (e) => {
  if (!e.relatedTarget || !$('entry-list').contains(e.relatedTarget)) clearDropMarks();
});
$('entry-list').addEventListener('drop', (e) => {
  e.preventDefault();
  const folder = dropFolderFor(e.target);
  const id = draggingId;
  const moving = draggingFolder;
  clearDropMarks();
  if (folder === null) return;
  if (id) moveEntry(id, folder);
  else if (moving) moveFolder(moving, folder);
});

// ---------- sidebar rows ----------
function entryRow(entry, inFolder) {
  const li = document.createElement('li');
  if (entry.id === selectedId) li.classList.add('active');
  if (inFolder) {
    li.classList.add('in-folder');
    li.style.setProperty('--depth', depthOf(entry.folder));
  }
  li.dataset.folder = entry.folder || '';
  li.dataset.id = entry.id;
  li.draggable = true;
  const meta = document.createElement('div');
  meta.className = 'meta';
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = entry.title;
  const u = document.createElement('div');
  u.className = 'u';
  u.textContent = entry.kind === 'note' ? 'Note' : entry.username || entry.url || '';
  meta.append(t, u);
  // Quick Edit / Delete buttons, shown on hover and on the open login.
  const actions = Object.assign(document.createElement('span'), { className: 'row-actions' });
  actions.append(
    rowButton(ICON.pen, `Edit “${entry.title}”`, () => editLogin(entry)),
    rowButton(ICON.trash, `Delete “${entry.title}”`, () => deleteLogin(entry), true)
  );
  li.append(avatarFor(entry), meta, actions);
  // Clicking the open login again closes it and goes back to the blank screen.
  li.addEventListener('click', () => (viewingLogin(entry.id) ? closeLogin() : selectEntry(entry.id)));
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    popupMenu(e.clientX, e.clientY, entryMenuItems(entry));
  });
  li.addEventListener('dragstart', (e) => {
    draggingId = entry.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', entry.title);
    closeMenu();
    requestAnimationFrame(() => li.classList.add('dragging'));
  });
  li.addEventListener('dragend', () => {
    draggingId = null;
    li.classList.remove('dragging');
    clearDropMarks();
  });
  return li;
}

// A small icon button inside a sidebar row (doesn't open the row or start a drag).
function rowButton(icon, title, run, danger = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'row-btn' + (danger ? ' danger' : '');
  b.title = title;
  b.setAttribute('aria-label', title);
  b.draggable = false;
  b.innerHTML = icon;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    closeMenu();
    run();
  });
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  return b;
}

function folderHeader(name, count, collapsed) {
  const li = document.createElement('li');
  const depth = depthOf(name);
  li.className = 'folder-head' + (collapsed ? ' collapsed' : '') + (depth ? ' nested' : '');
  if (depth) li.style.setProperty('--depth', depth);
  li.dataset.folder = name;
  li.setAttribute('role', 'button');
  li.setAttribute('aria-expanded', String(!collapsed));
  li.title = 'Click for options · drag logins or folders here · drag to move';
  li.draggable = true;
  li.addEventListener('dragstart', (e) => {
    draggingFolder = name;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', leafName(name));
    closeMenu();
    requestAnimationFrame(() => li.classList.add('dragging'));
  });
  li.addEventListener('dragend', () => {
    draggingFolder = null;
    li.classList.remove('dragging');
    clearDropMarks();
  });
  const chev = document.createElement('span');
  chev.className = 'chev-btn';
  chev.title = collapsed ? 'Open folder' : 'Close folder';
  chev.innerHTML =
    '<svg class="chev" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  chev.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleFolder(name);
  });
  li.appendChild(chev);
  li.insertAdjacentHTML(
    'beforeend',
    '<svg class="folder-ico" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>'
  );
  const label = Object.assign(document.createElement('span'), { className: 'folder-name', textContent: leafName(name) });
  const add = Object.assign(document.createElement('span'), { className: 'add-here', textContent: '+', title: `Add a password or note to “${leafName(name)}”` });
  add.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = add.getBoundingClientRect();
    addMenu(r.left, r.bottom + 4, name);
  });
  const c = Object.assign(document.createElement('span'), { className: 'count', textContent: count });
  const actions = Object.assign(document.createElement('span'), { className: 'row-actions' });
  actions.append(
    rowButton(ICON.pen, `Rename “${leafName(name)}”`, () => renameFolder(name)),
    rowButton(ICON.trash, `Delete “${leafName(name)}”`, () => deleteFolder(name), true)
  );
  li.append(label, add, c, actions);
  // Left-click anywhere on the folder opens / closes it. Right-click for its menu: add a password or note here,
  // new folder inside, rename, move, delete (the + and the pencil / bin on hover do those too).
  li.addEventListener('click', () => {
    closeMenu();
    toggleFolder(name);
  });
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    popupMenu(e.clientX, e.clientY, folderMenuItems(name));
  });
  return li;
}

function folderNames() {
  return allFolders;
}

// The login whose folders were last opened to show it (so closing them afterwards sticks).
let revealedKey = '';
// Opening a login (from a reminder, a search, a move…) opens the folders it's in, once.
function revealSelected() {
  const e = current();
  const key = e && e.folder ? `${e.id}\n${e.folder}` : '';
  if (key === revealedKey) return;
  revealedKey = key;
  let changed = false;
  for (let f = key && e.folder; f; f = parentOf(f)) changed = collapsedFolders.delete(f) || changed;
  if (changed) saveCollapsed();
}

function renderList() {
  revealSelected();
  const list = $('entry-list');
  list.replaceChildren();
  const items = sortedFiltered();
  const searching = !!$('search').value.trim();
  if (items.length === 0 && (searching || !allFolders.length)) {
    const li = document.createElement('li');
    li.className = 'none';
    li.textContent = entries.length ? 'No matches.' : 'No passwords saved yet.';
    list.appendChild(li);
    return;
  }
  // Folders first (alphabetical, including empty ones, each with its folders then its logins inside),
  // then logins that aren't in a folder.
  const groups = new Map();
  for (const e of items) {
    const f = e.folder || '';
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(e);
  }
  const used = [...groups.keys()].filter(Boolean);
  const names = new Set(searching ? used : [...allFolders, ...used]);
  for (const n of [...names]) for (let p = parentOf(n); p; p = parentOf(p)) names.add(p); // the folders above
  const children = new Map();
  for (const n of treeOrder(names)) {
    const p = parentOf(n);
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(n);
  }
  const countIn = (name) => items.filter((e) => e.folder && insideOf(e.folder, name)).length;
  const addFolder = (name) => {
    const group = groups.get(name) || [];
    const subs = children.get(name) || [];
    // Searching opens every folder. Otherwise a folder can be closed even while a login inside it is open.
    const collapsed = !searching && collapsedFolders.has(name);
    list.appendChild(folderHeader(name, countIn(name), collapsed));
    if (collapsed) return;
    for (const sub of subs) addFolder(sub);
    for (const e of group) list.appendChild(entryRow(e, true));
    if (!group.length && !subs.length) {
      const empty = Object.assign(document.createElement('li'), { className: 'folder-empty', textContent: 'Empty — drag logins here' });
      empty.dataset.folder = name;
      empty.style.setProperty('--depth', depthOf(name));
      list.appendChild(empty);
    }
  };
  for (const top of children.get('') || []) addFolder(top);
  for (const e of groups.get('') || []) list.appendChild(entryRow(e, false));
}

// Right-click on empty space in the sidebar: New folder / Add a password.
// (A left-click anywhere just closes the menu — see the mousedown handler above.)
function sidebarMenu(e) {
  if (e.target.closest('li, button, input')) return;
  e.preventDefault();
  popupMenu(e.clientX, e.clientY, sidebarMenuItems());
}
$('entry-list').addEventListener('contextmenu', sidebarMenu);
document.querySelector('.sidebar .nav-label').addEventListener('contextmenu', sidebarMenu);
$('new-folder-btn').addEventListener('click', () => newFolder());

function showPane(name) {
  for (const id of ['empty-state', 'view-pane', 'edit-pane', 'settings-pane']) hide($(id));
  show($(name || 'empty-state'));
}

function current() {
  return entries.find((e) => e.id === selectedId);
}

// Is this login open on the page right now (not being edited)?
function viewingLogin(id) {
  return selectedId === id && !$('view-pane').classList.contains('hidden');
}

// Back to the blank "Your vault is ready" screen. Only from viewing a login: an open editor or Settings is left alone,
// so clicking off never throws away unsaved changes.
function closeLogin() {
  if ($('view-pane').classList.contains('hidden')) return;
  selectedId = null;
  shownLoginId = null;
  renderList();
  showPane(null);
}

// Clicking empty space in the sidebar list, or the empty page around a login, closes it.
$('entry-list').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) closeLogin();
});
document.querySelector('main.detail').addEventListener('click', (e) => {
  if (e.target === e.currentTarget || e.target === $('view-pane')) closeLogin();
});

let shownLoginId = null;
function selectEntry(id) {
  autosaveOnLeave();
  selectedId = id;
  renderList();
  const e = current();
  if (!e) return showPane(null);
  const isNote = e.kind === 'note';
  $('view-pane').classList.toggle('is-note', isNote);
  $('v-title').textContent = e.title;
  $('v-icon').replaceChildren(avatarFor(e));
  const eyebrow = $('v-eyebrow');
  eyebrow.replaceChildren(document.createTextNode(isNote ? 'Note' : 'Login'));
  if (e.folder) {
    const chip = document.createElement('span');
    chip.className = 'folder-chip';
    chip.textContent = folderLabel(e.folder);
    chip.title = 'Folder';
    eyebrow.append(document.createTextNode(' · '), chip);
  }
  $('v-username').textContent = e.username || '—';
  clearTimeout(viewPassTimer);
  $('v-password').textContent = '••••••••••••';
  $('v-password').dataset.revealed = '';
  setRevealButton(false);
  $('v-url').textContent = e.url;
  $('v-url-field').classList.toggle('hidden', !e.url);
  renderViewSubsites(e);
  const rich = RichNotes.richFor(e);
  const notesView = $('v-notes');
  viewMulti.clear(); // picked words belong to the login that was open
  notesView.classList.toggle('rich', !!rich);
  if (rich) {
    notesView.innerHTML = rich; // already cleaned: only formatting tags survive
    // hidden sections show as •••• until you press Show; then each has a Copy button
    RichNotes.maskSecrets(notesView, {
      autoHide: () => revealSeconds * 1000,
      copy: async (text) => {
        const secs = await window.api.copy(text);
        toast(`Copied — clears in ${secs}s`);
      },
    });
  } else notesView.textContent = e.notes;
  $('v-notes-field').classList.toggle('hidden', !e.notes && !rich);
  renderViewFiles(e);
  $('v-meta').textContent = `Last updated ${new Date(e.updatedAt).toLocaleString()}`;
  if (shownLoginId !== e.id) $('v-reminders').classList.add('hidden'); // until this login's reminders load
  shownLoginId = e.id;
  renderReminders();
  showPane('view-pane');
}

// A shown password hides itself again after the time chosen in Settings (30 seconds unless changed).
let viewPassTimer = null;
function hideViewPassword() {
  clearTimeout(viewPassTimer);
  const el = $('v-password');
  el.dataset.revealed = '';
  el.textContent = '••••••••••••';
  setRevealButton(false);
}
$('reveal-btn').addEventListener('click', () => {
  const e = current();
  const el = $('v-password');
  const revealed = !el.dataset.revealed;
  el.dataset.revealed = revealed ? '1' : '';
  el.textContent = revealed ? e.password : '••••••••••••';
  setRevealButton(revealed);
  clearTimeout(viewPassTimer);
  if (revealed && revealSeconds > 0) viewPassTimer = setTimeout(hideViewPassword, revealSeconds * 1000);
});
// The Show / Hide button keeps its eye icon: only the label and which eye is drawn change.
function setRevealButton(revealed) {
  $('reveal-label').textContent = revealed ? 'Hide' : 'Show';
  $('reveal-btn').classList.toggle('revealed', revealed);
}

document.querySelectorAll('[data-copy]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const e = current();
    const field = btn.dataset.copy;
    if (!e || !e[field]) return toast('Nothing to copy');
    const secs = await window.api.copy(e[field]);
    toast(field === 'password' ? `Password copied — clears in ${secs}s` : 'Copied');
    // the button says "Copied" for a moment
    const label = btn.querySelector('span');
    clearTimeout(btn._copiedTimer);
    btn.classList.add('copied');
    label.textContent = 'Copied';
    btn._copiedTimer = setTimeout(() => {
      btn.classList.remove('copied');
      label.textContent = 'Copy';
    }, 1400);
  });
});

$('open-url-btn').addEventListener('click', () => {
  const e = current();
  if (e && e.url) window.api.openUrl(e.url);
});

// ---------- subsites: other pages of the website, each with a description ----------
const LINK_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
let subsitesOpenFor = null; // the login whose subsites dropdown is open
function setSubsitesOpen(open) {
  $('v-subsites-toggle').setAttribute('aria-expanded', String(open));
  $('v-subsite-list').classList.toggle('hidden', !open);
}
$('v-subsites-toggle').addEventListener('click', () => {
  const open = $('v-subsites-toggle').getAttribute('aria-expanded') !== 'true';
  subsitesOpenFor = open ? selectedId : null;
  setSubsitesOpen(open);
});
function renderViewSubsites(e) {
  const subs = e.kind === 'note' ? [] : e.subsites || [];
  $('v-subsites-label').textContent = `Subsites (${subs.length})`;
  setSubsitesOpen(subsitesOpenFor === e.id); // closed when opening a different login
  $('v-subsite-list').replaceChildren(
    ...subs.map((s) => {
      const li = document.createElement('li');
      li.insertAdjacentHTML('afterbegin', LINK_ICON);
      const body = Object.assign(document.createElement('div'), { className: 'subsite-body' });
      if (s.description) body.append(Object.assign(document.createElement('div'), { className: 'subsite-desc', textContent: s.description }));
      body.append(Object.assign(document.createElement('div'), { className: s.description ? 'subsite-url' : 'subsite-desc', textContent: s.url }));
      const open = Object.assign(document.createElement('button'), { type: 'button', className: 'reminder-cancel reminder-edit', textContent: 'Open', title: 'Open in your browser' });
      open.addEventListener('click', () => window.api.openUrl(s.url));
      li.append(body, open);
      return li;
    })
  );
  $('v-subsites-field').classList.toggle('hidden', !subs.length);
}

let editorSubsites = []; // in the editor: [{ id?, url, description }]
function renderEditorSubsites() {
  $('e-subsite-list').replaceChildren(
    ...editorSubsites.map((s, i) => {
      const li = document.createElement('li');
      const fields = Object.assign(document.createElement('div'), { className: 'subsite-fields' });
      const url = Object.assign(document.createElement('input'), { type: 'text', value: s.url, placeholder: 'example.com/billing', maxLength: 500, ariaLabel: 'Subsite address' });
      const desc = Object.assign(document.createElement('input'), { type: 'text', value: s.description, placeholder: 'Description, e.g. Billing page', maxLength: 200, ariaLabel: 'Subsite description' });
      url.addEventListener('input', () => (s.url = url.value));
      desc.addEventListener('input', () => (s.description = desc.value));
      fields.append(url, desc);
      const rm = Object.assign(document.createElement('button'), { type: 'button', className: 'reminder-cancel', textContent: 'Remove' });
      rm.addEventListener('click', () => {
        editorSubsites.splice(i, 1);
        renderEditorSubsites();
      });
      li.append(fields, rm);
      return li;
    })
  );
  $('e-subsite-list').classList.toggle('hidden', !editorSubsites.length);
}
$('e-subsite-add').addEventListener('click', () => {
  if (editorSubsites.length >= 30) return toast('A login can have up to 30 subsites.');
  editorSubsites.push({ url: '', description: '' });
  renderEditorSubsites();
  const rows = $('e-subsite-list').querySelectorAll('li');
  rows[rows.length - 1].querySelector('input').focus();
});

$('search').addEventListener('input', renderList);

// ---------- add / edit ----------
let editingKind = 'login'; // 'login' (username + password) or 'note' (just a title and notes)
function openEditor(entry, kind) {
  autosaveOnLeave(); // (an editor that's already open keeps what was typed)
  editingId = entry ? entry.id : null;
  editingKind = (entry ? entry.kind : kind) === 'note' ? 'note' : 'login';
  const isNote = editingKind === 'note';
  $('edit-pane').classList.toggle('is-note', isNote);
  $('e-notes').classList.toggle('tall', isNote);
  $('e-eyebrow').textContent = isNote ? 'Note details' : 'Login details';
  $('e-title').placeholder = isNote ? 'e.g. Wi-Fi details' : 'e.g. Gmail';
  $('e-notes-label').textContent = isNote ? 'Note' : 'Notes';
  $('e-heading').textContent = entry ? (isNote ? 'Edit note' : 'Edit entry') : isNote ? 'New note' : 'New entry';
  $('e-title').value = entry ? entry.title : '';
  $('e-username').value = entry ? entry.username : '';
  $('e-password').value = entry ? entry.password : '';
  clearTimeout(editPassTimer);
  $('e-password').type = 'password';
  $('e-reveal').textContent = 'Show';
  $('e-url').value = entry ? entry.url : '';
  editorSubsites = entry && entry.subsites ? entry.subsites.map((s) => ({ ...s })) : [];
  renderEditorSubsites();
  $('e-notes').innerHTML = (entry && RichNotes.richFor(entry)) || RichNotes.fromPlain(entry ? entry.notes : '');
  resetNotesHistory();
  updateToolbar();
  resetEditorReminders();
  editorFiles = entry && entry.attachments ? entry.attachments.map((f) => ({ ...f })) : [];
  renderEditorFiles();
  setEditorFolder(entry ? entry.folder || '' : '');
  closeFolderPicker();
  editingIcon = entry ? entry.icon || null : null;
  updateEditorIcon();
  updateStrength();
  editorBaseline = editorSnapshot(); // (to tell later whether anything was changed)
  showPane('edit-pane');
  $('e-title').focus();
}

// ---------- formatted notes: the toolbar ----------
// (The cleaning, tables and colours live in notes-editor.js.)
const notesEd = $('e-notes');
let notesRange = null; // the selection in the notes, kept while a toolbar menu has the focus
function rememberNotesSelection() {
  const sel = getSelection();
  if (sel.rangeCount && notesEd.contains(sel.getRangeAt(0).commonAncestorContainer)) notesRange = sel.getRangeAt(0).cloneRange();
}
function focusNotes() {
  notesEd.focus();
  if (notesRange && notesEd.contains(notesRange.commonAncestorContainer)) {
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(notesRange);
  }
}
const sameRange = (a, b) => a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0;
// Every separate part picked in the notes with Ctrl / ⌘ (earlier picks, plus the one still selected), in page order.
function pickedParts() {
  const inNotes = (r) => r && !r.collapsed && notesEd.contains(r.commonAncestorContainer);
  const list = editMulti.ranges().filter(inNotes);
  const sel = getSelection();
  const live = document.activeElement === notesEd && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : notesRange;
  if (inNotes(live) && !list.some((r) => sameRange(r, live))) list.push(live);
  return list.sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
}
const TOGGLE_CMDS = ['bold', 'italic', 'underline', 'strikeThrough'];
function runNotes(cmd, value = null) {
  const parts = pickedParts();
  focusNotes();
  document.execCommand('styleWithCSS', false, false);
  if (parts.length < 2) document.execCommand(cmd, false, value);
  else {
    // several parts picked: do it to every one (last first, so the earlier ones aren't disturbed)
    const sel = getSelection();
    const pick = (r) => {
      sel.removeAllRanges();
      sel.addRange(r);
    };
    let turnOn = true;
    if (value === null && TOGGLE_CMDS.includes(cmd)) {
      // a mix of bold and plain parts: make all of them bold; only if every one already is, turn it off
      const states = parts.map((r) => (pick(r), document.queryCommandState(cmd)));
      turnOn = states.some((s) => !s);
      for (const r of parts.slice().reverse()) {
        pick(r);
        if (document.queryCommandState(cmd) !== turnOn) document.execCommand(cmd, false, null);
      }
    } else for (const r of parts.slice().reverse()) (pick(r), document.execCommand(cmd, false, value));
    editMulti.clear();
  }
  rememberNotesSelection();
  updateToolbar();
}
const nodeEl = (n) => (n && n.nodeType === 1 ? n : n && n.parentElement);
function notesCell() {
  const r = document.activeElement === notesEd && getSelection().rangeCount ? getSelection().getRangeAt(0) : notesRange;
  const el = r && nodeEl(r.startContainer);
  const td = el && el.closest('td');
  return td && notesEd.contains(td) ? td : null;
}
// A size in points: the browser can only do seven sizes itself, so it is asked for the biggest and that piece is
// swapped for a <span data-pt="…">, which the page draws at exactly that size.
function applyPointSize(pt) {
  const before = new Set(notesEd.querySelectorAll('font[size="7"]'));
  noteHist.restoring = true; // (one undo step for the whole change, not two)
  try {
    runNotes('fontSize', '7');
  } finally {
    noteHist.restoring = false;
  }
  const spans = [];
  for (const f of notesEd.querySelectorAll('font[size="7"]')) {
    if (before.has(f)) continue;
    const span = document.createElement('span');
    span.setAttribute('data-pt', String(pt));
    while (f.firstChild) span.appendChild(f.firstChild);
    f.replaceWith(span);
    // sizing something that is already sized as a whole: just change that size, instead of nesting another span in it
    const outer = span.parentElement;
    if (outer && outer !== notesEd && outer.tagName === 'SPAN' && outer.hasAttribute('data-pt') && outer.childNodes.length === 1) {
      outer.setAttribute('data-pt', String(pt));
      outer.replaceChildren(...span.childNodes);
      spans.push(outer);
    } else spans.push(span);
  }
  for (const s of spans) for (const inner of s.querySelectorAll('[data-pt], font[size]')) inner.replaceWith(...inner.childNodes); // (a new size replaces older ones inside it)
  if (spans.length) {
    const r = document.createRange();
    r.setStart(spans[0], 0);
    r.setEnd(spans[spans.length - 1], spans[spans.length - 1].childNodes.length);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  rememberNotesSelection();
  notesEd.dispatchEvent(new Event('input'));
  updateToolbar();
}
async function customPointSize(current) {
  const min = RichNotes.SIZE_MIN;
  const max = RichNotes.SIZE_MAX;
  const v = await ask({
    title: 'Text size',
    text: `Type a size from ${min} to ${max}.`,
    value: /^\d+$/.test(current) ? current : '',
    placeholder: 'e.g. 18',
    ok: 'Apply',
    validate: (val) => (/^\d{1,3}$/.test(val) && +val >= min && +val <= max ? null : `Please type a whole number from ${min} to ${max}.`),
  });
  if (v) {
    focusNotes();
    applyPointSize(+v);
  }
}
// the old five sizes (<font size="1…7">) shown as points
const LEGACY_SIZE_PT = { 1: '8', 2: '9', 4: '13', 5: '16', 6: '20', 7: '26' };
function updateToolbar() {
  const inNotes = document.activeElement === notesEd;
  for (const b of document.querySelectorAll('#notes-toolbar [data-cmd]')) {
    let on = false;
    if (inNotes && b.dataset.cmd !== 'removeFormat') {
      try {
        on = document.queryCommandState(b.dataset.cmd);
      } catch {
        on = false;
      }
    }
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
  // text size and font: the nearest one set around the cursor
  const r = inNotes && getSelection().rangeCount ? getSelection().getRangeAt(0) : null;
  const near = (sel) => {
    const e = r && nodeEl(r.startContainer) && nodeEl(r.startContainer).closest(sel);
    return e && notesEd.contains(e) ? e : null;
  };
  const sizeEl = near('[data-pt], font[size]');
  let sizeLabel = 'Normal';
  if (sizeEl && sizeEl.hasAttribute('data-pt')) sizeLabel = sizeEl.getAttribute('data-pt');
  else if (sizeEl && sizeEl.getAttribute('size') !== '3') sizeLabel = LEGACY_SIZE_PT[sizeEl.getAttribute('size')] || 'Normal';
  $('tb-size-label').textContent = sizeLabel;
  const fontEl = near('font[face]');
  $('tb-font-label').textContent = fontEl ? fontEl.getAttribute('face') : RichNotes.DEFAULT_FONT;
  // Highlight, text colour, text size and table light up like Bold when the cursor (or selection) is in something
  // that isn't the default: a highlighted or coloured part, a non-normal size, or a table.
  let hl = false;
  let colour = false;
  if (r) {
    for (let el = nodeEl(r.commonAncestorContainer); el && el !== notesEd && notesEd.contains(el); el = el.parentElement) {
      if (/^(TD|TH|TABLE|MARK)$/.test(el.tagName)) break;
      // (read from the attribute: the page's security policy stops inline styles from being applied through el.style)
      const style = el.getAttribute('style') || '';
      const bg = /background-color:\s*([^;]+)/.exec(style);
      if (bg && !/transparent|rgba\(0, 0, 0, 0\)/.test(bg[1])) hl = true;
      // (the Automatic color doesn't count as a color)
      if ((el.tagName === 'FONT' && el.getAttribute('color') && el.getAttribute('color').toLowerCase() !== RichNotes.DEFAULT_TEXT) || /(^|;)\s*color:/.test(style)) colour = true;
    }
  }
  const menuBtn = (m) => document.querySelector(`#notes-toolbar [data-menu="${m}"]`);
  menuBtn('highlight').classList.toggle('active', hl);
  menuBtn('color').classList.toggle('active', colour);
  menuBtn('size').classList.toggle('active', inNotes && sizeLabel !== 'Normal');
  menuBtn('font').classList.toggle('active', inNotes && !!fontEl);
  menuBtn('table').classList.toggle('active', inNotes && !!notesCell());
  // the Fill button appears next to the table button while the cursor is in a table (and stays while its colors are open)
  if (inNotes) $('tb-fill').classList.toggle('hidden', !notesCell());
  // the Hide button turns into "Show text" while the cursor is inside a hidden section
  const inSecret = inNotes && hideButtonUnhides();
  $('tb-secret').classList.toggle('active', inSecret);
  $('tb-secret').querySelector('.tb-label').textContent = inSecret ? 'Unhide' : 'Hide';
}
document.addEventListener('selectionchange', () => {
  if (document.activeElement !== notesEd) return;
  rememberNotesSelection();
  updateToolbar();
});
notesEd.addEventListener('blur', () => setTimeout(updateToolbar, 0));

// ---------- undo / redo in the notes ----------
// The browser's own undo only knows about typing and its own commands, so things the app does itself (Hide / Unhide,
// table fills, adding a row, picture sizes…) couldn't be undone. So the notes keep their own list of steps: a copy
// of the notes (and where the cursor was) after each change. Typing in one go counts as one step.
const noteHist = { stack: [], at: 0, kind: '', time: 0, restoring: false };
const NOTE_HIST_STEPS = 200;
const NOTE_HIST_CHARS = 60 * 1024 * 1024; // pictures live inside the notes, so cap the memory used
const notesPath = (node) => {
  const path = [];
  for (let n = node; n && n !== notesEd; n = n.parentNode) path.unshift([...n.parentNode.childNodes].indexOf(n));
  return path;
};
const notesNode = (path) => path.reduce((n, i) => (n && n.childNodes[i]) || null, notesEd);
function captureNotes() {
  const html = notesEd.innerHTML.replace(/\sclass="cell-(picked|drag)"/g, '');
  let sel = null;
  const s = getSelection();
  if (document.activeElement === notesEd && s.rangeCount) {
    const r = s.getRangeAt(0);
    if (notesEd.contains(r.startContainer) && notesEd.contains(r.endContainer)) sel = { a: notesPath(r.startContainer), ao: r.startOffset, b: notesPath(r.endContainer), bo: r.endOffset };
  }
  return { html, sel };
}
function updateUndoButtons() {
  $('tb-undo').disabled = noteHist.at <= 0;
  $('tb-redo').disabled = noteHist.at >= noteHist.stack.length - 1;
}
function resetNotesHistory() {
  noteHist.stack = [captureNotes()];
  noteHist.at = 0;
  noteHist.kind = '';
  updateUndoButtons();
}
function recordNotes(kind) {
  if (noteHist.restoring) return;
  const snap = captureNotes();
  if (noteHist.stack[noteHist.at] && noteHist.stack[noteHist.at].html === snap.html) {
    noteHist.stack[noteHist.at].sel = snap.sel;
    return;
  }
  noteHist.stack.length = noteHist.at + 1; // (a new change ends the redo list)
  const now = Date.now();
  if (kind === 'type' && noteHist.kind === 'type' && now - noteHist.time < 800 && noteHist.at > 0) noteHist.stack[noteHist.at] = snap;
  else {
    noteHist.stack.push(snap);
    noteHist.at++;
  }
  noteHist.kind = kind;
  noteHist.time = now;
  let chars = noteHist.stack.reduce((n, s) => n + s.html.length, 0);
  while (noteHist.stack.length > 2 && (noteHist.stack.length > NOTE_HIST_STEPS || chars > NOTE_HIST_CHARS)) {
    chars -= noteHist.stack.shift().html.length;
    noteHist.at--;
  }
  updateUndoButtons();
}
function stepNotes(dir) {
  const to = noteHist.at + dir;
  if (to < 0 || to >= noteHist.stack.length) return;
  noteHist.at = to;
  const snap = noteHist.stack[to];
  noteHist.restoring = true;
  editMulti.clear();
  notesEd.innerHTML = snap.html;
  notesEd.focus();
  const s = getSelection();
  const r = document.createRange();
  const a = snap.sel && notesNode(snap.sel.a);
  const b = snap.sel && notesNode(snap.sel.b);
  try {
    if (!a || !b) throw new Error('no place');
    r.setStart(a, Math.min(snap.sel.ao, a.nodeType === 3 ? a.length : a.childNodes.length));
    r.setEnd(b, Math.min(snap.sel.bo, b.nodeType === 3 ? b.length : b.childNodes.length));
  } catch {
    r.selectNodeContents(notesEd);
    r.collapse(false);
  }
  s.removeAllRanges();
  s.addRange(r);
  notesEd.dispatchEvent(new Event('input')); // (so the editor notices the change)
  noteHist.restoring = false;
  noteHist.kind = '';
  rememberNotesSelection();
  updateToolbar();
  updateUndoButtons();
}
notesEd.addEventListener('input', (e) => recordNotes(/^(insertText|insertCompositionText|deleteContent(Backward|Forward)|deleteWord(Backward|Forward))$/.test(e.inputType || '') ? 'type' : 'op'));
// Ctrl / ⌘ + Z, and the Edit menu's Undo / Redo, use this list instead of the browser's.
notesEd.addEventListener('beforeinput', (e) => {
  if (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') return;
  e.preventDefault();
  stepNotes(e.inputType === 'historyUndo' ? -1 : 1);
});
notesEd.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'z' || k === 'y') {
    e.preventDefault();
    stepNotes(k === 'y' || e.shiftKey ? 1 : -1);
  }
});
$('tb-undo').addEventListener('click', () => stepNotes(-1));
$('tb-redo').addEventListener('click', () => stepNotes(1));

// Clicking the toolbar keeps the cursor in the notes.
$('notes-toolbar').addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) e.preventDefault();
});
const swatch = (cls) => `<span class="swatch ${cls}"></span>`;
const ICON_PALETTE =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 2-.9 2-1.9 0-.5-.2-.9-.5-1.3-.3-.4-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a3.5 3.5 0 0 0 3.5-3.5C20.5 6.7 16.8 3.5 12 3.5Z"/><circle cx="7.6" cy="11.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="10.4" cy="7.6" r="1.1" fill="currentColor" stroke="none"/><circle cx="14.8" cy="7.9" r="1.1" fill="currentColor" stroke="none"/></svg>';
const ICON_BUCKET =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z"/><path d="m5 2 5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"/></svg>';
const ICON_PIPETTE =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6.5 3 3"/><path d="M16.2 4.8a2.1 2.1 0 0 1 3 3L17 10l-3-3Z"/><path d="m14 7-9 9-.8 3.6L7.8 19l9-9"/></svg>';
// the bar under the highlight / text color icon shows the color last picked (like Word's)
const setToolbarBar = (menu, hex) => {
  const bar = document.querySelector(`#notes-toolbar [data-menu="${menu}"] .tb-bar`);
  if (bar) bar.style.stroke = hex || '';
};
// The color picker, like Word's: an Automatic / No Color choice, then a grid of theme colors and a row of standard ones.
// (Used for highlights, text color and table fills.)
function openColorPanel(x, y, { title, none, text = false, onPick }) {
  closeMenu();
  closeTablePicker();
  const panel = $('color-panel');
  panel.replaceChildren();
  const pick = (hex) => () => {
    closeColorPanel();
    if (hex) RichNotes.registerColor(hex); // (so the page has a rule to draw it)
    onPick(hex);
  };
  if (title) panel.appendChild(Object.assign(document.createElement('div'), { className: 'menu-label', textContent: title }));
  const noneBtn = document.createElement('button');
  noneBtn.type = 'button';
  noneBtn.className = 'cp-none';
  noneBtn.innerHTML = text ? '<span class="cp-none-box cp-none-text">A</span>' : '<span class="cp-none-box"></span>';
  noneBtn.appendChild(Object.assign(document.createElement('span'), { textContent: none }));
  noneBtn.addEventListener('click', pick(null));
  panel.appendChild(noneBtn);
  const grid = (label, rows) => {
    panel.appendChild(Object.assign(document.createElement('div'), { className: 'menu-label', textContent: label }));
    const g = document.createElement('div');
    g.className = 'cp-grid';
    for (const hex of rows.flat()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cp-swatch';
      b.title = hex.toUpperCase();
      b.setAttribute('aria-label', hex);
      b.style.backgroundColor = hex;
      b.addEventListener('click', pick(hex));
      g.appendChild(b);
    }
    panel.appendChild(g);
  };
  grid('Theme Colors', RichNotes.THEME_COLORS);
  grid('Standard Colors', [RichNotes.STANDARD_COLORS]);
  const recent = recentColors();
  if (recent.length) grid('Recent Colors', [recent]);
  // "More Colors…": a color square, a hue slider and a hex box, to pick any color at all
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'cp-none cp-more';
  more.innerHTML = `<span class="cp-none-box cp-icon">${ICON_PALETTE}</span>`;
  more.appendChild(Object.assign(document.createElement('span'), { textContent: 'More Colors…' }));
  const custom = buildCustomPicker((hex) => {
    rememberColor(hex);
    pick(hex)();
  });
  custom.classList.add('hidden');
  more.addEventListener('click', () => {
    custom.classList.toggle('hidden');
    if (!custom.classList.contains('hidden')) custom.refresh();
    const r = panel.getBoundingClientRect();
    panel.style.top = Math.max(8, Math.min(r.top, window.innerHeight - r.height - 8)) + 'px';
  });
  panel.append(more, custom);
  // "Pick from screen": click anything on the screen (inside this window or outside it) to take its color
  if (typeof window.EyeDropper === 'function') {
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'cp-none cp-eye';
    eye.innerHTML = `<span class="cp-none-box cp-icon">${ICON_PIPETTE}</span>`;
    eye.appendChild(Object.assign(document.createElement('span'), { textContent: 'Pick from screen' }));
    eye.addEventListener('click', async () => {
      try {
        const { sRGBHex } = await new window.EyeDropper().open();
        const hex = String(sRGBHex).toLowerCase();
        if (/^#[0-9a-f]{6}$/.test(hex)) {
          rememberColor(hex);
          pick(hex)();
        }
      } catch {
        // (cancelled with Esc: nothing to do)
      }
    });
    panel.insertBefore(eye, more);
  }
  show(panel);
  const r = panel.getBoundingClientRect();
  panel.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  panel.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
}
function closeColorPanel() {
  hide($('color-panel'));
}
// the last few custom colors picked (kept on this computer only)
function recentColors() {
  try {
    const list = JSON.parse(localStorage.getItem('pv-recent-colors') || '[]');
    return Array.isArray(list) ? list.filter((c) => /^#[0-9a-f]{6}$/.test(c)).slice(0, 10) : [];
  } catch {
    return [];
  }
}
function rememberColor(hex) {
  try {
    localStorage.setItem('pv-recent-colors', JSON.stringify([hex, ...recentColors().filter((c) => c !== hex)].slice(0, 10)));
  } catch {
    // (storage unavailable: the color still gets used, it just isn't listed next time)
  }
}
// Hue / saturation / value ↔ hex, and the custom color picker's controls.
function hsvToHex(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
function hexToHsv(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: max ? d / max : 0, v: max };
}
function buildCustomPicker(onOk) {
  const box = document.createElement('div');
  box.className = 'cp-custom';
  box.innerHTML =
    '<canvas class="cp-sv" width="247" height="132" aria-label="Pick a shade"></canvas>' +
    '<input type="range" class="cp-hue" min="0" max="360" step="1" value="210" aria-label="Hue" />' +
    '<div class="cp-hexrow"><span class="cp-prev"></span><input class="cp-hex" maxlength="7" spellcheck="false" aria-label="Color code" /><button type="button" class="primary cp-ok">OK</button></div>';
  const canvas = box.querySelector('canvas');
  const hue = box.querySelector('.cp-hue');
  const hexInput = box.querySelector('.cp-hex');
  const prev = box.querySelector('.cp-prev');
  const ctx = canvas.getContext('2d');
  let c = { h: 210, s: 0.7, v: 0.85 };
  const current = () => hsvToHex(c.h, c.s, c.v);
  const draw = () => {
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = hsvToHex(c.h, 1, 1);
    ctx.fillRect(0, 0, w, h);
    const white = ctx.createLinearGradient(0, 0, w, 0);
    white.addColorStop(0, '#fff');
    white.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = white;
    ctx.fillRect(0, 0, w, h);
    const black = ctx.createLinearGradient(0, 0, 0, h);
    black.addColorStop(0, 'rgba(0,0,0,0)');
    black.addColorStop(1, '#000');
    ctx.fillStyle = black;
    ctx.fillRect(0, 0, w, h);
    ctx.beginPath();
    ctx.arc(c.s * w, (1 - c.v) * h, 6, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.s * w, (1 - c.v) * h, 7.5, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.stroke();
  };
  const refresh = (fromHex) => {
    draw();
    hue.value = String(Math.round(c.h));
    prev.style.backgroundColor = current();
    if (!fromHex) hexInput.value = current();
  };
  const fromPointer = (e) => {
    const r = canvas.getBoundingClientRect();
    c.s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    c.v = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    refresh();
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    fromPointer(e);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (canvas.hasPointerCapture(e.pointerId)) fromPointer(e);
  });
  hue.addEventListener('input', () => {
    c.h = +hue.value;
    refresh();
  });
  hexInput.addEventListener('input', () => {
    let v = hexInput.value.trim().toLowerCase();
    if (v && v[0] !== '#') v = '#' + v;
    if (/^#[0-9a-f]{3}$/.test(v)) v = '#' + [...v.slice(1)].map((ch) => ch + ch).join('');
    if (!/^#[0-9a-f]{6}$/.test(v)) return;
    c = hexToHsv(v);
    refresh(true);
  });
  const ok = () => onOk(current());
  box.querySelector('.cp-ok').addEventListener('click', ok);
  hexInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      ok();
    }
  });
  box.refresh = () => refresh();
  return box;
}
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#color-panel') && !e.target.closest('#notes-toolbar [data-menu="highlight"], #notes-toolbar [data-menu="color"]')) closeColorPanel();
});
// (keeps the cursor in the notes, except when typing a color code)
$('color-panel').addEventListener('mousedown', (e) => {
  if (!e.target.closest('input')) e.preventDefault();
});
window.addEventListener('blur', closeColorPanel);
window.addEventListener('resize', closeColorPanel);
const btnPos = (b) => {
  const r = b.getBoundingClientRect();
  return [r.left, r.bottom + 4];
};
$('notes-toolbar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.cmd) return runNotes(b.dataset.cmd);
  rememberNotesSelection();
  const [x, y] = btnPos(b);
  if (b.dataset.menu === 'size') {
    // like Word: Normal (the default), then point sizes, or type any size
    const current = $('tb-size-label').textContent;
    popupMenu(x, y, [
      { text: 'Normal', selected: current === 'Normal', run: () => runNotes('fontSize', '3') },
      ...RichNotes.SIZE_PRESETS.map((pt) => ({ text: String(pt), selected: current === String(pt), run: () => applyPointSize(pt) })),
      '-',
      { text: 'Custom size…', run: () => customPointSize(current) },
    ]);
  } else if (b.dataset.menu === 'font') {
    const current = $('tb-font-label').textContent;
    popupMenu(x, y, RichNotes.FONTS.map(([name]) => ({ text: name, selected: name === current, run: () => runNotes('fontName', name) })));
    // each name is drawn in its own font
    [...$('ctx-menu').querySelectorAll('.menu-option .label')].forEach((el, i) => (el.style.fontFamily = RichNotes.FONTS[i][1]));
  } else if (b.dataset.menu === 'highlight') {
    openColorPanel(x, y, {
      none: 'No Color',
      onPick: (hex) => {
        runNotes('hiliteColor', hex || 'transparent');
        setToolbarBar('highlight', hex);
      },
    });
  } else if (b.dataset.menu === 'color') {
    openColorPanel(x, y, {
      none: 'Automatic',
      text: true,
      onPick: (hex) => {
        runNotes('foreColor', hex || RichNotes.DEFAULT_TEXT);
        setToolbarBar('color', hex);
      },
    });
  } else if (b.dataset.menu === 'fill') {
    // the Fill button (only there while the cursor is in a table): the picked cells, or the cell the cursor is in
    openFillColors(x, y, pickedCells().length > 1 ? 'picked' : 'cell');
  } else if (b.dataset.menu === 'table') {
    const td = notesCell();
    if (!td) return openTablePicker(x, y);
    const edit = (fn) => () => {
      focusNotes();
      const next = fn(td);
      placeCaret(next && next.isConnected ? next : td.isConnected ? td : null);
      notesEd.dispatchEvent(new Event('input'));
    };
    const picked = pickedCells();
    const fill = (scope) => () => openFillColors(x, y, scope);
    popupMenu(x, y, [
      { label: 'Table' },
      ...(picked.length > 1 ? [{ text: `Fill ${picked.length} selected cells…`, icon: ICON_BUCKET, run: fill('picked') }] : []),
      { text: 'Fill cell…', icon: ICON_BUCKET, run: fill('cell') },
      { text: 'Fill row…', icon: ICON_BUCKET, run: fill('row') },
      { text: 'Fill column…', icon: ICON_BUCKET, run: fill('column') },
      { text: 'Fill table…', icon: ICON_BUCKET, run: fill('table') },
      '-',
      { label: 'Text beside the table' },
      { text: 'Table on the left, text on the right', run: edit((c) => setTableSide(c.closest('table'), 'left')) },
      { text: 'Table on the right, text on the left', run: edit((c) => setTableSide(c.closest('table'), 'right')) },
      { text: 'Table on its own line', run: edit((c) => setTableSide(c.closest('table'), '')) },
      '-',
      { text: 'Reset column widths', run: edit((c) => c.closest('table').querySelectorAll('td[data-w]').forEach((x) => x.removeAttribute('data-w'))) },
      '-',
      { text: 'Insert row above', icon: ICON.plus, run: edit((c) => RichNotes.addRow(c, false)) },
      { text: 'Insert row below', icon: ICON.plus, run: edit((c) => RichNotes.addRow(c, true)) },
      { text: 'Insert column left', icon: ICON.plus, run: edit((c) => RichNotes.addColumn(c, false)) },
      { text: 'Insert column right', icon: ICON.plus, run: edit((c) => RichNotes.addColumn(c, true)) },
      '-',
      { text: deleteRowsLabel(td), icon: ICON.trash, danger: true, run: edit((c) => deleteRowsAt(c)) },
      { text: 'Delete column', icon: ICON.trash, danger: true, run: edit((c) => RichNotes.deleteColumn(c)) },
      { text: 'Delete table', icon: ICON.trash, danger: true, run: edit((c) => c.closest('table').remove()) },
      '-',
      { text: 'Insert another table…', icon: ICON.plus, run: () => openTablePicker(x, y) },
    ]);
  }
});

// The table cells picked with Ctrl + drag.
const pickedCells = () => editMulti.ranges().map((r) => r._cell).filter((c) => c && c.isConnected);
// "Delete row" takes the row of this cell, or every row that has a picked cell when this cell is one of several picked.
function rowsOf(td) {
  const picked = pickedCells().filter((c) => c.closest('table') === td.closest('table'));
  return [...new Set((picked.length > 1 && picked.includes(td) ? picked : [td]).map((c) => c.parentElement))];
}
const deleteRowsLabel = (td) => (rowsOf(td).length > 1 ? `Delete ${rowsOf(td).length} rows` : 'Delete row');
function deleteRowsAt(td) {
  const table = td.closest('table');
  for (const tr of rowsOf(td)) tr.remove();
  editMulti.clear();
  if (!table.rows.length) table.remove(); // (the last row going takes the empty table with it)
}
// The color drop-down for filling the cell the cursor is in, its row or column, the picked cells, or the whole table.
function openFillColors(x, y, scope) {
  const td = notesCell();
  if (!td) return;
  const table = td.closest('table');
  const picked = pickedCells();
  const cells =
    scope === 'picked' ? picked
    : scope === 'cell' ? [td]
    : scope === 'row' ? [...td.parentElement.cells]
    : scope === 'column' ? [...table.rows].map((tr) => tr.cells[td.cellIndex]).filter(Boolean)
    : [...table.querySelectorAll('td')];
  const paint = (name) => {
    focusNotes();
    for (const c of cells) name ? c.setAttribute('data-fill', name) : c.removeAttribute('data-fill');
    if (scope === 'picked') editMulti.clear();
    placeCaret(td);
    notesEd.dispatchEvent(new Event('input'));
  };
  openColorPanel(x, y, {
    title: scope === 'picked' ? `Fill ${picked.length} selected cells` : { cell: 'Fill cell', row: 'Fill row', column: 'Fill column', table: 'Fill table' }[scope],
    none: 'No Color',
    onPick: (hex) => paint(hex ? hex.slice(1) : null),
  });
}
// Put the cursor at the start of a table cell (or back in the notes).
function placeCaret(td) {
  notesEd.focus();
  const sel = getSelection();
  const r = document.createRange();
  if (td) {
    r.selectNodeContents(td);
    r.collapse(true);
  } else {
    r.selectNodeContents(notesEd);
    r.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(r);
  rememberNotesSelection();
  updateToolbar();
}

// Table size picker: hover over the grid, click to insert.
const GRID_ROWS = 6;
const GRID_COLS = 8;
(() => {
  const grid = $('table-grid');
  for (let r = 1; r <= GRID_ROWS; r++)
    for (let c = 1; c <= GRID_COLS; c++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.r = r;
      b.dataset.c = c;
      b.setAttribute('aria-label', `${r} by ${c} table`);
      grid.appendChild(b);
    }
  const mark = (r, c) => {
    for (const b of grid.children) b.classList.toggle('on', +b.dataset.r <= r && +b.dataset.c <= c);
    $('table-size').textContent = r ? `${r} × ${c} table` : 'Insert a table';
  };
  grid.addEventListener('mouseover', (e) => e.target.dataset.r && mark(+e.target.dataset.r, +e.target.dataset.c));
  grid.addEventListener('focusin', (e) => e.target.dataset.r && mark(+e.target.dataset.r, +e.target.dataset.c));
  grid.addEventListener('mouseleave', () => mark(0, 0));
  grid.addEventListener('mousedown', (e) => e.preventDefault());
  grid.addEventListener('click', (e) => {
    if (!e.target.dataset.r) return;
    closeTablePicker();
    insertTable(+e.target.dataset.r, +e.target.dataset.c);
  });
  // a table of any size (the grid only goes to 6 × 8)
  const customTable = () => {
    const rows = Math.max(1, Math.min(50, Math.round(+$('table-rows').value) || 0));
    const cols = Math.max(1, Math.min(20, Math.round(+$('table-cols').value) || 0));
    if (!rows || !cols) return;
    closeTablePicker();
    insertTable(rows, cols);
  };
  $('table-custom-go').addEventListener('click', customTable);
  for (const id of ['table-rows', 'table-cols']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      customTable();
    });
    $(id).addEventListener('blur', () => {
      const max = id === 'table-rows' ? 50 : 20;
      $(id).value = String(Math.max(1, Math.min(max, Math.round(+$(id).value) || 1)));
    });
  }
})();
function openTablePicker(x, y) {
  closeMenu();
  const p = $('table-picker');
  for (const b of $('table-grid').children) b.classList.remove('on');
  $('table-size').textContent = 'Insert a table';
  show(p);
  const r = p.getBoundingClientRect();
  p.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  p.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
}
function closeTablePicker() {
  hide($('table-picker'));
}
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#table-picker') && !e.target.closest('[data-menu="table"]')) closeTablePicker();
});
function insertTable(rows, cols) {
  focusNotes();
  const before = new Set(notesEd.querySelectorAll('table'));
  document.execCommand('insertHTML', false, RichNotes.tableHtml(rows, cols));
  const table = [...notesEd.querySelectorAll('table')].find((t) => !before.has(t));
  placeCaret(table ? table.querySelector('td') : null);
}

// ---------- tables beside text, and dragging tables ----------
const isBlockNode = (n) => !!n && n.nodeType === 1 && /^(DIV|P|UL|OL|TABLE)$/.test(n.tagName);
// Keep somewhere to type after (beside) a table that ends the notes.
function lineAfterTable(table) {
  for (let n = table; n && n !== notesEd; n = n.parentNode) if (n.nextSibling) return;
  const line = document.createElement('div');
  line.appendChild(document.createElement('br'));
  notesEd.appendChild(line);
}
// side: 'left', 'right' or '' (its own line); x: how far in from that side, as a percentage of the notes' width.
function setTableSide(table, side, x = 0) {
  side ? table.setAttribute('data-side', side) : table.removeAttribute('data-side');
  side && x > 0 ? table.setAttribute('data-x', String(Math.min(90, x))) : table.removeAttribute('data-x');
  if (side) lineAfterTable(table);
}
const isBlankLine = (n) => !!n && n.nodeName === 'DIV' && !n.textContent.trim() && !n.querySelector('img,table');
// The places a table can be dropped: the start of each line of the notes.
function noteLines(skip) {
  const lines = [];
  let prev = null;
  for (const n of notesEd.childNodes) {
    if (n === skip) continue;
    if (!prev || prev.nodeName === 'BR' || isBlockNode(prev) || isBlockNode(n)) {
      const r = document.createRange();
      r.selectNode(n);
      const box = r.getClientRects()[0];
      if (box) lines.push({ node: n, top: box.top, bottom: r.getBoundingClientRect().bottom });
    }
    prev = n;
  }
  return lines;
}
// Where the table would go if its top-left corner were put at (left, top). Across it goes exactly there; down it
// goes to the nearest line of text, or below the text by as many blank lines as it takes.
function tableDropAt(table, left, top, width) {
  table.classList.add('table-lifted'); // (measure the text as it is without the table)
  const ed = notesEd.getBoundingClientRect();
  const css = getComputedStyle(notesEd);
  const start = ed.left + parseFloat(css.paddingLeft);
  const full = notesEd.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
  const lineHeight = parseFloat(css.lineHeight) || 20;
  const lines = noteLines(table.parentNode === notesEd ? table : null);
  while (lines.length && isBlankLine(lines[lines.length - 1].node)) lines.pop();
  const end = lines.length ? Math.max(...lines.map((l) => l.bottom)) : ed.top + parseFloat(css.paddingTop) - notesEd.scrollTop;
  table.classList.remove('table-lifted');

  const at = Math.max(0, Math.min(full - width, left - start));
  const side = at + width / 2 <= full / 2 ? 'left' : 'right';
  const x = Math.round(((side === 'left' ? at : full - width - at) / full) * 100);
  const shown = side === 'left' ? start + (x / 100) * full : start + full - (x / 100) * full - width;
  if (!lines.length || top > end - lineHeight / 2) {
    const extra = Math.max(0, Math.min(60, Math.round((top - end) / lineHeight)));
    return { side, x, before: null, extra, left: shown, top: end + extra * lineHeight };
  }
  const line = lines.reduce((best, l) => (Math.abs(l.top - top) < Math.abs(best.top - top) ? l : best));
  return { side, x, before: line.node, extra: 0, left: shown, top: line.top };
}
function moveTable(table, { side, x, before, extra }) {
  let target = before;
  // (its own wrapper line: leave it where it is)
  if (target && target !== table && target.contains(table)) target = target.nextSibling;
  if (target !== table) {
    const { parentNode: from, previousSibling: a, nextSibling: b } = table;
    table.remove();
    // the table was what kept the lines around it apart
    if (a && b && a.parentNode === from && a.nodeName !== 'BR' && !isBlockNode(a) && !isBlockNode(b)) from.insertBefore(document.createElement('br'), b);
    if (from !== notesEd && !from.textContent.trim() && !from.querySelector('img,table')) from.remove();
    if (!target) {
      // (blank lines left at the end, say by an earlier drag, would push it further down than where it was dropped)
      while (isBlankLine(notesEd.lastChild)) notesEd.lastChild.remove();
      for (let i = 0; i < extra; i++) {
        const line = document.createElement('div');
        line.appendChild(document.createElement('br'));
        notesEd.appendChild(line);
      }
    }
    notesEd.insertBefore(table, target && target.parentNode === notesEd ? target : null);
  }
  // (a floated table would otherwise climb up beside a loose line of text just above it)
  const above = table.previousSibling;
  if (side && above && above.nodeName !== 'BR' && !isBlockNode(above)) table.before(document.createElement('br'));
  setTableSide(table, side, x);
  if (before) while (isBlankLine(notesEd.lastChild)) notesEd.lastChild.remove(); // (space an earlier drag left behind)
  if (!table.className) table.removeAttribute('class');
  lineAfterTable(table);
  notesEd.dispatchEvent(new Event('input'));
}
(() => {
  const handle = Object.assign(document.createElement('button'), { type: 'button', className: 'table-handle hidden', textContent: '✥', title: 'Drag to move the table' });
  handle.setAttribute('aria-label', 'Drag to move the table');
  const ghost = Object.assign(document.createElement('div'), { className: 'table-drop hidden' });
  document.body.append(handle, ghost);
  let table = null;
  let drop = null;
  const place = () => {
    const t = table.getBoundingClientRect();
    const ed = notesEd.getBoundingClientRect();
    handle.style.left = `${Math.max(ed.left, t.left - 11)}px`;
    handle.style.top = `${Math.max(ed.top, t.top - 11)}px`;
  };
  const drop_ = () => {
    drop = null;
    table = null;
    hide(handle);
    hide(ghost);
  };
  notesEd.addEventListener('mousemove', (e) => {
    if (drop || e.buttons) return;
    const t = e.target.closest && e.target.closest('table');
    if (!t || !notesEd.contains(t)) return;
    table = t;
    show(handle);
    place();
  });
  document.addEventListener('mousemove', (e) => {
    if (!table || drop || e.target === handle) return;
    const t = table.getBoundingClientRect();
    if (!table.isConnected || e.clientX < t.left - 20 || e.clientX > t.right + 20 || e.clientY < t.top - 20 || e.clientY > t.bottom + 20) drop_();
  });
  document.addEventListener('scroll', () => !drop && table && drop_(), true);
  notesEd.addEventListener('keydown', () => table && drop_());
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !table || !table.isConnected) return;
    e.preventDefault();
    const t = table.getBoundingClientRect();
    // how wide it is once text can sit beside it
    const side = table.getAttribute('data-side');
    if (!side) table.setAttribute('data-side', 'left');
    const width = table.getBoundingClientRect().width;
    if (!side) table.removeAttribute('data-side');
    drop = { started: [e.clientX, e.clientY], grab: [e.clientX - t.left, e.clientY - t.top], width, height: t.height };
  });
  // (listened for on the whole page: the pointer leaves the little handle as soon as it moves)
  document.addEventListener('pointermove', (e) => {
    if (!drop) return;
    if (!drop.at && Math.hypot(e.clientX - drop.started[0], e.clientY - drop.started[1]) < 5) return;
    // near the top or bottom edge, scroll long notes
    const ed = notesEd.getBoundingClientRect();
    if (e.clientY < ed.top + 24) notesEd.scrollTop -= 12;
    else if (e.clientY > ed.bottom - 24) notesEd.scrollTop += 12;
    drop.at = tableDropAt(table, e.clientX - drop.grab[0], e.clientY - drop.grab[1], drop.width);
    ghost.style.width = `${drop.width}px`;
    ghost.style.height = `${drop.height}px`;
    ghost.style.left = `${drop.at.left}px`;
    ghost.style.top = `${drop.at.top}px`;
    show(ghost);
  });
  document.addEventListener('pointerup', () => {
    if (!drop) return;
    if (drop.at && table.isConnected) moveTable(table, drop.at);
    drop_();
  });
  document.addEventListener('pointercancel', () => drop && drop_());
})();

// ---------- dragging a column's edge to make it wider or narrower ----------
// A cell's column number (counting cells that span several columns), and how many columns it covers.
const colSpanOf = (td) => parseInt(td.getAttribute('colspan'), 10) || 1;
function colStart(td) {
  let n = 0;
  for (let c = td.previousElementSibling; c; c = c.previousElementSibling) n += colSpanOf(c);
  return n;
}
// The one-column cells of a column, in every row.
function columnCells(table, col) {
  return [...table.rows].flatMap((tr) => [...tr.cells].filter((c) => colSpanOf(c) === 1 && colStart(c) === col));
}
// The column edge the mouse is on (within a few pixels of a cell's right or left side), or null.
function columnEdgeAt(e) {
  const td = e.target.closest && e.target.closest('td');
  if (!td || !notesEd.contains(td)) return null;
  const r = td.getBoundingClientRect();
  const grab = 5;
  if (Math.abs(e.clientX - r.right) <= grab) return { td, col: colStart(td) + colSpanOf(td) - 1 };
  if (Math.abs(e.clientX - r.left) <= grab && td.previousElementSibling) return { td: td.previousElementSibling, col: colStart(td) - 1 };
  return null;
}
notesEd.addEventListener('mousemove', (e) => {
  if (e.buttons) return;
  notesEd.classList.toggle('col-resize', !!columnEdgeAt(e));
});
notesEd.addEventListener('mouseleave', () => notesEd.classList.remove('col-resize'));
notesEd.addEventListener(
  'mousedown',
  (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const edge = columnEdgeAt(e);
    if (!edge) return;
    e.preventDefault();
    e.stopPropagation();
    const table = edge.td.closest('table');
    // Every column gets its present width first, so only the one being dragged changes.
    const cols = Math.max(...[...table.rows].map((tr) => [...tr.cells].reduce((n, c) => n + colSpanOf(c), 0)));
    // (measured all at once first: sizing one column would otherwise move the others before they are measured)
    const present = [];
    for (let c = 0; c < cols; c++) {
      const cells = columnCells(table, c);
      present.push({ cells, width: Math.round(Math.max(0, ...cells.map((x) => x.getBoundingClientRect().width))) });
    }
    for (const { cells, width } of present) {
      for (const x of cells) if (!x.hasAttribute('data-w') && width >= RichNotes.COL_MIN) x.setAttribute('data-w', String(width)), RichNotes.registerWidth(width);
    }
    const cells = columnCells(table, edge.col);
    if (!cells.length) return;
    const startX = e.clientX;
    const startW = Number(cells[0].getAttribute('data-w')) || Math.round(cells[0].getBoundingClientRect().width);
    const full = notesEd.clientWidth - 24;
    const maxW = Math.max(RichNotes.COL_MIN, Math.min(RichNotes.COL_MAX, full - 20));
    let moved = false;
    const move = (ev) => {
      const w = Math.max(RichNotes.COL_MIN, Math.min(maxW, Math.round(startW + ev.clientX - startX)));
      RichNotes.registerWidth(w);
      for (const c of cells) c.setAttribute('data-w', String(w));
      moved = true;
      notesEd.classList.add('col-resize');
    };
    const up = () => {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseup', up, true);
      notesEd.classList.remove('col-resize');
      if (moved) notesEd.dispatchEvent(new Event('input'));
    };
    document.addEventListener('mousemove', move, true);
    document.addEventListener('mouseup', up, true);
  },
  true
);

// Tab / Shift+Tab move between table cells (Tab in the last cell adds a row). Ctrl+Shift+X: strikethrough.
notesEd.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'x') {
    e.preventDefault();
    return runNotes('strikeThrough');
  }
  if (e.key !== 'Tab') return;
  const td = notesCell();
  if (!td) {
    // Outside a table, Tab adds space (instead of jumping to the next button); in a list it indents the item.
    const sel = getSelection();
    const el = sel.rangeCount ? nodeEl(sel.getRangeAt(0).startContainer) : null;
    const li = el && el.closest('li');
    if (li && notesEd.contains(li)) {
      e.preventDefault();
      document.execCommand(e.shiftKey ? 'outdent' : 'indent');
    } else if (!e.shiftKey) {
      e.preventDefault();
      if (!sel.isCollapsed) sel.collapseToStart(); // (never replaces what's selected)
      document.execCommand('insertText', false, '    ');
    } // Shift+Tab elsewhere still moves on to the previous control
    return;
  }
  e.preventDefault();
  const cells = [...td.closest('table').querySelectorAll('td')];
  const i = cells.indexOf(td);
  if (e.shiftKey) return i > 0 && placeCaret(cells[i - 1]);
  if (i < cells.length - 1) return placeCaret(cells[i + 1]);
  placeCaret(RichNotes.addRow(td, true));
  notesEd.dispatchEvent(new Event('input'));
});

// Pasting (from Word, Outlook, a web page…) keeps simple formatting and drops everything else.
notesEd.addEventListener('paste', (e) => {
  const pictures = [...e.clipboardData.files].filter(isPicture);
  if (pictures.length) {
    e.preventDefault();
    return insertPictures(pictures);
  }
  const html = e.clipboardData.getData('text/html');
  const text = e.clipboardData.getData('text/plain');
  e.preventDefault();
  if (html) document.execCommand('insertHTML', false, RichNotes.sanitize(html));
  else if (text) document.execCommand('insertText', false, text);
});
// Text dragged in from elsewhere is cleaned the same way (moving text within the notes is left alone).
let draggingInNotes = false;
notesEd.addEventListener('dragstart', () => (draggingInNotes = true));
notesEd.addEventListener('dragend', () => (draggingInNotes = false));
notesEd.addEventListener('drop', (e) => {
  if (draggingInNotes) return;
  const dropped = e.dataTransfer ? [...e.dataTransfer.files] : [];
  if (dropped.length) {
    // Pictures go into the notes where they're dropped; other files are attached to the login.
    e.preventDefault();
    const pos = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (pos && notesEd.contains(pos.startContainer)) notesRange = pos;
    const pictures = dropped.filter(isPicture);
    if (pictures.length) insertPictures(pictures);
    const others = dropped.filter((f) => !isPicture(f));
    if (others.length) addFiles(others);
    return;
  }
  const html = e.dataTransfer && e.dataTransfer.getData('text/html');
  if (html) e.preventDefault();
  if (html) {
    const pos = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (pos) {
      getSelection().removeAllRanges();
      getSelection().addRange(pos);
    }
    document.execCommand('insertHTML', false, RichNotes.sanitize(html));
  }
});

// ---------- pictures in notes ----------
// Made smaller (at most 1600 pixels across) and stored inside the note, encrypted with the rest of the vault.
const isPicture = (f) => /^image\/(png|jpeg|gif|webp|bmp)$/.test(f.type);
async function pictureDataUrl(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  let url = c.toDataURL('image/webp', 0.85);
  if (url.length > 2.5e6) url = c.toDataURL('image/webp', 0.6);
  return url;
}
async function insertPictures(files) {
  for (const f of files) {
    try {
      const url = await pictureDataUrl(f);
      focusNotes();
      document.execCommand('insertHTML', false, `<img src="${url}" data-size="m" alt="">`);
      rememberNotesSelection();
    } catch {
      toast(`“${f.name}” couldn’t be opened as a picture`);
    }
  }
}
$('tb-picture').addEventListener('click', () => {
  rememberNotesSelection();
  $('e-picture-input').click();
});
$('e-picture-input').addEventListener('change', () => {
  const files = [...$('e-picture-input').files];
  $('e-picture-input').value = '';
  if (files.length) insertPictures(files);
});
// ---------- hidden sections in notes ----------
// Select text and press Hide: it becomes a section that shows as •••• (with a Show button) when the login is
// opened, like a password. Put the cursor in a hidden section and press the button again to un-hide it.
const secretAround = () => {
  const r = document.activeElement === notesEd && getSelection().rangeCount ? getSelection().getRangeAt(0) : notesRange;
  const el = r && nodeEl(r.startContainer);
  const s = el && el.closest('[data-secret]');
  return s && notesEd.contains(s) ? s : null;
};
// Wraps one selected range in a hidden section (done on the page directly: the browser's own insert would unwrap
// a plain one-line selection again). Returns the new section, or null when there was nothing to hide.
function hideRange(range) {
  if (range.collapsed) return null;
  const box = document.createElement('div');
  box.appendChild(range.cloneContents());
  const html = RichNotes.secretHtml(box.innerHTML);
  if (!html) return null;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const mark = tpl.content.firstChild;
  range.deleteContents();
  range.insertNode(mark);
  return mark;
}
// A selection that runs across table cells (or from text into a table) is cut into pieces: one for each cell it
// touches, and the text outside the tables. Each piece is hidden on its own, so the table's structure is left alone.
function splitAtCells(range) {
  const touched = [...notesEd.querySelectorAll('td')].filter((td) => range.intersectsNode(td));
  const cells = touched.filter((td) => !touched.some((o) => o !== td && o.contains(td)));
  if (!cells.length) return [range];
  if (cells.length === 1 && cells[0].contains(range.startContainer) && cells[0].contains(range.endContainer)) return [range];
  const out = [];
  const clip = (td) => {
    const r = document.createRange();
    r.selectNodeContents(td);
    if (r.compareBoundaryPoints(Range.START_TO_START, range) < 0) r.setStart(range.startContainer, range.startOffset);
    if (r.compareBoundaryPoints(Range.END_TO_END, range) > 0) r.setEnd(range.endContainer, range.endOffset);
    return r;
  };
  // the text around the tables is cut at the last / first piece of text next to each table (so a paragraph's hidden
  // part stays inside that paragraph)
  const lastTextBefore = (el) => {
    let last = null;
    const w = document.createTreeWalker(notesEd, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const p = el.compareDocumentPosition(n);
      if (p & Node.DOCUMENT_POSITION_PRECEDING) last = n;
      else if (!(p & Node.DOCUMENT_POSITION_CONTAINED_BY)) break;
    }
    return last;
  };
  const firstTextAfter = (el) => {
    const w = document.createTreeWalker(notesEd, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const p = el.compareDocumentPosition(n);
      if (p & Node.DOCUMENT_POSITION_FOLLOWING && !(p & Node.DOCUMENT_POSITION_CONTAINED_BY)) return n;
    }
    return null;
  };
  const outside = (a, b) => {
    if (!a || !b) return;
    const r = document.createRange();
    r.setStart(a[0], a[1]);
    r.setEnd(b[0], b[1]);
    if (!r.collapsed && r.toString().trim()) out.push(r);
  };
  const inTable = (n) => !!(nodeEl(n) && nodeEl(n).closest('td'));
  let prevTable = null;
  for (const td of cells) {
    const table = td.closest('table');
    if (table !== prevTable) {
      const before = lastTextBefore(table);
      const afterPrev = prevTable ? firstTextAfter(prevTable) : null;
      const from = prevTable ? afterPrev && [afterPrev, 0] : inTable(range.startContainer) ? null : [range.startContainer, range.startOffset];
      outside(from, before && [before, before.length]);
      prevTable = table;
    }
    out.push(clip(td));
  }
  if (!inTable(range.endContainer)) {
    const after = firstTextAfter(prevTable);
    outside(after && [after, 0], [range.endContainer, range.endOffset]);
  }
  return out;
}
const secretsTouching = (range) => [...notesEd.querySelectorAll('[data-secret]')].filter((s) => range.intersectsNode(s));
// A selected part counts as already hidden when it is inside one hidden section, or is nothing but hidden sections.
function partIsHidden(range) {
  const inSecret = (n) => nodeEl(n) && nodeEl(n).closest('[data-secret]');
  const a = inSecret(range.startContainer);
  if (a && a === inSecret(range.endContainer)) return true;
  if (!secretsTouching(range).length) return false;
  const box = document.createElement('div');
  box.appendChild(range.cloneContents());
  for (const m of box.querySelectorAll('[data-secret]')) m.remove();
  return !box.textContent.trim();
}
// Is the Hide button an Unhide right now? (the cursor is in a hidden section, or everything selected is hidden)
function hideButtonUnhides() {
  const parts = pickedParts();
  return parts.length ? parts.every(partIsHidden) : !!secretAround();
}
// The Hide button and the right-click menu's Hide / Unhide. With several parts picked with Ctrl / ⌘ + double-click,
// every one of them is hidden, or, when they are all hidden already, un-hidden.
function toggleSecret() {
  const parts = pickedParts();
  const caretIn = parts.length ? null : secretAround();
  const unhide = parts.length ? parts.every(partIsHidden) : !!caretIn;
  focusNotes();
  const sel = getSelection();
  if (!sel.rangeCount && parts.length < 2 && !caretIn) return;
  if (unhide) {
    // un-hide: replace each section with what's inside it
    const sections = caretIn ? [caretIn] : [...new Set(parts.flatMap(secretsTouching))];
    let last = null;
    for (const s of sections) {
      const kids = [...s.childNodes];
      last = kids[kids.length - 1] || s.parentNode;
      s.replaceWith(...kids);
    }
    editMulti.clear();
    const r = document.createRange();
    r.setStartAfter(last);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    notesEd.dispatchEvent(new Event('input'));
  } else {
    const todo = (parts.length ? parts.filter((p) => !partIsHidden(p)) : [sel.getRangeAt(0)]).flatMap(splitAtCells);
    let last = null;
    // last one first, so the earlier ones aren't disturbed
    for (const range of todo.slice().reverse()) last = hideRange(range) || last;
    editMulti.clear();
    if (!last) return toast('Select the text you want to hide first');
    const after = document.createRange();
    after.setStartAfter(last);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
    notesEd.dispatchEvent(new Event('input'));
  }
  rememberNotesSelection();
  updateToolbar();
}
$('tb-secret').addEventListener('click', toggleSecret);

// Right-click on selected text in the notes: the menu (made by the main process) gets a Hide / Unhide item too.
notesEd.addEventListener('contextmenu', () => {
  const sel = getSelection();
  const hasSelection = (sel.rangeCount && !sel.isCollapsed) || editMulti.ranges().length > 1;
  window.api.setNotesContext({ canHide: hasSelection || !!secretAround(), unhide: hideButtonUnhides() });
});
// ---------- right-click in any text box: the app's own menu ----------
// (The main process sends what it knows: the misspelled word and suggestions, what can be cut / copied / pasted.)
let lastContext = { x: 0, y: 0, el: null };
document.addEventListener('contextmenu', (e) => (lastContext = { x: e.clientX, y: e.clientY, el: e.target }), true);
const EDIT_ICON = {
  cut: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M8.2 7.5 20 17M8.2 16.5 20 7"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/></svg>',
  paste: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="16" rx="2.5"/><path d="M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1M9 11h6M9 15h4"/></svg>',
  all: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2.5" stroke-dasharray="3 3"/></svg>',
  hide: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.6 3.5M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18"/></svg>',
};
window.api.onEditMenu((info) => {
  const target = lastContext.el && lastContext.el.closest && lastContext.el.closest('input, textarea, [contenteditable="true"]');
  const inNotes = target === notesEd;
  // Put the cursor / selection back where it was (opening the menu may have moved the focus), then act.
  const back = () => {
    if (inNotes) focusNotes();
    else if (target) target.focus();
  };
  const edit = (action) => async () => {
    back();
    await window.api.menuAction(action);
  };
  const items = [];
  if (info.word) {
    for (const s of info.suggestions || [])
      items.push({
        text: s,
        run: async () => {
          back();
          await window.api.spellReplace(s);
        },
      });
    if (!(info.suggestions || []).length) items.push({ text: 'No spelling suggestions', disabled: true, run: () => {} });
    items.push({
      text: 'Add to dictionary',
      run: async () => {
        back();
        await window.api.spellAdd(info.word);
      },
    });
    items.push('-');
  }
  items.push(
    { text: 'Cut', icon: EDIT_ICON.cut, disabled: !info.flags.canCut, run: edit('cut') },
    { text: 'Copy', icon: EDIT_ICON.copy, disabled: !info.flags.canCopy, run: edit('copy') },
    { text: 'Paste', icon: EDIT_ICON.paste, disabled: !info.flags.canPaste, run: edit('paste') }
  );
  if (info.hide && inNotes) {
    items.push('-', { text: info.hide.unhide ? 'Unhide' : 'Hide (like a password)', icon: EDIT_ICON.hide, run: () => toggleSecret() });
  }
  // Right-click inside a table in the notes: add or delete rows and columns.
  const cell = inNotes && lastContext.el.closest('td');
  if (cell && notesEd.contains(cell)) {
    const tableEdit = (fn) => () => {
      focusNotes();
      const next = fn(cell);
      placeCaret(next && next.isConnected ? next : cell.isConnected ? cell : null);
      notesEd.dispatchEvent(new Event('input'));
    };
    items.push(
      '-',
      { label: 'Table' },
      { text: 'Insert row above', icon: ICON.plus, run: tableEdit((c) => RichNotes.addRow(c, false)) },
      { text: 'Insert row below', icon: ICON.plus, run: tableEdit((c) => RichNotes.addRow(c, true)) },
      { text: 'Insert column left', icon: ICON.plus, run: tableEdit((c) => RichNotes.addColumn(c, false)) },
      { text: 'Insert column right', icon: ICON.plus, run: tableEdit((c) => RichNotes.addColumn(c, true)) },
      { text: deleteRowsLabel(cell), icon: ICON.trash, danger: true, run: tableEdit((c) => deleteRowsAt(c)) },
      { text: 'Delete column', icon: ICON.trash, danger: true, run: tableEdit((c) => RichNotes.deleteColumn(c)) },
      { text: 'Delete table', icon: ICON.trash, danger: true, run: tableEdit((c) => c.closest('table').remove()) }
    );
  }
  items.push('-', { text: 'Select all', icon: EDIT_ICON.all, run: edit('selectAll') });
  popupMenu(lastContext.x, lastContext.y, items, { noFocus: true });
});
window.api.onNotesAction((action) => {
  if (action === 'toggleSecret' && !$('edit-pane').classList.contains('hidden')) toggleSecret();
});

// ---------- Ctrl / ⌘ + double-click: pick several separate words ----------
// Double-click a word with Ctrl (Windows) or ⌘ (Mac) held to add it, then do it again elsewhere (another line, another
// part of the page). Copy (Ctrl/⌘+C) copies all of them, one per line; in the editor, Hide hides all of them.
// (Browsers can't select in two places at once, so the picked parts are remembered here and painted with the page's
// highlight feature.)
function multiSelect(container, name, { keepNative }) {
  let ranges = [];
  const paint = () => {
    // table cells picked as a block get a tint (empty cells have no text for the highlight to colour)
    for (const td of container.querySelectorAll('td.cell-picked')) td.classList.remove('cell-picked');
    for (const r of ranges) if (r._cell && r._cell.isConnected) r._cell.classList.add('cell-picked');
    if (!window.CSS || !CSS.highlights || typeof Highlight === 'undefined') return;
    if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
    else CSS.highlights.delete(name);
  };
  const clear = () => {
    if (!ranges.length) return;
    ranges = [];
    paint();
  };
  const inside = (r) => container.contains(r.commonAncestorContainer);
  // Ctrl + drag from one table cell to another → every cell in that block of rows and columns (one column when
  // both ends are in the same one, one row when in the same row); otherwise null.
  const cellOf = (n) => {
    const el = n && n.nodeType === 1 ? n : n && n.parentElement;
    const td = el && el.closest('td');
    return td && container.contains(td) ? td : null;
  };
  const blockBetween = (a, b) => {
    if (!a || !b || a === b) return null;
    const table = a.closest('table');
    if (table !== b.closest('table')) return null;
    const rows = [a.parentElement.rowIndex, b.parentElement.rowIndex].sort((x, y) => x - y);
    const cols = [a.cellIndex, b.cellIndex].sort((x, y) => x - y);
    const out = [];
    for (let i = rows[0]; i <= rows[1]; i++) for (let j = cols[0]; j <= cols[1]; j++) if (table.rows[i] && table.rows[i].cells[j]) out.push(table.rows[i].cells[j]);
    return out.length > 1 ? out : null;
  };
  // While the mouse is down, the cells the drag covers are tinted and the browser's own selection highlight is
  // hidden, so only those cells look selected.
  let dragFrom = null;
  let dragCells = null;
  const showDrag = (cells) => {
    dragCells = cells;
    for (const td of container.querySelectorAll('td.cell-drag')) if (!cells || !cells.includes(td)) td.classList.remove('cell-drag');
    if (cells) for (const td of cells) td.classList.add('cell-drag');
    container.classList.toggle('selecting-cells', !!cells);
  };
  const endDrag = () => {
    dragFrom = null;
    showDrag(null);
  };
  document.addEventListener('mousemove', (e) => {
    if (!dragFrom || !(e.buttons & 1)) return;
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const hover = under && cellOf(under);
    if (!hover) return;
    showDrag(blockBetween(dragFrom, hover)); // (null when back in the first cell: normal text selection)
  });
  document.addEventListener('mouseup', () => {
    if (dragFrom) setTimeout(endDrag, 0); // (after the container's own mouseup has used it)
  });
  const same = (a, b) => a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0;
  const sorted = () => ranges.slice().sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
  container.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.ctrlKey || e.metaKey) {
      dragFrom = cellOf(e.target);
      // keep what was already selected, the first time; the double-click then adds a word
      const s = getSelection();
      if (!ranges.length && s.rangeCount && !s.isCollapsed && inside(s.getRangeAt(0))) {
        ranges.push(s.getRangeAt(0).cloneRange());
        paint();
      }
    } else clear();
  });
  // dragging with Ctrl / ⌘ held selects one more part too (the browser itself keeps only the latest one)
  container.addEventListener('mouseup', (e) => {
    if (e.button !== 0 || !(e.ctrlKey || e.metaKey)) return;
    const s = getSelection();
    // Dragging along a table row or column (or over a block of cells) picks just those cells, not everything in between
    const cells = dragCells;
    if (!cells && (!s.rangeCount || s.isCollapsed)) return;
    const r = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
    if (!cells && !inside(r)) return;
    if (cells) {
      for (const td of cells) {
        if (ranges.some((x) => x._cell === td)) continue;
        const cr = document.createRange();
        cr.selectNodeContents(td);
        cr._cell = td;
        ranges.push(cr);
      }
      s.collapse(cells[cells.length - 1], 0);
      endDrag();
      paint();
      return;
    }
    if (ranges.some((x) => same(x, r))) return;
    ranges.push(r);
    paint();
  });
  container.addEventListener('dblclick', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const s = getSelection();
    if (s.isCollapsed) {
      const pos = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!pos || !inside(pos)) return;
      s.removeAllRanges();
      s.addRange(pos);
      s.modify('move', 'backward', 'word');
      s.modify('extend', 'forward', 'word');
    }
    if (!s.rangeCount || s.isCollapsed) return;
    const r = s.getRangeAt(0).cloneRange();
    if (!inside(r)) return;
    if (!ranges.some((x) => same(x, r))) ranges.push(r);
    paint();
    if (!keepNative) s.removeAllRanges(); // the highlight shows them all alike
  });
  container.addEventListener('copy', (e) => {
    if (ranges.length < 2 && !(ranges.length === 1 && !keepNative)) return;
    const text = sorted().map((r) => r.toString().trim()).join('\n');
    if (!text) return;
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ranges.length && container.contains(document.activeElement) === keepNative) clear();
  });
  return { ranges: sorted, clear, copy: () => sorted().map((r) => r.toString().trim()).join('\n') };
}
const editMulti = multiSelect(notesEd, 'multi-edit', { keepNative: true });
const viewMulti = multiSelect($('v-notes'), 'multi-view', { keepNative: true });
// In a login's page, right-click the picked parts to copy them.
$('v-notes').addEventListener('contextmenu', (e) => {
  const n = viewMulti.ranges().length;
  if (!n) return;
  e.preventDefault();
  popupMenu(e.clientX, e.clientY, [{ text: `Copy ${n === 1 ? 'the selected part' : `${n} selected parts`}`, icon: ICON.note, run: () => window.api.copy(viewMulti.copy()).then((secs) => toast(`Copied — clears in ${secs}s`)) }]);
});

// Click a picture in the notes: change its size, save it, or remove it.
notesEd.addEventListener('click', (e) => {
  const img = e.target.closest('img');
  if (!img) return;
  const r = document.createRange();
  r.selectNode(img);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
  notesRange = r.cloneRange();
  const size = img.getAttribute('data-size') || 'm';
  const setSize = (s) => () => {
    img.setAttribute('data-size', s);
    notesEd.dispatchEvent(new Event('input'));
  };
  popupMenu(e.clientX, e.clientY, [
    { label: 'Picture' },
    { text: 'Small', selected: size === 's', run: setSize('s') },
    { text: 'Medium', selected: size === 'm', run: setSize('m') },
    { text: 'Full width', selected: size === 'l', run: setSize('l') },
    '-',
    { text: 'Save picture…', icon: ICON.out, run: () => savePicture(img) },
    { text: 'Remove picture', icon: ICON.trash, danger: true, run: () => runNotes('delete') },
  ]);
});
async function savePicture(img) {
  const res = await window.api.savePicture(img.getAttribute('src'), (current() && current().title) || 'Picture');
  if (res.ok) toast('Picture saved');
  else if (res.error) toast(res.error);
}
// When viewing a login: click a picture to save it.
$('v-notes').addEventListener('click', (e) => {
  const img = e.target.closest('img');
  if (img) popupMenu(e.clientX, e.clientY, [{ text: 'Save picture…', icon: ICON.out, run: () => savePicture(img) }]);
});

// ---------- files attached to a login ----------
const MAX_FILE = 10 * 1024 * 1024;
const MAX_LOGIN_FILES = 25 * 1024 * 1024;
let editorFiles = []; // in the editor: { id, name, type, size, data? (new ones only) }
const fileSize = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const FILE_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h8l5 5v13H6Z"/><path d="M14 3v5h5"/></svg>';
function fileRow(f, buttons) {
  const li = document.createElement('li');
  li.insertAdjacentHTML('afterbegin', FILE_ICON);
  const body = Object.assign(document.createElement('div'), { className: 'file-body' });
  body.append(
    Object.assign(document.createElement('div'), { className: 'file-name', textContent: f.name, title: f.name }),
    Object.assign(document.createElement('div'), { className: 'file-size', textContent: fileSize(f.size) + (f.data ? ' · new' : '') })
  );
  li.append(body);
  for (const [text, run, cls] of buttons.filter(Boolean)) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'reminder-cancel' + (cls ? ' ' + cls : ''), textContent: text });
    b.addEventListener('click', run);
    li.append(b);
  }
  return li;
}
function renderEditorFiles() {
  $('e-file-list').replaceChildren(
    ...editorFiles.map((f) =>
      fileRow(f, [
        [
          'Remove',
          () => {
            editorFiles = editorFiles.filter((x) => x !== f);
            renderEditorFiles();
          },
        ],
      ])
    )
  );
  $('e-file-list').classList.toggle('hidden', !editorFiles.length);
}
const readBase64 = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
async function addFiles(files) {
  for (const f of files) {
    const total = editorFiles.reduce((n, x) => n + x.size, 0);
    if (f.size > MAX_FILE) {
      toast(`“${f.name}” is too big. Files can be up to 10 MB.`);
      continue;
    }
    if (total + f.size > MAX_LOGIN_FILES) {
      toast('The files on one login can add up to 25 MB at most.');
      break;
    }
    try {
      editorFiles.push({ id: 'new-' + Math.random().toString(36).slice(2), name: f.name, type: f.type, size: f.size, data: await readBase64(f) });
    } catch {
      toast(`“${f.name}” couldn’t be read`);
    }
  }
  renderEditorFiles();
}
$('e-file-add').addEventListener('click', () => $('e-file-input').click());
$('e-file-input').addEventListener('change', () => {
  const files = [...$('e-file-input').files];
  $('e-file-input').value = '';
  if (files.length) addFiles(files);
});
// Everyday documents and pictures can be opened; anything else (e.g. programs) can only be saved.
const OPENABLE = /\.(pdf|txt|csv|md|rtf|png|jpe?g|gif|webp|bmp|heic|tiff?|docx?|xlsx?|pptx?|odt|ods|odp|pages|numbers|key)$/i;
function renderViewFiles(e) {
  const files = e.attachments || [];
  $('v-file-list').replaceChildren(
    ...files.map((f) =>
      fileRow(f, [
        previewKind(f.name) && ['Preview', () => previewFile(e, f)],
        !previewKind(f.name) &&
          OPENABLE.test(f.name) && [
            'Open',
            async () => {
              const res = await window.api.openFile(e.id, f.id);
              if (res.notOpenable) toast('This kind of file can’t be opened from Password Vault. Use Save instead.');
              else if (!res.ok && res.error) toast(res.error);
            },
          ],
        [
          'Save',
          async () => {
            const res = await window.api.saveFile(e.id, f.id);
            if (res.ok) toast(`Saved “${f.name}”`);
            else if (res.error) toast(res.error);
          },
          'primary',
        ],
      ])
    )
  );
  $('v-files-field').classList.toggle('hidden', !files.length);
}

// ---------- previewing a file inside the app ----------
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
function previewKind(name) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
  if (!ext) return null;
  const x = ext.toLowerCase();
  if (IMAGE_TYPES[x]) return 'image';
  if (x === 'pdf') return 'pdf';
  if (['txt', 'csv', 'md', 'log', 'json', 'xml', 'tsv'].includes(x)) return 'text';
  return null;
}
let previewing = null; // { entryId, file }
// PDFs are drawn page by page onto canvases (pdf.js) instead of Chromium's built-in viewer, which only filled the top
// of the box and had its own scroll bar. The pages scroll inside .preview-body, which has the app's usual scroll bar.
let pdfjsLoading = null;
function loadPdfjs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfjsLoading) {
    pdfjsLoading = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'vendor/pdf.min.js';
      sc.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
        resolve(window.pdfjsLib);
      };
      sc.onerror = () => reject(new Error('pdf.js failed to load'));
      document.head.append(sc);
    });
    pdfjsLoading.catch(() => { pdfjsLoading = null; });
  }
  return pdfjsLoading;
}
let pdfDoc = null;
let pdfRun = 0; // bumped whenever a preview opens or closes, so a half-drawn PDF stops
async function drawPdf(bytes, body, run) {
  try {
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    if (run !== pdfRun) { doc.destroy(); return; }
    pdfDoc = doc;
    body.replaceChildren();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(body.clientWidth - 24, 200);
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      if (run !== pdfRun) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (width / base.width) * ratio });
      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-page';
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      body.append(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    }
  } catch (err) {
    if (run !== pdfRun) return;
    body.classList.remove('pdf');
    body.replaceChildren(Object.assign(document.createElement('div'), { className: 'preview-none', textContent: 'This PDF can’t be previewed here. Use Save to get it.' }));
  }
}
function closePreview() {
  pdfRun++;
  if (pdfDoc) pdfDoc.destroy().catch(() => {});
  pdfDoc = null;
  previewing = null;
  $('preview-body').classList.remove('pdf');
  $('preview-body').replaceChildren();
  hide($('preview-modal'));
}
async function previewFile(entry, f) {
  const res = await window.api.getFile(entry.id, f.id);
  if (!res || !res.ok) return res && res.error ? toast(res.error) : undefined;
  closePreview();
  previewing = { entryId: entry.id, file: f };
  $('preview-title').textContent = f.name;
  $('preview-sub').textContent = `${fileSize(f.size)} · attached to “${entry.title}”`;
  const body = $('preview-body');
  const kind = previewKind(f.name);
  if (kind === 'image') {
    const ext = /\.([a-z0-9]+)$/i.exec(f.name)[1].toLowerCase();
    const img = document.createElement('img');
    img.alt = f.name;
    img.src = `data:${IMAGE_TYPES[ext]};base64,${res.data}`;
    body.replaceChildren(img);
  } else if (kind === 'pdf') {
    const bytes = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0));
    body.classList.add('pdf');
    body.replaceChildren(Object.assign(document.createElement('div'), { className: 'preview-none', textContent: 'Opening…' }));
    drawPdf(bytes, body, ++pdfRun);
  } else if (kind === 'text') {
    const bytes = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0));
    let text = new TextDecoder('utf-8').decode(bytes.subarray(0, 300000));
    if (bytes.length > 300000) text += '\n\n… (the rest is left out of the preview; use Save to get the whole file)';
    const pre = document.createElement('pre');
    pre.textContent = text;
    body.replaceChildren(pre);
  } else {
    body.replaceChildren(Object.assign(document.createElement('div'), { className: 'preview-none', textContent: 'This kind of file can’t be previewed. Use Save to get it.' }));
  }
  show($('preview-modal'));
  $('preview-close').focus();
}
$('preview-close').addEventListener('click', closePreview);
$('preview-modal').addEventListener('mousedown', (e) => {
  if (e.target === $('preview-modal')) closePreview();
});
$('preview-save').addEventListener('click', async () => {
  if (!previewing) return;
  const { entryId, file } = previewing;
  const res = await window.api.saveFile(entryId, file.id);
  if (res.ok) toast(`Saved “${file.name}”`);
  else if (res.error) toast(res.error);
});

// ---------- dragging files into the app ----------
// Anywhere in the window: a file dropped while a login is open is added to it (no need to press Edit). Dropped on a
// login in the sidebar it goes to that login. While editing, it joins the files that are saved with the login.
const MAX_FILES_PER_LOGIN = 20;
async function attachToEntry(id, files) {
  const e = entries.find((x) => x.id === id);
  if (!e) return;
  const existing = (e.attachments || []).map(({ id: fid, name, type, size }) => ({ id: fid, name, type, size }));
  let total = existing.reduce((n, x) => n + x.size, 0);
  const added = [];
  for (const f of files) {
    if (existing.length + added.length >= MAX_FILES_PER_LOGIN) {
      toast(`A login can hold up to ${MAX_FILES_PER_LOGIN} files.`);
      break;
    }
    if (f.size > MAX_FILE) {
      toast(`“${f.name}” is too big. Files can be up to 10 MB.`);
      continue;
    }
    if (total + f.size > MAX_LOGIN_FILES) {
      toast('The files on one login can add up to 25 MB at most.');
      break;
    }
    try {
      added.push({ id: 'new-' + Math.random().toString(36).slice(2), name: f.name, type: f.type, size: f.size, data: await readBase64(f) });
      total += f.size;
    } catch {
      toast(`“${f.name}” couldn’t be read`);
    }
  }
  if (!added.length) return;
  const res = await window.api.save({ ...e, attachments: [...existing, ...added] });
  if (res && res.locked) return;
  if (res && res.ok === false) return toast(res.error || 'Couldn’t add the file');
  await loadData();
  if (viewingLogin(id)) selectEntry(id);
  toast(added.length === 1 ? `Added “${added[0].name}” to “${e.title}”` : `Added ${added.length} files to “${e.title}”`);
}

const dragHasFiles = (e) => !draggingInNotes && !draggingId && !draggingFolder && e.dataTransfer && [...e.dataTransfer.types].includes('Files');
const appOpen = () => !$('app-screen').classList.contains('hidden');
// What a file dropped at `el` would do: { kind: 'login', id } | { kind: 'folder', name } | { kind: 'editor' } | { kind: 'none' }
function fileDropTarget(el) {
  if (!appOpen()) return { kind: 'none' };
  const row = el && el.closest ? el.closest('#entry-list li') : null;
  if (row && row.classList.contains('folder-head')) return { kind: 'folder', name: row.dataset.folder, row };
  if (row && row.dataset.id) return { kind: 'login', id: row.dataset.id, row };
  if (!$('edit-pane').classList.contains('hidden')) return { kind: 'editor' };
  if (!$('view-pane').classList.contains('hidden') && selectedId) return { kind: 'login', id: selectedId };
  return { kind: 'none' };
}
let springTimer = null;
let springFolder = null;
function clearFileDropMarks() {
  document.querySelectorAll('#entry-list .file-drop').forEach((x) => x.classList.remove('file-drop'));
  clearTimeout(springTimer);
  springTimer = null;
  springFolder = null;
}
function endFileDrag() {
  clearFileDropMarks();
  hide($('drop-overlay'));
}
function describeFileDrop(t) {
  const title = (id) => (entries.find((x) => x.id === id) || {}).title || 'this login';
  if (t.kind === 'login') return `Drop to add the file to “${title(t.id)}”`;
  if (t.kind === 'editor') return 'Drop to attach the file to this login';
  if (t.kind === 'folder') return 'Hold here to open the folder, then drop on a login';
  return 'Drop it on a login in the list to add it there';
}
document.addEventListener('dragover', (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault(); // (otherwise the window would try to open the file)
  if (!appOpen()) return;
  const t = fileDropTarget(e.target);
  e.dataTransfer.dropEffect = t.kind === 'none' || t.kind === 'folder' ? 'none' : 'copy';
  $('drop-label').textContent = describeFileDrop(t);
  show($('drop-overlay'));
  document.querySelectorAll('#entry-list .file-drop').forEach((x) => x !== t.row && x.classList.remove('file-drop'));
  if (t.row && t.kind === 'login') t.row.classList.add('file-drop');
  if (t.kind === 'folder' && collapsedFolders.has(t.name)) {
    if (springFolder !== t.name) {
      clearTimeout(springTimer);
      springFolder = t.name;
      springTimer = setTimeout(() => {
        collapsedFolders.delete(t.name);
        saveCollapsed();
        renderList();
        springFolder = null;
      }, 600);
    }
  } else if (t.kind !== 'folder') {
    clearTimeout(springTimer);
    springFolder = null;
  }
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) endFileDrag();
});
document.addEventListener('dragend', endFileDrag);
document.addEventListener('drop', (e) => {
  const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
  if (!files.length || draggingInNotes) return;
  const handledByNotes = e.defaultPrevented && notesEd.contains(e.target); // the notes took it (pictures go in the text)
  e.preventDefault();
  endFileDrag();
  if (handledByNotes) return;
  const t = fileDropTarget(e.target);
  if (t.kind === 'editor') addFiles(files);
  else if (t.kind === 'login') {
    if (!$('edit-pane').classList.contains('hidden') && editingId === t.id) addFiles(files);
    else attachToEntry(t.id, files);
  } else if (t.kind === 'folder') toast('Drop it on a login inside the folder to add the file there.');
  else if (appOpen()) toast('Drop it on a login in the list to add the file there.');
});

// ---------- folder picker in the editor (styled to match the app) ----------
function setEditorFolder(name) {
  $('e-folder').value = name || '';
  $('folder-trigger-label').textContent = name ? folderLabel(name) : 'No folder';
  $('folder-trigger').classList.toggle('no-folder', !name); // (not "empty": that class is the welcome screen's)
}

function closeFolderPicker() {
  hide($('folder-menu'));
  $('folder-trigger').classList.remove('open');
  $('folder-trigger').setAttribute('aria-expanded', 'false');
}

function openFolderPicker() {
  const menu = $('folder-menu');
  menu.replaceChildren();
  const current = $('e-folder').value;
  const option = (text, value, icon, depth = 0) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'menu-option' + (value === current ? ' selected' : '');
    b.setAttribute('role', 'option');
    b.insertAdjacentHTML('afterbegin', icon);
    if (depth) b.prepend(menuIndent(depth));
    b.appendChild(Object.assign(document.createElement('span'), { className: 'label', textContent: text }));
    b.appendChild(Object.assign(document.createElement('span'), { className: 'check', textContent: '✓' }));
    b.addEventListener('click', () => {
      setEditorFolder(value);
      closeFolderPicker();
    });
    return b;
  };
  menu.appendChild(option('No folder', '', ICON.out));
  // folders the vault knows about, plus one typed for this login that isn't saved yet
  const names = new Set([...allFolders, ...(current ? [current] : [])]);
  for (const n of [...names]) for (let p = parentOf(n); p; p = parentOf(p)) names.add(p);
  if (names.size) menu.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
  for (const f of treeOrder(names)) menu.appendChild(option(leafName(f), f, ICON.folder, depthOf(f)));
  menu.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
  const nb = document.createElement('button');
  nb.type = 'button';
  nb.className = 'menu-option';
  nb.insertAdjacentHTML('afterbegin', ICON.folderPlus);
  nb.appendChild(Object.assign(document.createElement('span'), { className: 'label', textContent: 'New folder…' }));
  nb.addEventListener('click', async () => {
    closeFolderPicker();
    const name = await ask({
      title: 'New folder',
      text: 'This login will go in the new folder when you save.',
      placeholder: 'Folder name, e.g. Google accounts',
      ok: 'Use this folder',
      validate: (v) => (!v ? 'Give the folder a name.' : null),
    });
    if (!name) return;
    const existing = allFolders.find((f) => sameName(f, name));
    setEditorFolder(existing || name);
  });
  menu.appendChild(nb);
  show(menu);
  $('folder-trigger').classList.add('open');
  $('folder-trigger').setAttribute('aria-expanded', 'true');
  const sel = menu.querySelector('.selected') || menu.querySelector('button');
  if (sel) sel.focus({ preventScroll: true });
}

$('folder-trigger').addEventListener('click', () => ($('folder-menu').classList.contains('hidden') ? openFolderPicker() : closeFolderPicker()));
$('folder-menu').addEventListener('keydown', (e) => {
  const opts = [...$('folder-menu').querySelectorAll('button')];
  const i = opts.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') opts[Math.min(i + 1, opts.length - 1)].focus();
  else if (e.key === 'ArrowUp') opts[Math.max(i - 1, 0)].focus();
  else if (e.key === 'Escape') {
    e.stopPropagation();
    closeFolderPicker();
    $('folder-trigger').focus();
  } else return;
  e.preventDefault();
});
$('ctx-menu').addEventListener('keydown', (e) => {
  const opts = [...$('ctx-menu').querySelectorAll('button')];
  const i = opts.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') opts[Math.min(i + 1, opts.length - 1)].focus();
  else if (e.key === 'ArrowUp') opts[Math.max(i - 1, 0)].focus();
  else if (e.key === 'Escape') closeMenu();
  else return;
  e.preventDefault();
});

// ---------- icon picker ----------
let editingIcon = null; // icon chosen in the editor (null = automatic)
const editorEntry = () => ({ kind: editingKind, title: $('e-title').value, url: $('e-url').value });
function updateEditorIcon() {
  $('e-icon').replaceChildren(avatarFor(editorEntry(), editingIcon));
}
$('e-title').addEventListener('input', updateEditorIcon);
$('e-url').addEventListener('input', updateEditorIcon);

const EMOJIS = '🔐 🔑 🗝️ 🛡️ 🔒 💳 🏦 💰 💵 🪙 📈 🧾 🛒 🛍️ 📦 🍔 🍕 ☕ 🎮 🎧 🎵 🎬 📺 📷 📱 💻 🖥️ ⌚ 🖨️ ☁️ 📧 💬 📞 🌐 🏠 🏢 🏫 🏥 🚗 ✈️ 🚆 🏨 🗺️ 🎓 📚 📝 🗂️ 📁 🧰 🛠️ ⚙️ 🧪 💼 👔 👨‍💻 👩‍💻 ❤️ ⭐ 🔥 ⚡ 🌱 🐾 🎁 🎉 🏆 ⚽ 🏀 🎾 🧘 💊 🩺 👶 👪'.split(' ');

function iconTab(name) {
  document.querySelectorAll('.icon-tabs .toggle-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.icon-tab').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== name));
  // the action buttons for the Upload and Letter tabs sit beside Cancel
  $('upload-btn').classList.toggle('hidden', name !== 'upload');
  $('letter-btn').classList.toggle('hidden', name !== 'letter');
  if (name === 'logos') $('logo-search').focus();
  if (name === 'emoji') $('emoji-input').focus();
}
document.querySelectorAll('.icon-tabs .toggle-btn').forEach((b) => b.addEventListener('click', () => iconTab(b.dataset.tab)));

function chooseIcon(icon) {
  editingIcon = icon;
  updateEditorIcon();
  hide($('icon-modal'));
}

function renderLogoGrid() {
  const q = squash($('logo-search').value);
  const grid = $('logo-grid');
  grid.replaceChildren();
  // With nothing typed: the everyday ones. Typing searches the whole library (thousands of logos).
  const matches = BRANDS.filter(
    (b) => (q ? squash(b.title).includes(q) || b.id.includes(q) || (b.alias || []).some((a) => a.includes(q)) : b.a)
  );
  // Names that start with what was typed come first.
  if (q) matches.sort((a, b) => Number(squash(b.title).startsWith(q)) - Number(squash(a.title).startsWith(q)));
  const LIMIT = q ? 300 : 600; // (drawing thousands of tiles at once would be slow)
  const list = matches.slice(0, LIMIT);
  for (const b of list) {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'icon-cell' + (editingIcon && editingIcon.type === 'brand' && editingIcon.id === b.id ? ' selected' : '');
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = b.title;
    cell.append(brandTile(b), t);
    cell.addEventListener('click', () => chooseIcon({ type: 'brand', id: b.id }));
    grid.appendChild(cell);
  }
  const note = (text) => {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    grid.appendChild(p);
  };
  if (!list.length) note('No logo with that name. Try Upload to add your own image.');
  else if (!q) note(`These are the everyday ones. Type a name to search all ${BRANDS.length.toLocaleString()} logos.`);
  else if (matches.length > LIMIT) note(`Showing the first ${LIMIT} of ${matches.length.toLocaleString()}. Type more of the name to narrow it down.`);
}
$('logo-search').addEventListener('input', renderLogoGrid);

function renderEmojiGrid() {
  const grid = $('emoji-grid');
  grid.replaceChildren();
  for (const em of EMOJIS) {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'icon-cell';
    cell.textContent = em;
    cell.addEventListener('click', () => chooseIcon({ type: 'emoji', value: em }));
    grid.appendChild(cell);
  }
}
$('emoji-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const v = $('emoji-input').value.trim();
  if (v) chooseIcon({ type: 'emoji', value: [...v].slice(0, 8).join('') });
});
$('emoji-input').addEventListener('input', () => {
  // A pasted/typed emoji is chosen straight away (anything that isn't plain letters/numbers).
  const v = $('emoji-input').value.trim();
  if (v && /\p{Extended_Pictographic}/u.test(v)) chooseIcon({ type: 'emoji', value: [...v].slice(0, 8).join('') });
});

$('upload-btn').addEventListener('click', () => $('upload-file').click());
$('upload-file').addEventListener('change', async () => {
  const file = $('upload-file').files[0];
  $('upload-file').value = '';
  $('upload-error').textContent = '';
  if (!file) return;
  if (file.size > 15 * 1024 * 1024) return ($('upload-error').textContent = 'That image is too large (over 15 MB).');
  try {
    // Crop to a centred square and shrink to 96×96 so it stays tiny inside the vault.
    const bmp = await createImageBitmap(file);
    const side = Math.min(bmp.width, bmp.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 96, 96);
    const data = canvas.toDataURL('image/png');
    $('upload-preview').replaceChildren(avatarFor(editorEntry(), { type: 'image', data }));
    chooseIcon({ type: 'image', data });
  } catch {
    $('upload-error').textContent = "Couldn't read that image. Try a PNG or JPG.";
  }
});

$('letter-btn').addEventListener('click', () => chooseIcon({ type: 'letter' }));

$('e-icon-btn').addEventListener('click', () => {
  $('logo-search').value = $('e-title').value.trim();
  renderLogoGrid();
  if (!$('logo-grid').querySelector('.icon-cell')) {
    $('logo-search').value = '';
    renderLogoGrid();
  }
  renderEmojiGrid();
  $('emoji-input').value = '';
  $('upload-error').textContent = '';
  $('upload-preview').replaceChildren(avatarFor(editorEntry(), editingIcon && editingIcon.type === 'image' ? editingIcon : { type: 'letter' }));
  $('letter-preview').replaceChildren(avatarFor(editorEntry(), { type: 'letter' }));
  const tab = editingIcon ? { brand: 'logos', emoji: 'emoji', image: 'upload', letter: 'letter' }[editingIcon.type] : 'logos';
  show($('icon-modal'));
  iconTab(tab || 'logos');
});
$('icon-cancel').addEventListener('click', () => hide($('icon-modal')));
$('icon-modal').addEventListener('mousedown', (e) => {
  if (e.target === $('icon-modal')) hide($('icon-modal'));
});

$('add-btn').addEventListener('click', () => {
  const r = $('add-btn').getBoundingClientRect();
  addMenu(r.left, r.bottom + 4, '');
});
$('edit-btn').addEventListener('click', () => openEditor(current()));
$('cancel-btn').addEventListener('click', () => {
  editorBaseline = editorSnapshot(); // Cancel really does throw the changes away
  selectedId ? selectEntry(selectedId) : showPane(null);
});

let editPassTimer = null;
$('e-reveal').addEventListener('click', () => {
  const input = $('e-password');
  input.type = input.type === 'password' ? 'text' : 'password';
  $('e-reveal').textContent = input.type === 'password' ? 'Show' : 'Hide';
  clearTimeout(editPassTimer);
  // (the same time as for a login's page: Settings → Showing passwords)
  if (input.type === 'text' && revealSeconds > 0) {
    editPassTimer = setTimeout(() => {
      input.type = 'password';
      $('e-reveal').textContent = 'Show';
    }, revealSeconds * 1000);
  }
});

function updateStrength() {
  const { score, label } = strength($('e-password').value);
  const colors = ['transparent', 'var(--negative)', 'var(--warning)', 'var(--tan)', 'var(--positive)'];
  $('strength-bar').style.width = `${score * 25}%`;
  $('strength-bar').style.background = colors[score];
  $('strength-label').textContent = label;
}
$('e-password').addEventListener('input', updateStrength);

$('g-length').addEventListener('input', () => ($('g-length-val').textContent = $('g-length').value));

async function generateInto() {
  const pw = await window.api.generate({
    length: Number($('g-length').value),
    upper: $('g-upper').checked,
    lower: $('g-lower').checked,
    digits: $('g-digits').checked,
    symbols: $('g-symbols').checked,
  });
  $('e-password').value = pw;
  $('e-password').type = 'text';
  $('e-reveal').textContent = 'Hide';
  updateStrength();
}
$('g-btn').addEventListener('click', generateInto);

// What's in the editor right now, to tell whether anything was changed since it was opened.
const editorSnapshot = () =>
  JSON.stringify([
    editingKind,
    $('e-title').value,
    $('e-username').value,
    $('e-password').value,
    $('e-url').value,
    editorSubsites.map((s) => [s.url, s.description]),
    RichNotes.sanitize($('e-notes').innerHTML),
    $('e-folder').value,
    editingIcon,
    editorFiles.map((f) => f.id),
    editorReminders.pending.length,
  ]);
let editorBaseline = '';
const editorOpen = () => !$('edit-pane').classList.contains('hidden') && !$('app-screen').classList.contains('hidden');
const editorDirty = () => editorOpen() && editorSnapshot() !== editorBaseline;

$('edit-pane').addEventListener('submit', async (e) => {
  e.preventDefault();
  await saveEditor();
});

/**
 * Save what's in the editor. `auto`: the app is about to close or restart (e.g. for an update), so nothing is
 * asked or shown, an empty name becomes "Untitled", and it never needs the user.
 */
async function saveEditor({ auto = false } = {}) {
  if (!$('e-title').value.trim()) {
    if (!auto) {
      $('e-title').focus();
      return toast('Please give this entry a name');
    }
    $('e-title').value = 'Untitled';
  }
  // Notes: plain text always (search, older versions of the app), plus the cleaned formatting if there is any.
  const notesHtml = RichNotes.sanitize($('e-notes').innerHTML);
  const isNote = editingKind === 'note';
  const saved = await window.api.save({
    id: editingId,
    kind: editingKind,
    title: $('e-title').value,
    username: isNote ? '' : $('e-username').value,
    password: isNote ? '' : $('e-password').value,
    url: isNote ? '' : $('e-url').value,
    subsites: isNote ? [] : editorSubsites.map(({ id, url, description }) => ({ id, url, description })),
    notes: RichNotes.toText(notesHtml),
    notesHtml: RichNotes.hasFormatting(notesHtml) ? notesHtml : '',
    // existing files are sent by id only (their contents stay in the vault); new ones carry their contents
    attachments: editorFiles.map(({ id, name, type, size, data }) => (data ? { id, name, type, size, data } : { id, name, type, size })),
    folder: $('e-folder').value,
    icon: editingIcon, // null = automatic (matching logo or first letter)
  });
  if (saved && saved.locked) return null; // master password changed on another computer; lock screen explains
  if (saved && saved.ok === false) {
    if (!auto) toast(saved.error || 'Couldn’t save this login');
    return null;
  }
  const added = await applyEditorReminders(saved);
  editorBaseline = editorSnapshot(); // saved: nothing left to save when the editor closes
  if (auto) return { saved: true, title: saved.title };
  await loadData();
  toast(added ? `Saved, with ${added} new reminder${added === 1 ? '' : 's'}` : 'Saved');
  selectEntry(saved.id);
  return { saved: true, title: saved.title };
}

// a brand-new, completely empty entry isn't worth keeping
const editorIsEmptyNew = () =>
  !editingId && !$('e-title').value.trim() && !$('e-username').value && !$('e-password').value && !$('e-url').value && !$('e-notes').textContent.trim() && !editorFiles.length && !editorSubsites.some((s) => s.url.trim());

// Clicking away from an unfinished login / note (another login, Settings, Add, Lock…) saves it instead of
// throwing it away. Only Cancel (or Esc) discards. Call this before the editor's contents are replaced or hidden.
function autosaveOnLeave() {
  if (!editorOpen() || !editorDirty() || editorIsEmptyNew()) return;
  editorBaseline = editorSnapshot(); // (counts as saved, so nothing saves it twice)
  saveEditor({ auto: true })
    .then(async (r) => {
      if (!r || !r.saved) return toast('Couldn’t save what you were typing');
      await loadData();
      renderList();
      toast(`Saved “${r.title}”`);
    })
    .catch(() => toast('Couldn’t save what you were typing'));
}

// The app is about to close or restart for an update: save an unfinished login / note first, so nothing is lost.
window.api.onFlush(async () => {
  try {
    if (!editorDirty()) return { saved: false };
    if (editorIsEmptyNew()) return { saved: false };
    return (await saveEditor({ auto: true })) || { saved: false };
  } catch {
    return { saved: false };
  }
});
// After the restart: say what was saved.
async function showSavedNotice() {
  const notice = await window.api.takeNotice();
  if (notice) toast(notice);
}

async function deleteLogin(e) {
  if (!e) return;
  // (The app's own pop-up, not the browser's confirm(): on Windows that one can leave text fields
  // unable to take typing until you switch windows.)
  const n = reminderCache.upcoming.filter((r) => r.loginId === e.id).length;
  const also = n ? ` Its ${n} reminder${n === 1 ? '' : 's'} will be deleted too.` : '';
  const sure = await ask({ title: `Delete “${e.title}”?`, text: 'This cannot be undone.' + also, ok: 'Delete', danger: true, input: false });
  if (!sure) return;
  const res = await window.api.remove(e.id);
  if (res && res.locked) return;
  await loadData();
  const wasOpen = selectedId === e.id;
  if (wasOpen) selectedId = null;
  renderList();
  if (wasOpen) showPane(null);
  renderReminders();
  toast(`Deleted “${e.title}”`);
}
$('delete-btn').addEventListener('click', () => deleteLogin(current()));

function editLogin(e) {
  if (!e) return;
  selectedId = e.id;
  renderList();
  openEditor(e);
}

// ---------- reminders: your own message, after a timer or at a date & time ----------
let reminderFor = null; // the login a new reminder is about (or null)
let reminderForEditor = false; // made inside the login editor: kept until the login is saved
let reminderWhen = 'timer';
let reminderUnit = 'hours';
let reminderRepeat = '';
let reminderCache = { upcoming: [], recent: [] };
const REPEAT_TEXT = { day: 'Every day', week: 'Every week', month: 'Every month', monthEnd: 'Last day of every month', year: 'Every year' };
const REPEAT_SHORT = { day: 'every day', week: 'every week', month: 'every month', monthEnd: 'on the last day of every month', year: 'every year' };
const lastDayOf = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0, d.getHours(), d.getMinutes());
const UNIT_MS = { minutes: 6e4, hours: 36e5, days: 864e5, weeks: 6048e5 };
const pad2 = (n) => String(n).padStart(2, '0');
const localInputValue = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const whenText = (d) => new Date(d).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function reminderAt() {
  let d;
  if (reminderWhen === 'timer') {
    const n = Number($('reminder-amount').value);
    if (!Number.isFinite(n) || n <= 0 || n > 999) return null;
    d = new Date(Date.now() + n * UNIT_MS[reminderUnit]);
  } else {
    const v = $('reminder-at').value;
    d = v ? new Date(v) : null; // "YYYY-MM-DDTHH:MM" is read as local time
    if (!d || Number.isNaN(d.getTime())) return null;
  }
  // "Month end": the last day of that month (28th–31st), at the same time.
  return reminderRepeat === 'monthEnd' ? lastDayOf(d) : d;
}
function updateReminderPreview() {
  const at = reminderAt();
  const text = $('reminder-when-text');
  text.parentElement.classList.toggle('warn', !!at && at <= Date.now());
  if (!at) text.textContent = reminderWhen === 'timer' ? 'Choose how long, from 1 to 999.' : 'Choose a date and time.';
  else if (at <= Date.now()) text.textContent = 'That time has already passed. Choose a time in the future.';
  else text.textContent = `You’ll get it on ${whenText(at)}${reminderRepeat ? `, then ${REPEAT_SHORT[reminderRepeat]}` : ''}.`;
  if (reminderWhen === 'date') renderCalendar();
}
function setReminderRepeat(v) {
  reminderRepeat = v;
  document.querySelectorAll('[data-repeat]').forEach((b) => {
    b.classList.toggle('active', b.dataset.repeat === v);
    b.setAttribute('aria-checked', String(b.dataset.repeat === v));
  });
  const at = reminderAt();
  if (at && reminderWhen === 'date') calMonth = new Date(at.getFullYear(), at.getMonth(), 1); // show the day it will be
  updateReminderPreview();
}

// ---------- the reminder calendar (the page's own, styled like the rest of the app) ----------
let calMonth = new Date(); // first day of the month shown
let calPick = new Date(); // chosen day and time
function setCalPick(d, showMonth = true) {
  calPick = new Date(d);
  if (showMonth) calMonth = new Date(calPick.getFullYear(), calPick.getMonth(), 1);
  $('reminder-at').value = localInputValue(calPick);
  const h = calPick.getHours();
  $('time-hour').value = String(h % 12 || 12);
  $('time-minute').value = pad2(calPick.getMinutes());
  document.querySelectorAll('[data-ampm]').forEach((b) => {
    const on = b.dataset.ampm === (h < 12 ? 'AM' : 'PM');
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  if (document.activeElement !== $('cal-type')) {
    $('cal-type').value = calPick.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
    $('cal-type-error').textContent = '';
  }
  updateReminderPreview();
}
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const startOfToday = () => {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return t;
};
let calView = 'days'; // or 'months' (pick a month and year)

// Always six rows of days (the end of last month and start of next month greyed in), so the pop-up
// never changes size from one month to the next.
function renderCalendar() {
  const today = startOfToday();
  const months = calView === 'months';
  $('cal-day-view').classList.toggle('hidden', months);
  $('cal-months').classList.toggle('hidden', !months);
  $('cal-prev').setAttribute('aria-label', months ? 'Previous year' : 'Previous month');
  $('cal-next').setAttribute('aria-label', months ? 'Next year' : 'Next month');
  if (months) return renderMonthPicker(today);
  $('cal-title').textContent = calMonth.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const shown = reminderAt() || calPick; // with "Month end", the day it will really be
  const start = new Date(calMonth.getFullYear(), calMonth.getMonth(), 1 - calMonth.getDay()); // the Sunday on or before the 1st
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cal-day';
    b.textContent = date.getDate();
    b.setAttribute('aria-label', date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
    const inMonth = date.getMonth() === calMonth.getMonth();
    if (!inMonth) b.classList.add('other-month');
    if (sameDay(date, today)) b.classList.add('today');
    if (sameDay(date, shown)) {
      b.classList.add('selected');
      b.setAttribute('aria-selected', 'true');
    }
    if (inMonth && date.getDate() === new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()) b.classList.add('month-end');
    if (date < today) b.disabled = true;
    b.addEventListener('click', () => {
      const d = new Date(date);
      d.setHours(calPick.getHours(), calPick.getMinutes(), 0, 0);
      setCalPick(d, !inMonth); // a greyed day from next/last month also turns the page
    });
    cells.push(b);
  }
  $('cal-days').replaceChildren(...cells);
  // can't go back before this month
  $('cal-prev').disabled = calMonth.getFullYear() === today.getFullYear() && calMonth.getMonth() <= today.getMonth();
}

// Month-and-year view: the arrows change the year; click a month to see its days.
function renderMonthPicker(today) {
  const year = calMonth.getFullYear();
  $('cal-title').textContent = String(year);
  const cells = [];
  for (let m = 0; m < 12; m++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cal-month';
    b.textContent = new Date(year, m, 1).toLocaleDateString([], { month: 'short' });
    if (year === calPick.getFullYear() && m === calPick.getMonth()) b.classList.add('selected');
    if (year === today.getFullYear() && m === today.getMonth()) b.classList.add('today');
    if (year < today.getFullYear() || (year === today.getFullYear() && m < today.getMonth())) b.disabled = true;
    b.addEventListener('click', () => {
      calMonth = new Date(year, m, 1);
      calView = 'days';
      renderCalendar();
    });
    cells.push(b);
  }
  $('cal-months').replaceChildren(...cells);
  $('cal-prev').disabled = year <= today.getFullYear();
}
(() => {
  const names = [];
  for (let i = 0; i < 7; i++) names.push(new Date(2026, 1, 1 + i).toLocaleDateString([], { weekday: 'short' }).slice(0, 2)); // 1 Feb 2026 was a Sunday
  $('cal-weekdays').replaceChildren(...names.map((n) => Object.assign(document.createElement('span'), { textContent: n })));
})();
const stepCalendar = (dir) => {
  const step = calView === 'months' ? 12 : 1;
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + dir * step, 1);
  if (calView === 'months' && calMonth < new Date(startOfToday().getFullYear(), 0, 1)) calMonth = new Date(startOfToday().getFullYear(), 0, 1);
  renderCalendar();
};
$('cal-prev').addEventListener('click', () => stepCalendar(-1));
$('cal-next').addEventListener('click', () => stepCalendar(1));
$('cal-title').addEventListener('click', () => {
  calView = calView === 'days' ? 'months' : 'days';
  renderCalendar();
});

// ---------- typing a date ----------
// Understands e.g. "3/15/2027", "15/3/2027" (in the order this computer uses), "2027-03-15", "March 15 2027",
// "15 Mar", "Mar 15" (the next one coming up), "today", "tomorrow".
const DATE_ORDER = (() => {
  try {
    return new Intl.DateTimeFormat([], { day: 'numeric', month: 'numeric', year: 'numeric' })
      .formatToParts(new Date(2027, 2, 15))
      .map((p) => p.type)
      .filter((t) => ['day', 'month', 'year'].includes(t));
  } catch {
    return ['month', 'day', 'year'];
  }
})();
const MONTH_NAMES = Array.from({ length: 12 }, (_, m) => [
  new Date(2027, m, 1).toLocaleDateString([], { month: 'long' }).toLowerCase(),
  new Date(2027, m, 1).toLocaleDateString('en', { month: 'long' }).toLowerCase(),
]);
function parseTypedDate(text) {
  const s = String(text || '').trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/,/g, ' ');
  if (!s) return null;
  const today = startOfToday();
  if (s === 'today') return today;
  if (s === 'tomorrow') return new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  let y, m, d;
  let iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (iso) [y, m, d] = [+iso[1], +iso[2] - 1, +iso[3]];
  else if (/^\d{1,4}[-/.]\d{1,2}([-/.]\d{1,4})?$/.test(s)) {
    const nums = s.split(/[-/.]/).map(Number);
    const order = nums.length === 3 ? DATE_ORDER : DATE_ORDER.filter((t) => t !== 'year');
    order.forEach((t, i) => {
      if (t === 'day') d = nums[i];
      else if (t === 'month') m = nums[i] - 1;
      else y = nums[i];
    });
  } else {
    const words = s.split(/\s+/);
    for (const w of words) {
      if (/^\d{4}$/.test(w)) y = +w;
      else if (/^\d{1,2}$/.test(w)) d = +w;
      else if (w.length >= 3) {
        const i = MONTH_NAMES.findIndex((names) => names.some((n) => n.startsWith(w)));
        if (i >= 0) m = i;
      }
    }
  }
  if (m === undefined || d === undefined) return null;
  if (y !== undefined && y < 100) y += 2000;
  let date = new Date(y === undefined ? today.getFullYear() : y, m, d);
  if (date.getMonth() !== m || date.getDate() !== d) return null; // e.g. 30 February
  if (y === undefined && date < today) date = new Date(today.getFullYear() + 1, m, d); // "Mar 15" = the next one
  return date;
}
function applyTypedDate() {
  const typed = $('cal-type').value;
  const date = parseTypedDate(typed);
  if (!date) {
    $('cal-type-error').textContent = typed.trim() ? 'That doesn’t look like a date. Try e.g. ' + exampleDate() : '';
    return false;
  }
  if (date < startOfToday()) {
    $('cal-type-error').textContent = 'That date has already passed.';
    return false;
  }
  date.setHours(calPick.getHours(), calPick.getMinutes(), 0, 0);
  calView = 'days';
  $('cal-type').blur();
  setCalPick(date);
  return true;
}
const exampleDate = () => new Date(2027, 2, 15).toLocaleDateString([], { day: 'numeric', month: 'numeric', year: 'numeric' });
$('cal-type').placeholder = `Type a date, e.g. ${exampleDate()} or “March 15”`;
$('cal-type').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault(); // don't set the reminder yet
    applyTypedDate();
  }
});
$('cal-type').addEventListener('input', () => ($('cal-type-error').textContent = ''));
$('cal-type').addEventListener('change', applyTypedDate);
$('cal-type').addEventListener('focus', () => $('cal-type').select());
function readTime() {
  let h = Math.min(12, Math.max(1, parseInt($('time-hour').value, 10) || 12));
  const m = Math.min(59, Math.max(0, parseInt($('time-minute').value, 10) || 0));
  const pm = document.querySelector('[data-ampm].active')?.dataset.ampm === 'PM';
  h = (h % 12) + (pm ? 12 : 0);
  const d = new Date(calPick);
  d.setHours(h, m, 0, 0);
  return d;
}
for (const id of ['time-hour', 'time-minute']) {
  $(id).addEventListener('input', () => {
    calPick = readTime();
    $('reminder-at').value = localInputValue(calPick);
    updateReminderPreview();
  });
  $(id).addEventListener('change', () => setCalPick(readTime(), false)); // tidy, e.g. "7" → "07"
}
document.querySelectorAll('[data-ampm]').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('[data-ampm]').forEach((x) => x.classList.toggle('active', x === b));
    setCalPick(readTime(), false);
  })
);
document.querySelectorAll('[data-quick]').forEach((b) =>
  b.addEventListener('click', () => {
    const d = new Date();
    if (b.dataset.quick === 'tomorrow') {
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
    } else if (b.dataset.quick === 'monday') {
      d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
      d.setHours(9, 0, 0, 0);
    } else {
      // the last day of this month at the chosen time (or next month's, if that has passed)
      d.setHours(calPick.getHours(), calPick.getMinutes(), 0, 0);
      let end = lastDayOf(d);
      if (end <= Date.now()) end = lastDayOf(new Date(d.getFullYear(), d.getMonth() + 1, 1, d.getHours(), d.getMinutes()));
      d.setTime(end.getTime());
    }
    setCalPick(d);
  })
);
// Timer: − / + beside the number.
document.querySelectorAll('#reminder-timer [data-step]').forEach((b) =>
  b.addEventListener('click', () => {
    const n = Math.min(999, Math.max(1, (parseInt($('reminder-amount').value, 10) || 0) + Number(b.dataset.step)));
    $('reminder-amount').value = String(n);
    updateReminderPreview();
  })
);
document.querySelectorAll('[data-repeat]').forEach((b) => b.addEventListener('click', () => setReminderRepeat(b.dataset.repeat)));
function setReminderWhen(w) {
  reminderWhen = w;
  document.querySelectorAll('[data-when]').forEach((b) => {
    b.classList.toggle('active', b.dataset.when === w);
    b.setAttribute('aria-checked', String(b.dataset.when === w));
  });
  $('reminder-timer').classList.toggle('hidden', w !== 'timer');
  $('reminder-date').classList.toggle('hidden', w !== 'date');
  // Repeating only makes sense for a date: a timer is always once.
  $('reminder-repeat-field').classList.toggle('hidden', w !== 'date');
  if (w !== 'date') setReminderRepeat('');
  $('reminder-at').min = localInputValue(new Date());
  updateReminderPreview();
}
function setReminderUnit(u) {
  reminderUnit = u;
  document.querySelectorAll('[data-unit]').forEach((b) => {
    b.classList.toggle('active', b.dataset.unit === u);
    b.setAttribute('aria-checked', String(b.dataset.unit === u));
  });
  updateReminderPreview();
}
document.querySelectorAll('[data-when]').forEach((b) => b.addEventListener('click', () => setReminderWhen(b.dataset.when)));
document.querySelectorAll('[data-unit]').forEach((b) => b.addEventListener('click', () => setReminderUnit(b.dataset.unit)));
$('reminder-amount').addEventListener('input', updateReminderPreview);
$('reminder-at').addEventListener('input', updateReminderPreview);

// edit (optional): { id, mode: 'edit' (an upcoming reminder) | 'again' (a sent one, to run again), record }
let reminderEditing = null;
function openReminder(entry, forEditor = false, edit = null) {
  closeMenu();
  reminderFor = entry || null;
  reminderForEditor = forEditor;
  reminderEditing = edit;
  $('reminder-title').textContent = entry && entry.title ? `Remind me about “${entry.title}”` : forEditor ? 'Remind me about this login' : 'New reminder';
  $('reminder-sub').textContent = forEditor && !editingId
    ? 'Saved when you save this login. You’ll get a notification with this message, even if the window is closed.'
    : 'You’ll get a notification with this message, even if the window is closed.';
  setReminderRepeat('');
  $('reminder-text').value = '';
  $('reminder-error').textContent = '';
  $('reminder-amount').value = '1';
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  calView = 'days';
  setCalPick(tomorrow);
  setReminderUnit('hours');
  setReminderWhen('date'); // "On a date" is what you see first
  if (edit) {
    // Editing: the message, repeat and time are filled in (a sent reminder starts at 9:00 tomorrow).
    const again = edit.mode === 'again';
    $('reminder-title').textContent = again ? 'Run this reminder again' : 'Edit reminder';
    $('reminder-sub').textContent = again
      ? 'Change the message or time if you like. It goes back to your upcoming reminders.'
      : 'Change the message, the time or how often it repeats.';
    $('reminder-text').value = edit.record.text;
    setReminderRepeat(edit.record.repeat || '');
    setReminderWhen('date');
    setCalPick(again ? tomorrow : new Date(edit.record.at));
  }
  show($('reminder-modal'));
  $('reminder-text').focus();
}
function closeReminder() {
  hide($('reminder-modal'));
  reminderFor = null;
  reminderForEditor = false;
  reminderEditing = null;
}
$('reminder-cancel').addEventListener('click', closeReminder);
$('reminder-modal').addEventListener('mousedown', (e) => {
  if (e.target === $('reminder-modal')) closeReminder();
});
$('reminder-modal').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeReminder();
  }
});
$('reminder-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('reminder-form').requestSubmit();
  }
});
$('reminder-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('reminder-text').value.trim();
  const at = reminderAt();
  const err = $('reminder-error');
  if (!text) return (err.textContent = 'Type what you want to be reminded about.');
  if (!at) return (err.textContent = reminderWhen === 'timer' ? 'Choose how long, from 1 to 999.' : 'Choose a date and time.');
  if (at <= Date.now()) return (err.textContent = 'Choose a time in the future.');
  if (reminderEditing) {
    const payload = { text, at: at.toISOString(), repeat: reminderRepeat || null };
    const again = reminderEditing.mode === 'again';
    const res = again ? await window.api.rerunReminder(reminderEditing.id, payload) : await window.api.updateReminder(reminderEditing.id, payload);
    if (res.locked) return closeReminder();
    if (!res.ok) return (err.textContent = res.error);
    closeReminder();
    await renderReminders();
    toast(`${again ? 'Reminder set again' : 'Reminder updated'} for ${whenText(res.reminder.at)}${res.reminder.repeat ? `, ${REPEAT_SHORT[res.reminder.repeat]}` : ''}`);
    return;
  }
  if (reminderForEditor && !editingId) {
    // Inside the editor of a brand-new login: keep it until the login is saved (it has no id yet).
    // (For a login that already exists, the reminder is created straight away, like on the login's page.)
    editorReminders.pending.push({ id: 'new-' + Math.random().toString(36).slice(2), text, at: at.toISOString(), repeat: reminderRepeat || null });
    closeReminder();
    renderEditorReminders();
    return;
  }
  const res = await window.api.addReminder({
    text,
    at: at.toISOString(),
    repeat: reminderRepeat || null,
    loginId: reminderFor ? reminderFor.id : null,
    loginTitle: reminderFor ? reminderFor.title : null,
  });
  if (res.locked) return closeReminder();
  if (!res.ok) return (err.textContent = res.error);
  closeReminder();
  await renderReminders();
  toast(`Reminder set for ${whenText(res.reminder.at)}${res.reminder.repeat ? `, ${REPEAT_SHORT[res.reminder.repeat]}` : ''}`);
});

// One reminder in a list. opts: { showLogin, note, onButton (what its Delete button does), open }
function reminderItem(r, opts = {}) {
  const li = document.createElement('li');
  li.insertAdjacentHTML('afterbegin', ICON.bell);
  const body = Object.assign(document.createElement('div'), { className: 'reminder-body' });
  const when = [opts.note || whenText(r.at)];
  if (r.repeat) when.push(REPEAT_TEXT[r.repeat]);
  if (opts.showLogin && r.loginTitle) when.push(r.loginTitle);
  body.append(
    Object.assign(document.createElement('div'), { className: 'reminder-text', textContent: r.text }),
    Object.assign(document.createElement('div'), { className: 'reminder-when', textContent: when.join(' · ') })
  );
  // Settings: click a reminder about a login to open that login.
  if (opts.open && r.loginId && entries.some((e) => e.id === r.loginId)) {
    body.classList.add('clickable');
    body.title = `Open “${r.loginTitle}”`;
    body.addEventListener('click', () => selectEntry(r.loginId));
  }
  const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'reminder-cancel', textContent: 'Delete' });
  btn.addEventListener('click', async () => (await sureToDeleteReminder(r)) && opts.onButton(r));
  const actions = Object.assign(document.createElement('div'), { className: 'reminder-actions' });
  if (opts.onEdit) {
    const edit = Object.assign(document.createElement('button'), { type: 'button', className: 'reminder-cancel reminder-edit', textContent: opts.editLabel || 'Edit' });
    edit.addEventListener('click', () => opts.onEdit(r));
    actions.append(edit);
  }
  actions.append(btn);
  li.append(body, actions);
  return li;
}

// Every Delete button on a reminder asks first.
const sureToDeleteReminder = (r) =>
  ask({ title: 'Delete this reminder?', text: `Are you sure you want to delete “${r.text}”? This cannot be undone.`, ok: 'Delete', danger: true, input: false });

async function deleteReminder(r) {
  const res = await window.api.removeReminder(r.id);
  if (res.locked) return;
  await renderReminders();
  toast('Reminder deleted');
}

// Every reminder in Settings (upcoming, then ones already sent), and the open login's own on its page.
async function renderReminders() {
  const data = await window.api.reminders();
  reminderCache = { upcoming: data.upcoming || [], recent: data.recent || [] };
  const { upcoming, recent } = reminderCache;
  const editUpcoming = (x) => openReminder(null, false, { id: x.id, mode: 'edit', record: x });
  $('s-reminder-list').replaceChildren(...upcoming.map((r) => reminderItem(r, { showLogin: true, open: true, onButton: deleteReminder, onEdit: editUpcoming })));
  $('s-reminder-list').classList.toggle('hidden', !upcoming.length);
  $('s-reminder-empty').classList.toggle('hidden', !!upcoming.length);
  $('s-recent-list').replaceChildren(
    ...recent.map((r) =>
      reminderItem(r, {
        showLogin: true,
        open: true,
        note: `Sent ${whenText(r.shownAt || r.at)}`,
        editLabel: 'Edit',
        onEdit: (x) => openReminder(null, false, { id: x.id, mode: 'again', record: x }), // set it to run again, or repeat
        onButton: async (x) => {
          await window.api.removeReminder(x.id);
          renderReminders();
        },
      })
    )
  );
  $('s-recent-wrap').classList.toggle('hidden', !recent.length);
  const e = current();
  const mine = e ? upcoming.filter((r) => r.loginId === e.id) : [];
  $('v-reminder-list').replaceChildren(...mine.map((r) => reminderItem(r, { onButton: deleteReminder, onEdit: editUpcoming })));
  $('v-reminders').classList.toggle('hidden', !mine.length);
  if (!$('edit-pane').classList.contains('hidden')) renderEditorReminders();
}
$('s-recent-clear').addEventListener('click', async () => {
  await window.api.clearReminderHistory();
  renderReminders();
});

// ---------- reminders inside the login editor ----------
// Added or cancelled here, they take effect when the login is saved (and are dropped if you cancel).
let editorReminders = { pending: [], removed: new Set() };
function resetEditorReminders() {
  editorReminders = { pending: [], removed: new Set() };
  renderEditorReminders();
  renderReminders();
}
function renderEditorReminders() {
  const existing = editingId ? reminderCache.upcoming.filter((r) => r.loginId === editingId && !editorReminders.removed.has(r.id)) : [];
  const items = [
    ...existing.map((r) => reminderItem(r, { onButton: deleteReminder, onEdit: (x) => openReminder(null, false, { id: x.id, mode: 'edit', record: x }) })),
    ...editorReminders.pending.map((r) =>
      reminderItem(r, {
        note: `${whenText(r.at)} · new`,
        onButton: (x) => {
          editorReminders.pending = editorReminders.pending.filter((p) => p.id !== x.id);
          renderEditorReminders();
        },
      })
    ),
  ];
  $('e-reminder-list').replaceChildren(...items);
  $('e-reminder-list').classList.toggle('hidden', !items.length);
}
$('e-reminder-add').addEventListener('click', () => openReminder({ id: editingId, title: $('e-title').value.trim() }, true));

// After the login is saved: cancel the ones removed in the editor and add the new ones.
async function applyEditorReminders(saved) {
  let failed = 0;
  for (const id of editorReminders.removed) await window.api.removeReminder(id);
  for (const p of editorReminders.pending) {
    const res = await window.api.addReminder({ text: p.text, at: p.at, repeat: p.repeat, loginId: saved.id, loginTitle: saved.title });
    if (!res.ok) failed++;
  }
  const added = editorReminders.pending.length - failed;
  editorReminders = { pending: [], removed: new Set() };
  await renderReminders();
  if (failed) toast(`${failed} reminder${failed === 1 ? '' : 's'} couldn’t be set (the time had passed)`);
  return added;
}
$('remind-btn').addEventListener('click', () => openReminder(current()));
$('reminder-new').addEventListener('click', () => openReminder(null));
window.api.onRemindersChanged(() => {
  if (!$('app-screen').classList.contains('hidden')) renderReminders();
});
// Clicked a reminder's notification: show the login it's about (once unlocked).
window.api.onReminderOpen((id) => {
  if ($('app-screen').classList.contains('hidden') || !entries.some((e) => e.id === id)) return;
  selectEntry(id);
});

// ---------- "a reminder went off" message ----------
// If a reminder went off while the app wasn't being looked at, this message appears the next time the app is
// opened, and stays until it's closed with the X (opening the app by clicking the reminder's notification counts
// as having seen that reminder).
async function refreshMissed() {
  let list = [];
  try {
    list = await window.api.missedReminders();
  } catch {
    /* not available yet */
  }
  const box = $('missed-toast');
  if (!list.length) return hide(box);
  $('missed-title').textContent = list.length === 1 ? 'A reminder went off' : `${list.length} reminders went off`;
  const shownCount = 3;
  const items = list.slice(-shownCount).reverse().map((r) => {
    const li = document.createElement('li');
    const name = document.createElement(r.loginId ? 'button' : 'span');
    if (r.loginId) {
      name.type = 'button';
      name.className = 'missed-link';
      name.title = 'Open this login';
      name.addEventListener('click', () => {
        if (!$('app-screen').classList.contains('hidden') && entries.some((e) => e.id === r.loginId)) selectEntry(r.loginId);
        else toast('Unlock Password Vault to open it');
      });
    }
    name.className = (name.className + ' missed-text').trim();
    name.textContent = (r.loginTitle ? `${r.loginTitle}: ` : '') + r.text;
    const when = document.createElement('span');
    when.className = 'missed-when';
    when.textContent = whenText(r.at);
    li.append(name, when);
    return li;
  });
  if (list.length > shownCount) {
    const more = document.createElement('li');
    more.className = 'missed-more';
    more.textContent = `and ${list.length - shownCount} more`;
    items.push(more);
  }
  $('missed-list').replaceChildren(...items);
  show(box);
}
$('missed-close').addEventListener('click', async () => {
  hide($('missed-toast'));
  await window.api.dismissMissedReminders();
});
window.api.onShown(refreshMissed); // the window was just opened
window.addEventListener('focus', refreshMissed);
window.api.onRemindersChanged(refreshMissed);
refreshMissed();

// ---------- settings ----------
$('settings-btn').addEventListener('click', () => {
  autosaveOnLeave();
  for (const id of ['s-current', 's-new', 's-confirm']) $(id).value = '';
  $('settings-msg').textContent = '';
  renderSync();
  renderBio();
  renderBackground();
  renderReminders();
  showPane('settings-pane');
  $('s-current').focus();
});
$('settings-cancel').addEventListener('click', () => (selectedId ? selectEntry(selectedId) : showPane(null)));

$('settings-pane').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('settings-msg');
  msg.style.color = 'var(--negative)';
  if ($('s-new').value !== $('s-confirm').value) return (msg.textContent = 'New passwords do not match.');
  msg.style.color = 'var(--muted)';
  msg.textContent = 'Updating…';
  const res = await window.api.changeMaster($('s-current').value, $('s-new').value);
  for (const id of ['s-current', 's-new', 's-confirm']) $(id).value = '';
  if (!res.ok) {
    msg.style.color = 'var(--negative)';
    msg.textContent = res.error;
    return;
  }
  msg.style.color = 'var(--positive)';
  msg.textContent = 'Master password changed.';
});

// ---------- locking ----------
$('lock-btn').addEventListener('click', () => {
  autosaveOnLeave(); // (sent before the lock request, so it's saved first)
  window.api.lock();
});

window.api.onLocked((reason, saved) => {
  if (reason === 'closed') closedLockAt = Date.now();
  closeReminder();
  closePreview();
  endFileDrag();
  const messages = {
    idle: 'Locked after 5 minutes of inactivity.',
    system: 'Locked because your computer was locked or went to sleep.',
    'password-changed': 'Your master password was changed on another computer. Unlock with the new one.',
  };
  // Idle lock: ask for Touch ID again right away. Locking by hand or closing: don't. Sleep / screen lock:
  // wait for the computer to wake (onBioRetry), since Touch ID can't be shown while it's asleep.
  const note = saved ? ` “${saved}” was unfinished, so it was saved for you.` : '';
  showLockScreen(messages[reason] ? messages[reason] + note : '', reason === 'idle');
});

// ---------- updates ----------
let update = { state: 'idle' };
let dismissed = null; // "state:version" the user clicked Later on

function renderUpdate() {
  const s = update;
  if (s.currentVersion) $('current-version').textContent = s.currentVersion;
  const hasUpdate = ['available', 'downloading', 'downloaded'].includes(s.state);
  $('update-dot').classList.toggle('hidden', !hasUpdate);

  // Settings card
  const text = $('update-text');
  const action = $('update-action');
  text.className = 'update-text';
  hide(action);
  hide($('settings-progress'));
  $('check-updates-btn').disabled = s.state === 'checking' || s.state === 'downloading';
  switch (s.state) {
    case 'checking':
      text.textContent = 'Checking for updates…';
      break;
    case 'none':
      text.textContent = 'You have the latest version.';
      text.classList.add('ok');
      break;
    case 'available':
      text.textContent = s.manual
        ? `Version ${s.version} is available. It couldn’t update itself${s.detail ? ` (${s.detail})` : ''}, so click Download to get it.`
        : `Version ${s.version} is available.`;
      action.textContent = s.manual ? 'Download' : 'Update now';
      show(action);
      break;
    case 'downloading':
      text.textContent = `Downloading update… ${s.percent || 0}%`;
      show($('settings-progress'));
      $('settings-progress').firstElementChild.style.width = `${s.percent || 0}%`;
      break;
    case 'downloaded':
      text.textContent = `Version ${s.version} is ready to install.`;
      action.textContent = 'Restart & update';
      show(action);
      break;
    case 'error':
      text.textContent = s.error;
      text.classList.add('err');
      break;
    default:
      text.textContent = 'Password Vault checks for updates automatically.';
  }

  // Banner
  const key = `${s.state}:${s.version}`;
  const banner = $('update-banner');
  const bannerStates = { available: 1, downloading: 1, downloaded: 1 };
  const downloadFailed = s.state === 'error' && update.wasDownloading;
  if ((!bannerStates[s.state] && !downloadFailed) || dismissed === key) return hide(banner);
  hide($('banner-progress'));
  show($('banner-action'));
  $('banner-later').textContent = 'Later';
  if (s.state === 'available') {
    $('banner-title').textContent = 'Update available';
    // "manual": this copy can't replace itself (e.g. a Mac app run from the disk image), so it links to the download
    $('banner-text').textContent = s.manual
      ? `Version ${s.version} is out (you have ${s.currentVersion}). Download it, then drag it into Applications.${s.detail ? ` (Automatic update didn’t work: ${s.detail}.)` : ''}`
      : `Version ${s.version} is ready (you have ${s.currentVersion}).`;
    $('banner-action').textContent = s.manual ? 'Download' : 'Update now';
  } else if (s.state === 'downloading') {
    $('banner-title').textContent = 'Downloading update…';
    $('banner-text').textContent = `${s.percent || 0}% — you can keep using the app.`;
    show($('banner-progress'));
    $('banner-progress').firstElementChild.style.width = `${s.percent || 0}%`;
    hide($('banner-action'));
    $('banner-later').textContent = 'Hide';
  } else if (s.state === 'downloaded') {
    $('banner-title').textContent = 'Ready to install';
    $('banner-text').textContent = `Restart to finish updating to version ${s.version}. Your passwords stay safe. (If you close the window instead, it installs by itself.)`;
    $('banner-action').textContent = 'Restart & update';
  } else {
    $('banner-title').textContent = 'Update failed';
    $('banner-text').textContent = s.error;
    $('banner-action').textContent = 'Try again';
  }
  show(banner);
}

function setUpdate(s) {
  const wasDownloading = update.state === 'downloading' || (update.state === 'error' && update.wasDownloading);
  update = { ...s, wasDownloading: s.state === 'error' ? wasDownloading : false };
  renderUpdate();
}

async function runUpdateAction() {
  if (update.state === 'downloaded') return window.api.installUpdate();
  if (update.state === 'available' || update.state === 'error') {
    dismissed = null;
    return window.api.downloadUpdate();
  }
}

$('banner-action').addEventListener('click', runUpdateAction);
$('update-action').addEventListener('click', runUpdateAction);
$('banner-later').addEventListener('click', () => {
  dismissed = `${update.state}:${update.version}`;
  hide($('update-banner'));
});
$('check-updates-btn').addEventListener('click', () => {
  dismissed = null;
  window.api.checkForUpdates();
});

window.api.onUpdateStatus(setUpdate);
window.api.updateStatus().then(setUpdate);

// ---------- title bar menus (Vault / Edit / Window) ----------
if (window.api.platform === 'darwin') {
  document.body.classList.add('mac');
  // Mac shortcuts use ⌘ (and redo is ⇧⌘Z).
  document.querySelectorAll('.menu-item kbd').forEach((k) => {
    const special = { 'Ctrl+Y': '⇧⌘Z', 'Ctrl+Shift+M': '⇧⌘M', F11: '⌃⌘F' };
    k.textContent = special[k.textContent] || k.textContent.replace('Ctrl+', '⌘');
  });
}
// In full screen the Mac traffic lights disappear, so the logo moves to the edge.
window.api.onFullScreen((on) => document.body.classList.toggle('fullscreen', on));
let openMenu = null;

function closeMenus() {
  document.querySelectorAll('.menu-pop').forEach((p) => p.classList.add('hidden'));
  document.querySelectorAll('.menu-top').forEach((b) => b.classList.remove('open'));
  openMenu = null;
}

async function showMenu(name) {
  closeMenus();
  openMenu = name;
  const unlocked = $('lock-screen').classList.contains('hidden');
  document.querySelectorAll('[data-needs="unlocked"]').forEach((b) => (b.disabled = !unlocked));
  if (name === 'window') $('menu-maximize').querySelector('.menu-label').textContent = (await window.api.isMaximized()) ? 'Restore size' : 'Maximise';
  document.querySelector(`[data-menu="${name}"]`).classList.add('open');
  document.querySelector(`[data-pop="${name}"]`).classList.remove('hidden');
}

// Keep the text cursor where it was, so Edit → Paste goes into the field you were typing in.
$('menubar').addEventListener('mousedown', (e) => e.preventDefault());

document.querySelectorAll('.menu-top').forEach((btn) => {
  btn.addEventListener('click', () => (openMenu === btn.dataset.menu ? closeMenus() : showMenu(btn.dataset.menu)));
  // Once one menu is open, hovering the others switches between them (like a normal menu bar).
  btn.addEventListener('mouseenter', () => openMenu && openMenu !== btn.dataset.menu && showMenu(btn.dataset.menu));
});

document.querySelectorAll('.menu-item').forEach((item) => {
  item.addEventListener('click', () => {
    closeMenus();
    // in the notes, Undo / Redo use the notes' own list of steps (the browser's doesn't know about everything)
    if ((item.dataset.action === 'undo' || item.dataset.action === 'redo') && document.activeElement === notesEd) return stepNotes(item.dataset.action === 'undo' ? -1 : 1);
    window.api.menuAction(item.dataset.action);
  });
});

document.addEventListener('mousedown', (e) => {
  if (openMenu && !e.target.closest('#menubar')) closeMenus();
});
window.addEventListener('blur', closeMenus);

// Escape closes editor/settings.
document.addEventListener('keydown', (e) => {
  // Ctrl+S (⌘S on a Mac) saves what's being edited, like the Save button
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (editorOpen() && !e.repeat) $('edit-pane').requestSubmit ? $('edit-pane').requestSubmit() : saveEditor();
    return;
  }
  if (e.key === 'Escape' && openMenu) return closeMenus();
  if (e.key === 'Escape' && !$('color-panel').classList.contains('hidden')) return closeColorPanel();
  if (e.key === 'Escape' && !$('ctx-menu').classList.contains('hidden')) return closeMenu();
  if (e.key === 'Escape' && !$('table-picker').classList.contains('hidden')) return closeTablePicker();
  if (e.key === 'Escape' && !$('folder-menu').classList.contains('hidden')) return closeFolderPicker();
  if (e.key === 'Escape' && !$('ask-modal').classList.contains('hidden')) return askCancel && askCancel();
  if (e.key === 'Escape' && !$('preview-modal').classList.contains('hidden')) return closePreview();
  if (e.key === 'Escape' && !$('icon-modal').classList.contains('hidden')) return hide($('icon-modal'));
  if (e.key === 'Escape' && syncMode) return closeSyncModal();
  if (e.key === 'Escape' && !$('bio-modal').classList.contains('hidden')) return closeBioModal();
  if (e.key === 'Escape' && !$('app-screen').classList.contains('hidden')) {
    if (!$('edit-pane').classList.contains('hidden') || !$('settings-pane').classList.contains('hidden')) {
      if (editorOpen()) editorBaseline = editorSnapshot(); // Esc cancels, like the Cancel button
      selectedId ? selectEntry(selectedId) : showPane(null);
    } else if (!$('view-pane').classList.contains('hidden') && $('reminder-modal').classList.contains('hidden')) {
      closeLogin(); // Esc on an open login → blank screen
    }
  }
});

showLockScreen();
