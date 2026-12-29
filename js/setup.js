// First start: where the library lives (this phone, PC local folder, browser storage, or a folder in Google Drive,
// OneDrive or Dropbox), then the AI key(s). On Desktop (>= 960px) adds Account Registration and the How AI Works
// diagram before the multi-provider AI Keys step. The cloud folder chooser is shared with Settings.
import { h, icon, toast, sheet, button, ask, go } from './util.js';
import * as sync from './sync.js';
import { provider, providerFor, cloudFolder, syncedWith, takeAfterSignIn, findCloudFolderConflict } from './storage.js';
import { NeedSignIn } from './cloud.js';
import * as L from './library.js';
import * as ai from './ai.js';
import { kvSet, kvGet, storageMode, googleClientId, getKey, setKey, getProviderKey, setProviderKey } from './settings.js';
import { startSignIn } from './oauth.js';
import { CONFIG } from './config.js';
import { isDesktopViewport } from './desktop_shell.js';
import * as localfs from './localfs.js';
import { mountPurposeStep } from './setup_onboard.js';
import { getAuthSession } from './auth_gate.js';

const STEPS = ['raptor', 'storage', 'ai', 'purpose'];

const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

/** Convert basic Raptor Write HTML fragments into clean Markdown. */
function htmlFragmentToMd(html) {
  if (!html || !/<[a-z][\s\S]*>/i.test(html)) return html;
  try {
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    const walk = (node) => {
      if (!node) return '';
      if (node.nodeType === 3) return node.nodeValue || '';
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();
      const inner = [...node.childNodes].map(walk).join('');
      if (tag === 'br') return '\n';
      if (tag === 'hr') return '\n\n* * *\n\n';
      if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${inner.trim()}\n\n`;
      if (tag === 'strong' || tag === 'b') return inner.trim() ? `**${inner}**` : inner;
      if (tag === 'em' || tag === 'i') return inner.trim() ? `*${inner}*` : inner;
      if (tag === 's' || tag === 'del' || tag === 'strike') return inner.trim() ? `~~${inner}~~` : inner;
      if (tag === 'blockquote') return `\n\n${inner.trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
      if (tag === 'li') return `- ${inner.trim()}\n`;
      if (tag === 'ul' || tag === 'ol') return `\n${inner}\n`;
      if (tag === 'p' || tag === 'div') return `${inner.trim()}\n\n`;
      return inner;
    };
    return walk(doc.body.firstElementChild).replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return html;
  }
}

/** Extract readable Markdown/text from a Raptor Write document's content (plain string, HTML, or ProseMirror/TipTap JSON). */
function rwContentToText(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try { return rwContentToText(JSON.parse(t)); } catch { /* plain text */ }
    }
    return htmlFragmentToMd(raw);
  }
  if (Array.isArray(raw)) return raw.map(rwContentToText).filter(Boolean).join('\n\n');
  if (typeof raw === 'object') {
    if (typeof raw.text === 'string') return raw.text;
    if (Array.isArray(raw.content)) {
      const inner = raw.content.map(rwContentToText).filter(Boolean);
      const isBlock = ['doc', 'paragraph', 'heading', 'blockquote', 'listItem', 'bulletList', 'orderedList'].includes(raw.type);
      const joined = inner.join(raw.type === 'doc' ? '\n\n' : '');
      if (raw.type === 'heading') return `${'#'.repeat(Math.min(6, Math.max(1, Number(raw.attrs?.level) || 1)))} ${joined}`;
      return isBlock ? joined : inner.join('');
    }
    if (typeof raw.markdown === 'string') return raw.markdown;
    if (typeof raw.body === 'string') return htmlFragmentToMd(raw.body);
  }
  return '';
}

/** True when an opened ZIP archive looks like a Raptor Write backup (projects/*.json or prompts.json). */
export function isRaptorBackupZip(z) {
  if (!z || !Array.isArray(z.names)) return false;
  return z.names.some((n) => /^projects\/[^/]+\.json$/i.test(n) || /^prompts\.json$/i.test(n));
}

/** Raptor Write backup importer (.json or .zip) using browser-native openZip() with live progress & no 15 MB cap. */
export async function importRaptorBackupMobile(file, { onProgress = null } = {}) {
  const report = (msg) => { try { if (onProgress) onProgress(msg); } catch {} };
  const created = [];
  let totalDocs = 0;

  const importProjectObj = async (rawProj, fallbackName, pIndex = 1, pTotal = 1) => {
    if (!rawProj || typeof rawProj !== 'object') return;
    const p = (rawProj.project && typeof rawProj.project === 'object')
      ? { ...rawProj.project, ...rawProj }
      : rawProj;
    const docs = p.documents || p.chapters || p.scenes || p.files || [];
    const folders = Array.isArray(p.folders) ? p.folders : [];
    if (!Array.isArray(docs) && !folders.length) return;

    const title = String(p.title || p.name || fallbackName || 'Raptor Project').trim() || 'Raptor Project';
    report(`Importing project ${pIndex} of ${pTotal}: "${title}"…`);
    await yieldFrame();

    const pid = await L.createProject(title);
    const folderMap = new Map();
    const pendingFolders = [...folders];
    let pass = 0;
    while (pendingFolders.length && pass < 8) {
      pass++;
      let progressed = false;
      for (let i = 0; i < pendingFolders.length;) {
        const fl = pendingFolders[i];
        if (!fl || typeof fl !== 'object') { pendingFolders.splice(i, 1); continue; }
        const parentId = fl.parent_id ?? fl.parentId ?? null;
        if (parentId != null && !folderMap.has(String(parentId)) && pass < 7) { i++; continue; }
        pendingFolders.splice(i, 1);
        progressed = true;
        const fname = String(fl.title || fl.name || '').trim() || `Folder ${folderMap.size + 1}`;
        const parentRel = parentId != null ? (folderMap.get(String(parentId)) || '') : '';
        let frel = parentRel;
        try {
          frel = await L.createNode(pid, parentRel, 'folder', fname);
        } catch { /* duplicate folder name; fall back to parent */ }
        if (fl.id != null) folderMap.set(String(fl.id), frel);
        const nested = fl.documents || fl.files || fl.scenes || [];
        let nIdx = 1;
        for (const nd of (Array.isArray(nested) ? nested : [])) {
          if (!nd || typeof nd !== 'object') continue;
          const dname = String(nd.title || nd.name || `Document ${String(nIdx).padStart(4, '0')}`).trim();
          const dtext = rwContentToText(nd.content ?? nd.text ?? nd.markdown ?? nd.body ?? '');
          try { await L.createNode(pid, frel, 'file', dname, dtext); totalDocs++; } catch { /* skip duplicate */ }
          nIdx++;
          if (totalDocs % 15 === 0) {
            report(`Importing "${title}" (${totalDocs} documents)…`);
            await yieldFrame();
          }
        }
      }
      if (!progressed) break;
    }

    const docList = Array.isArray(docs) ? docs : [];
    let idx = 1;
    for (const d of docList) {
      if (!d || typeof d !== 'object') continue;
      const dname = String(d.title || d.name || `Document ${String(idx).padStart(4, '0')}`).trim();
      const dtext = rwContentToText(d.content ?? d.text ?? d.markdown ?? d.body ?? '');
      const parentRel = (d.folder_id != null && folderMap.get(String(d.folder_id)))
        || (d.folderId != null && folderMap.get(String(d.folderId)))
        || '';
      try { await L.createNode(pid, parentRel, 'file', dname, dtext); totalDocs++; } catch { /* skip duplicate */ }
      idx++;
      if (idx % 15 === 0) {
        report(`Importing "${title}" (${idx} / ${docList.length} documents)…`);
        await yieldFrame();
      }
    }
    created.push(pid);
  };

  const importObj = async (obj, fallbackName, pIndex = 1, pTotal = 1) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      const items = obj.filter((it) => it && typeof it === 'object' && (it.documents || it.chapters || it.scenes || it.folders || it.files || it.project));
      for (let i = 0; i < items.length; i++) await importProjectObj(items[i], fallbackName, i + 1, items.length);
      return;
    }
    if (Array.isArray(obj.projects)) {
      for (let i = 0; i < obj.projects.length; i++) await importProjectObj(obj.projects[i], fallbackName, i + 1, obj.projects.length);
      return;
    }
    await importProjectObj(obj, fallbackName, pIndex, pTotal);
  };

  const name = String(file.name || '').toLowerCase();
  report(`Reading "${file.name}"…`);
  await yieldFrame();
  if (name.endsWith('.json')) {
    const obj = JSON.parse(await file.text());
    await importObj(obj, file.name.replace(/\.json$/i, ''));
  } else if (name.endsWith('.zip')) {
    const { openZip } = await import('./office.js');
    const buf = await file.arrayBuffer();
    report('Opening backup archive…');
    await yieldFrame();
    const z = openZip(buf);
    const jsonNames = z.names.filter((ep) => ep.toLowerCase().endsWith('.json')
      && !ep.startsWith('__MACOSX')
      && !/(?:^|\/)(?:prompts|collections|settings|toggles|order|locks)\.json$/i.test(ep)
      && !ep.includes('/collections/'));
    for (let i = 0; i < jsonNames.length; i++) {
      const epath = jsonNames[i];
      const stem = epath.split('/').pop().replace(/\.json$/i, '');
      report(`Reading project ${i + 1} of ${jsonNames.length} (${stem})…`);
      await yieldFrame();
      try {
        const obj = JSON.parse(await z.text(epath));
        const inner = (obj && typeof obj === 'object' && obj.project && typeof obj.project === 'object') ? obj.project : obj;
        const hasProjectShape = inner && typeof inner === 'object'
          && (Array.isArray(inner.projects) || Array.isArray(inner.documents) || Array.isArray(inner.chapters) || Array.isArray(inner.scenes) || Array.isArray(inner.folders));
        if (hasProjectShape) {
          await importObj(obj, stem, i + 1, jsonNames.length);
        }
      } catch { /* skip non-project json */ }
    }
    // Also support ZIP of Markdown files / Kalamo backup ZIP if no RW JSON projects were present
    if (!created.length) {
      const mdNames = z.names.filter((ep) => /\.(?:md|txt)$/i.test(ep) && !ep.startsWith('__MACOSX') && !ep.includes('/.kalamo/'));
      if (mdNames.length) {
        report('Restoring Markdown files from archive…');
        await yieldFrame();
        const { restoreBackupZip } = await import('./backup_zip.js');
        const res = await restoreBackupZip(buf);
        if (res && res.restored > 0) created.push(file.name.replace(/\.zip$/i, ''));
      }
    }
  }
  return created;
}

export function mountSetup(root, step) {
  const desk = isDesktopViewport();
  const steps = STEPS;
  if (step === 'welcome' || step === 'account' || step === 'diagram') step = 'raptor';
  const savedStep = kvGet('setup_step');
  step = steps.includes(step) ? step : (steps.includes(savedStep) ? savedStep : 'raptor');
  kvSet('setup_step', step);
  const dots = h('div', { class: 'steps', 'aria-hidden': 'true' }, steps.map((s, i) => h('i', { class: i <= steps.indexOf(step) ? 'on' : '' })));
  const body = h('div', { class: 'grow' });
  const foot = h('div', { class: 'foot' });
  root.replaceChildren(h('div', { class: 'setup', dataset: { step } }, dots, body, foot));

  if (step === 'raptor') {
    const importedNote = h('p', { class: 'note' }, '');
    const busyText = h('span', {});
    const busyRow = h('div', { class: 'setup-busy hidden', role: 'status', 'aria-live': 'polite' },
      h('span', { class: 'ra-spin', 'aria-hidden': 'true' }), busyText);
    const fileIn = h('input', { type: 'file', accept: '.zip,.json,application/zip,application/json', class: 'hidden' });
    const skipBtn = button('No, skip to Cloud Folder', () => go('#/setup/storage'), 'primary wide');
    const pickBtn = button('Yes — Import Raptor Write backup (.zip / .json)', () => fileIn.click(), 'wide');
    const setBusy = (msg) => {
      const on = !!msg;
      busyText.textContent = msg || '';
      busyRow.classList.toggle('hidden', !on);
      pickBtn.disabled = on;
      skipBtn.disabled = on;
    };
    fileIn.onchange = async () => {
      const f = fileIn.files?.[0];
      fileIn.value = '';
      if (!f) return;
      importedNote.textContent = '';
      setBusy(`Importing "${f.name}" — please wait…`);
      try {
        const list = await importRaptorBackupMobile(f, { onProgress: (m) => setBusy(m) });
        if (list.length) {
          await kvSet('setup_rw_imported', true);
          toast(`Imported ${list.length} Raptor Write project(s) — choose your Cloud Folder next.`);
          go('#/setup/storage');
          return;
        } else {
          importedNote.textContent = 'No Raptor Write projects found in that file. You can try another file or skip.';
        }
      } catch (e) {
        importedNote.textContent = `Could not import: ${e.message}`;
        toast(e.message, 'error');
      } finally { setBusy(''); }
    };
    body.append(
      h('h1', {}, 'Raptor Write backup'),
      h('p', { class: 'lead' }, 'Do you have a Raptor Write backup to bring in? Any projects you import here will automatically sync to your cloud folder next.'),
      pickBtn,
      busyRow,
      importedNote,
      fileIn,
    );
    foot.append(skipBtn);
  }

  if (step === 'storage') {
    const after = takeAfterSignIn();   // back from Microsoft's or Dropbox's sign-in: carry on with the folder chooser
    const authProv = getAuthSession()?.provider;
    const defaultCloud = authProv === 'onedrive' ? 'onedrive' : 'drive';
    let pick = after.startsWith('choose:')
      ? after.slice(7)
      : (storageMode() || (authProv === 'google' || authProv === 'onedrive' ? defaultCloud : (desk && localfs.isSupported() ? 'localfs' : defaultCloud)));
    if (providerFor(pick) && !providerFor(pick).configured()) pick = 'drive';

    const localFolderBtn = desk ? h('button', { type: 'button', class: 'choice', disabled: !localfs.isSupported(), dataset: { key: 'localfs' } },
      icon('folder'),
      h('div', {},
        h('b', {}, 'Local folder on this computer'),
        h('span', {}, localfs.isSupported()
          ? 'Save plain Markdown files directly in a folder on your PC (e.g. Documents/MyWritings). Works offline and nothing leaves your computer.'
          : 'Requires Chrome, Edge, or Brave for direct disk access. On Safari or Firefox, use browser storage or cloud sync below.'))) : null;

    const phone = h('button', { type: 'button', class: 'choice', dataset: { key: 'phone' } }, icon(desk ? 'book' : 'phone'),
      h('div', {},
        h('b', {}, desk ? 'On this computer (browser storage)' : 'On this phone'),
        h('span', {}, desk
          ? 'Stored privately inside this browser with no folder setup needed — ideal for quick start or Safari/Firefox.'
          : 'Private to this phone. Nothing leaves it except what you send to AI.')));

    const cloud = h('button', { type: 'button', class: 'choice', dataset: { key: 'drive' } }, icon('cloud'),
      h('div', {}, h('b', {}, 'Google Drive'), h('span', {}, 'Sync your library through Google Drive across all your devices. Kalamo only accesses its own folders.')));

    // OneDrive and Dropbox: offered once their app is registered (config.js), else "Coming soon"
    const others = OTHER_CLOUDS.map(providerFor).map((Q) => {
      const b = h('button', { type: 'button', class: 'choice', disabled: !Q.configured() }, icon('cloud'), h('div', {}, h('b', {}, Q.label),
        h('span', {}, Q.configured() ? `Sync your library through ${Q.label} across desktop and mobile.` : 'Coming soon.')));
      b.onclick = () => { if (!busy && Q.configured()) { pick = Q.key; paint(); } };
      b.dataset.key = Q.key;
      return b;
    });

    const idBox = h('div', { class: 'hidden' },
      h('label', { class: 'field-label' }, 'Google client ID'),
      h('input', { class: 'field-input', type: 'text', value: googleClientId(), placeholder: '…apps.googleusercontent.com', autocomplete: 'off', 'aria-label': 'Google client ID',
        onchange: (e) => kvSet('google_client_id', e.target.value.trim()) }),
      h('p', { class: 'note' }, 'Made once in Google Cloud (see "Google Drive set-up" in the guide). Already built in when this box is filled.'));

    const paint = () => {
      if (localFolderBtn) localFolderBtn.classList.toggle('picked', pick === 'localfs');
      phone.classList.toggle('picked', pick === 'phone');
      cloud.classList.toggle('picked', pick === 'drive');
      for (const b of others) b.classList.toggle('picked', pick === b.dataset.key);
      idBox.classList.toggle('hidden', pick !== 'drive' || !!googleClientIdBuiltIn());
    };

    const busyText = h('span', {});
    const busyRow = h('div', { class: 'setup-busy hidden', role: 'status', 'aria-live': 'polite' },
      h('span', { class: 'ra-spin', 'aria-hidden': 'true' }), busyText);
    let busy = false;
    function setBusy(msg) {
      busy = !!msg;
      busyText.textContent = msg || '';
      busyRow.classList.toggle('hidden', !busy);
      contBtn.disabled = busy;
      backBtn.disabled = busy;
      if (localFolderBtn) localFolderBtn.disabled = busy || !localfs.isSupported();
      phone.disabled = busy;
      cloud.disabled = busy;
      for (const b of others) b.disabled = busy || !providerFor(b.dataset.key).configured();
    }

    if (localFolderBtn) localFolderBtn.onclick = () => { if (!busy && localfs.isSupported()) { pick = 'localfs'; paint(); } };
    phone.onclick = () => { if (!busy) { pick = 'phone'; paint(); } };
    cloud.onclick = () => { if (!busy) { pick = 'drive'; paint(); } };

    const useCloud = async () => {
      if (busy) return;
      const P = providerFor(pick);
      try {
        if (!P.signedIn()) {
          setBusy(`Signing in to ${P.label}…`);
          await P.signIn({ returnTo: '#/setup/storage', then: `choose:${P.key}` });
        }
        setBusy(`Loading your ${P.label} folders…`);
        const f = await chooseCloudFolder(P);
        if (!f) { setBusy(''); return; }
        // Quick lightweight check for existing projects/libs, then start syncing in the background
        // and move on immediately so large libraries never block onboarding!
        setBusy(`Checking "${f.name}"…`);
        let hasRemoteDirs = false;
        try {
          const kids = await P.children(f.id, true);
          hasRemoteDirs = kids.some((k) => !k.name.startsWith('.'));
        } catch (e) { /* ignore */ }
        await kvSet('setup_has_existing', hasRemoteDirs);
        await useCloudFolder(P, f, { background: true });
        const alreadyHasKey = !!getKey() || ['openai', 'anthropic', 'google', 'xai'].some((id) => !!getProviderKey(id));
        if (hasRemoteDirs && alreadyHasKey) {
          await kvSet('setup_step', 'done');
          ai.ensureStandardCollections().catch(() => {});
          toast(`Syncing "${f.name}" in the background…`);
          go('#/');
          return;
        }
        if (hasRemoteDirs) toast(`Syncing "${f.name}" in the background — add an AI key or skip.`);
        go('#/setup/ai');
      } catch (e) {
        setBusy('');
        toast(e.message, 'error');
      }
    };

    const contBtn = button('Continue', async () => {
      if (busy) return;
      if (pick === 'localfs') {
        setBusy('Opening local folder…');
        try {
          const res = await localfs.pickFolder();
          if (!res) { setBusy(''); return; }
          if (res.pulled) await kvSet('setup_has_existing', true);
          toast(`Connected local folder "${res.name}".`);
          go('#/setup/ai');
        } catch (e) {
          setBusy('');
          if (e && e.name === 'AbortError') return;
          toast(e.message || 'Could not open local folder.', 'error');
        }
      } else if (pick === 'phone') {
        setBusy(desk ? 'Setting up browser storage…' : 'Setting up your phone library…');
        try {
          await kvSet('storage', 'phone');
          go('#/setup/ai');
        } finally { setBusy(''); }
      } else await useCloud();
    }, 'primary wide');

    const backBtn = button(desk ? 'Use browser storage instead' : 'Use on this phone instead', async () => {
      if (busy) return;
      setBusy(desk ? 'Setting up browser storage…' : 'Setting up your phone library…');
      try {
        await kvSet('storage', 'phone');
        go('#/setup/ai');
      } finally { setBusy(''); }
    }, 'ghost wide');

    body.append(...[
      h('h1', {}, 'Where should your writing live?'),
      h('p', { class: 'lead' }, desk ? 'Either way, Kalamo keeps working offline.' : 'Either way, the phone keeps working without internet.'),
      localFolderBtn,
      phone,
      cloud,
      idBox,
      ...others,
      busyRow,
    ].filter(Boolean));
    paint();
    foot.append(contBtn, backBtn);

    // Since Screen 0 already signed the user into Google or Microsoft, open the folder chooser once immediately
    if ((after.startsWith('choose:') || authProv === 'google' || authProv === 'onedrive') && providerFor(pick)?.signedIn()) {
      setTimeout(() => useCloud(), 30);
    }
  }

  if (step === 'ai') {
    // OpenRouter hero first, then direct providers alphabetically (shared identically on Desktop & Mobile)
    const DIRECT_PROVIDERS = [
      { id: 'anthropic', name: 'Anthropic (Claude)', placeholder: 'sk-ant-…' },
      { id: 'google', name: 'Google (Gemini)', placeholder: 'AIza…' },
      { id: 'openai', name: 'OpenAI (ChatGPT)', placeholder: 'sk-…' },
      { id: 'xai', name: 'xAI (Grok)', placeholder: 'xai-…' },
    ];
    const orKey = getKey();
    const hasAny = !!orKey || DIRECT_PROVIDERS.some((p) => !!getProviderKey(p.id));
    const aiBusyText = h('span', {});
    const aiBusyRow = h('div', { class: 'setup-busy hidden', role: 'status', 'aria-live': 'polite' },
      h('span', { class: 'ra-spin', 'aria-hidden': 'true' }), aiBusyText);
    const setAiBusy = (msg) => {
      aiBusyText.textContent = msg || '';
      aiBusyRow.classList.toggle('hidden', !msg);
    };

    body.append(
      h('h1', {}, 'Your AI key'),
      h('p', { class: 'lead' }, desk
        ? 'Your keys stay only on this computer — never in the library or cloud.'
        : 'Your keys stay only on this phone — never in the library or cloud.'),
    );

    if (orKey) {
      body.append(h('div', { class: 'choice picked' }, icon('check'), h('div', {}, h('b', {}, 'OpenRouter connected'), h('span', {}, `Saved · …${orKey.slice(-4)} (you can change it in Settings).`))));
    } else {
      body.append(
        h('button', { type: 'button', class: 'btn primary wide setup-hero-btn', onclick: () => { setAiBusy('Opening OpenRouter sign-in…'); startSignIn('#/setup/ai'); } },
          h('strong', {}, 'Use OpenRouter for free'),
          h('span', { class: 'setup-hero-sub' }, 'Recommended — 1-click free sign-in for free & paid models')),
        button('Paste an OpenRouter key', async () => {
          const k = await ask('OpenRouter key', { label: 'API key', placeholder: 'sk-or-…', ok: 'Save' });
          if (!k) return;
          setAiBusy('Checking OpenRouter key…');
          try {
            const t = await ai.testKey(k.trim());
            if (!t.ok) { toast(t.message, 'error'); return; }
            await setKey(k.trim(), 'pasted');
            toast('OpenRouter key saved.');
            mountSetup(root, 'ai');
          } finally { setAiBusy(''); }
        }, 'wide'),
      );
    }

    body.append(
      h('p', { class: 'setup-or-heading' }, 'Or, do you have your own key?'),
      ...DIRECT_PROVIDERS.map((p) => {
        const saved = getProviderKey(p.id);
        return h('button', {
          type: 'button',
          class: 'choice' + (saved ? ' picked' : ''),
          dataset: { provider: p.id },
          onclick: async () => {
            const k = await ask(`${p.name} API key`, { label: 'API key', placeholder: p.placeholder, value: saved || '', ok: 'Save' });
            if (k == null) return;
            const trimmed = k.trim();
            if (!trimmed) return;
            await setProviderKey(p.id, trimmed);
            toast(`${p.name} key saved.`);
            mountSetup(root, 'ai');
          },
        }, icon(saved ? 'check' : 'key'), h('div', {}, h('b', {}, p.name), h('span', {}, saved ? `Saved · …${saved.slice(-4)}` : (desk ? 'Click to paste your key' : 'Tap to paste your key'))));
      }),
      aiBusyRow,
    );

    const afterAi = async () => {
      if (kvGet('setup_rw_imported') || kvGet('setup_has_existing') || L.listProjects(sync.remoteProjects()).length > 0) {
        await finish();
      } else {
        go('#/setup/purpose');
      }
    };
    if (hasAny) {
      foot.append(button('Continue', () => afterAi(), 'primary wide'));
    } else {
      foot.append(button('Skip for now', () => afterAi(), 'ghost wide'));
    }
  }

  if (step === 'purpose') {
    mountPurposeStep(root, {
      dots, body, foot,
      finishTo: async (dest) => {
        await kvSet('setup_step', 'done');
        ai.ensureStandardCollections().catch(() => {});
        go(dest || '#/');
      },
    });
  }

  async function finish() {
    await kvSet('setup_step', 'done');
    ai.ensureStandardCollections().catch(() => {});
    go('#/');
  }
}

const googleClientIdBuiltIn = () => !!CONFIG.GOOGLE_CLIENT_ID;
/** The cloud storage choices after Google Drive, in this order (Settings → Storage too). */
export const OTHER_CLOUDS = ['onedrive', 'dropbox'];

/** New phone library: the example projects, as on a brand-new desktop library (DECISIONS: examples on first run). */
async function firstLibrary() {
  if (kvGet('examples_added') || L.listProjects().length) return;
  try { for (const x of await L.examples()) await L.addExample(x.key); } catch (e) { /* examples are a nicety */ }
  await kvSet('examples_added', true);
}

/** Use a cloud folder as the library: the phone's copy is merged into it (nothing on either side is deleted). */
export async function useCloudFolder(P, f, { background = false } = {}) {
  const curId = kvGet('active_library_id', 'default') || 'default';
  const conflict = findCloudFolderConflict(P.key, f?.id, curId);
  if (conflict) {
    const msg = `That ${P.short} folder is already used by library "${conflict.name}". Each library must use its own separate Cloud Sync folder.`;
    toast(msg, 'error');
    throw new Error(msg);
  }
  const prevP = provider();
  const prevF = cloudFolder();
  if (prevP && prevF?.id && prevP.key !== P.key) {
    await sync.writeHandoff(prevP, prevF.id, P, f?.name || '');
  }
  const where = `${P.key}:${f.id}`;
  if (syncedWith() !== where) await sync.forgetDrive();   // the cloud ids the phone knew belong to another folder
  await kvSet(P.folderKey, f);
  await kvSet('synced_with', where);
  await kvSet('storage', P.key);
  sync.dismissMismatch();
  if (background) {
    sync.syncNow().then(() => ai.loadLibrary().catch(() => {})).catch(() => {});
    return;
  }
  toast(`Connecting to ${P.label}…`);
  await sync.syncNow();
  const st = sync.getStatus();
  if (st.state === 'error') toast(st.message, 'error');
  await ai.loadLibrary().catch(() => {});
}

/** Browse the folders of My Drive (or OneDrive, Dropbox); resolves {id, name, path} or null. */
export function chooseCloudFolder(P, { defaultName } = {}) {
  return new Promise((resolve) => {
    const trail = [{ id: P.rootId, name: P.rootName }];
    const crumbs = h('p', { class: 'crumbs' });
    const listEl = h('div', { class: 'list' });
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); s.close('done'); };
    const here = () => trail[trail.length - 1];
    // Preserve legacy _CloudSync default only for phone first-time setup when no defaultName is passed
    const keepLegacySuffix = !isDesktopViewport() && !defaultName;
    const suggestedName = String(defaultName || '').trim() || (keepLegacySuffix ? 'Kalamo Library_CloudSync' : 'Kalamo Library');
    const formatFolderName = (raw) => {
      const clean = String(raw || '').trim();
      if (!clean) return '';
      if (!keepLegacySuffix) return clean;
      if (/[_\-\s]cloudsync$/i.test(clean)) return clean.replace(/[_\-\s]cloudsync$/i, '_CloudSync');
      if (/cloudsync$/i.test(clean)) return clean;
      return `${clean}_CloudSync`;
    };
    async function makeFolder(name) {
      const finalName = formatFolderName(name);
      if (!finalName) return;
      try { const f = await P.createFolder(finalName, here().id); trail.push({ id: f.id, name: f.name }); load(); } catch (e) { toast(e.message, 'error'); }
    }
    async function load() {
      crumbs.textContent = trail.map((t) => t.name).join(' › ');
      listEl.replaceChildren(h('p', { class: 'note', style: { padding: '12px 16px' } }, 'Loading…'));
      try {
        const kids = (await P.children(here().id, true)).filter((f) => !f.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name));
        const rows = [];
        if (trail.length > 1) rows.push(h('button', { type: 'button', class: 'item', onclick: () => { trail.pop(); load(); } }, icon('back'), h('div', { class: 't' }, h('b', {}, 'Up'))));
        for (const f of kids) rows.push(h('button', { type: 'button', class: 'item', onclick: () => { trail.push({ id: f.id, name: f.name }); load(); } }, icon('folder'), h('div', { class: 't' }, h('b', {}, f.name)), icon('chevron')));
        if (!kids.length) {
          if (P.key === 'drive' && trail.length === 1) {
            rows.push(
              h('p', { class: 'note', style: { padding: '12px 16px' } }, 'No Kalamo folders in Google Drive yet. Create one below, or sync from Kalamo Desktop first so it appears here.'),
              h('div', { style: { padding: '0 16px 12px' } }, button([icon('plus'), `Create '${suggestedName}' folder`], () => makeFolder(suggestedName), 'wide')),
            );
          } else {
            rows.push(h('p', { class: 'note', style: { padding: '12px 16px' } }, 'No folders here.'));
          }
        }
        listEl.replaceChildren(...rows);
      } catch (e) {
        if (e instanceof NeedSignIn) {
          listEl.replaceChildren(
            h('p', { class: 'note', style: { padding: '12px 16px', color: 'var(--danger)' } }, e.message),
            h('div', { style: { padding: '0 16px 12px' } },
              button(`Sign in to ${P.label}`, () => P.signIn({ returnTo: location.hash || '#/settings/folders', then: `choose:${P.key}` }), 'primary wide')),
          );
        } else {
          listEl.replaceChildren(h('p', { class: 'note', style: { padding: '12px 16px', color: 'var(--danger)' } }, e.message));
        }
      }
    }
    const pickerNote = P.key === 'drive'
      ? 'For your privacy, Kalamo only sees folders it creates in Google Drive. Pick a Kalamo folder synced from your desktop, or create a new one.'
      : `Pick the folder that holds your project folders (the desktop's library folder inside ${P.label}), or make a new one.`;
    const s = sheet({
      title: 'Choose the library folder', tall: true,
      body: h('div', {}, h('p', { class: 'note' }, pickerNote), crumbs, listEl),
      onClose: () => { if (!done) { done = true; resolve(null); } },
      actions: [
        button('New folder', async () => {
          const n = await ask('New folder', {
            label: keepLegacySuffix ? 'Name (ends with _CloudSync)' : 'Folder name',
            value: suggestedName,
            ok: 'Create',
          });
          if (!n) return;
          await makeFolder(n.trim());
        }, 'ghost'),
        button('Use this folder', () => {
          if (trail.length === 1) { toast(`Please choose or make a folder inside ${P.rootName}.`, 'error'); return; }
          finish({ id: here().id, name: here().name, path: trail.map((t) => t.name).join(' › ') });
        }, 'primary'),
      ],
    });
    load();
  });
}
