import React, { useState, useEffect, useMemo, useRef } from 'react';

// ============================================================================
// CONFIGURAZIONE E COSTANTI
// ============================================================================
const FALLBACK_RENDER_API_URL = 'https://todo-app-api-i7po.onrender.com';
const DEFAULT_API_URL = import.meta?.env?.VITE_API_URL || FALLBACK_RENDER_API_URL;
const DB_NAME = 'todo_family_pwa_db';
const DB_VERSION = 1;
const SESSION_KEY = 'todo_family_session_v1';
const API_URL_KEY = 'todo_family_api_url_v1';

const STATI = ['Aperta', 'In corso', 'Posticipata', 'Completata', 'Annullata'];
const PRIORITA = ['Bassa', 'Media', 'Alta', 'Urgente'];
const RUOLI = ['Admin', 'Membro', 'Bambino'];
const COLORI_PROFILO = ['#2563EB', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4'];

const PRIORITA_STYLES = {
  Bassa: 'bg-slate-100 text-slate-700 border-slate-200',
  Media: 'bg-blue-50 text-blue-700 border-blue-200',
  Alta: 'bg-amber-50 text-amber-700 border-amber-200',
  Urgente: 'bg-rose-50 text-rose-700 border-rose-200',
};

const STATO_STYLES = {
  Aperta: 'bg-sky-50 text-sky-700 border-sky-200',
  'In corso': 'bg-indigo-50 text-indigo-700 border-indigo-200',
  Posticipata: 'bg-amber-50 text-amber-700 border-amber-200',
  Completata: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Annullata: 'bg-slate-100 text-slate-500 border-slate-200',
};

// ============================================================================
// HELPER INDEXEDDB (FALLBACK LOCALE & CACHE OFFLINE)
// ============================================================================
function openLocalDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('state')) {
        db.createObjectStore('state', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveLocalState(payload) {
  try {
    const db = await openLocalDB();
    const tx = db.transaction('state', 'readwrite');
    tx.objectStore('state').put({ key: 'app_data', value: payload, updatedAt: Date.now() });
  } catch {
    localStorage.setItem('todo_family_fallback_v1', JSON.stringify(payload));
  }
}

async function loadLocalState() {
  try {
    const db = await openLocalDB();
    return await new Promise((resolve) => {
      const tx = db.transaction('state', 'readonly');
      const req = tx.objectStore('state').get('app_data');
      req.onsuccess = () => resolve(req.result?.value || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    const raw = localStorage.getItem('todo_family_fallback_v1');
    return raw ? JSON.parse(raw) : null;
  }
}

// ============================================================================
// UTILITY DATE, FORMATTAZIONE, RICORRENZE E PULIZIA MEDIA
// ============================================================================
function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function toLocalISO(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDuration(sec = 0) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(r).padStart(2, '0')}s`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function computeNextRecurrenceDate(currentDate, ricorrenza) {
  if (!ricorrenza || !ricorrenza.tipo || ricorrenza.tipo === 'nessuna') return null;
  const d = currentDate ? new Date(`${currentDate}T12:00:00`) : new Date();
  const intervallo = Math.max(1, Number(ricorrenza.intervallo || 1));
  if (ricorrenza.tipo === 'giornaliera') d.setDate(d.getDate() + intervallo);
  if (ricorrenza.tipo === 'settimanale') d.setDate(d.getDate() + 7 * intervallo);
  if (ricorrenza.tipo === 'mensile') d.setMonth(d.getMonth() + intervallo);
  if (ricorrenza.tipo === 'annuale') d.setFullYear(d.getFullYear() + intervallo);
  return d.toISOString().slice(0, 10);
}

function isMediaExpired(task, attachment, cleanupConfig) {
  if (!cleanupConfig?.enabled) return false;
  if (task.stato !== 'Completata' || !task.completata_at) return false;
  if (attachment.tipo !== 'image' && attachment.tipo !== 'video') return false;
  const closedMs = new Date(task.completata_at).getTime();
  const thresholdMs = Math.max(1, Number(cleanupConfig.daysAfterCompletion || 15)) * 86400 * 1000;
  return Date.now() - closedMs > thresholdMs;
}

function compressImageFile(file, maxWidth = 1280, quality = 0.78) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve({
          dataUrl,
          mimeType: 'image/jpeg',
          size: Math.round((dataUrl.length * 3) / 4),
        });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function createEmptyTask(userId, defaultCategoryId) {
  return {
    id: `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    titolo: '',
    note: '',
    stato: 'Aperta',
    priorita: 'Media',
    visibilita: 'Pubblica',
    gruppo_id: 'grp_family',
    tipologia_id: defaultCategoryId || null,
    creatore_id: userId,
    assegnatari_ids: userId ? [userId] : [],
    chiunque_gruppo: false,
    data_scadenza: todayISO(),
    ora_scadenza: '',
    alert_giorni: 0,
    durata_stimata_min: 0,
    tempo_impiegato_sec: 0,
    ricorrenza: { tipo: 'nessuna', intervallo: 1 },
    sottoattivita: [],
    tag: [],
    commenti: [],
    completata_at: null,
    eliminata_at: null,
    created_at: new Date().toISOString(),
  };
}

// ============================================================================
// COMPONENTE PRINCIPALE
// ============================================================================
export default function App() {
  const [apiUrl, setApiUrl] = useState(() => {
    const saved = localStorage.getItem(API_URL_KEY);
    return saved && saved.trim() ? saved.trim() : DEFAULT_API_URL;
  });

  const [session, setSession] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch {
      return null;
    }
  });

  const [syncStatus, setSyncStatus] = useState('offline'); // 'synced' | 'syncing' | 'offline'

  // --- Stati Schermata Login ---
  const [inviteCode, setInviteCode] = useState(() => session?.inviteCode || '');
  const [inviteVerified, setInviteVerified] = useState(false);
  const [loginProfiles, setLoginProfiles] = useState([]);
  const [needsInitialAdmin, setNeedsInitialAdmin] = useState(false);
  const [selectedProfileId, setSelectedProfileId] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [adminSetupForm, setAdminSetupForm] = useState({ nome: '', pin: '', colore: '#2563EB' });
  const [authLoading, setAuthLoading] = useState(false);

  // --- Dati Principali Gestionale ---
  const [users, setUsers] = useState([]);
  const [groups, setGroups] = useState([
    { id: 'grp_family', nome: 'Family', is_system: true, membri_ids: [] },
    { id: 'grp_adulti', nome: 'Adulti', is_system: true, membri_ids: [] },
  ]);
  const [categories, setCategories] = useState([
    { id: 'cat_casa', nome: 'Casa', colore: '#10B981', icona: 'home' },
    { id: 'cat_spesa', nome: 'Spesa', colore: '#F59E0B', icona: 'cart' },
    { id: 'cat_salute', nome: 'Salute & Documenti', colore: '#EF4444', icona: 'heart' },
  ]);
  const [tasks, setTasks] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const [mediaCleanup, setMediaCleanup] = useState({ enabled: true, daysAfterCompletion: 15 });

  // --- Navigazione, Filtri, Modali e Toast ---
  const [activeTab, setActiveTab] = useState('dashboard');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStato, setFilterStato] = useState('ATTIVE');
  const [filterGruppo, setFilterGruppo] = useState('TUTTI');
  const [filterTipologia, setFilterTipologia] = useState('TUTTE');
  const [filterSoloMie, setFilterSoloMie] = useState(false);
  const [sortBy, setSortBy] = useState('scadenza');
  const [compactView, setCompactView] = useState(false);

  const [quickTitle, setQuickTitle] = useState('');
  const [editingTask, setEditingTask] = useState(null);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [newCommentText, setNewCommentText] = useState('');
  const [lightboxMedia, setLightboxMedia] = useState(null);
  const [toast, setToast] = useState(null);

  // --- Impostazioni ---
  const [newUserForm, setNewUserForm] = useState({ nome: '', ruolo: 'Membro', pin: '', colore: '#10B981' });
  const [newGroupName, setNewGroupName] = useState('');
  const [newCategoryForm, setNewCategoryForm] = useState({ nome: '', colore: '#6366F1' });

  // --- Focus Timer ---
  const [activeTimerTaskId, setActiveTimerTaskId] = useState(null);

  // --- Calendario ---
  const [calendarMode, setCalendarMode] = useState('month');
  const [calendarCursor, setCalendarCursor] = useState(() => new Date());

  // --- Registrazione Audio ---
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [recordingTaskId, setRecordingTaskId] = useState(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  const currentUser = useMemo(
    () => users.find((u) => u.id === session?.user?.id) || session?.user || null,
    [users, session]
  );

  const isLocalOnlySession = Boolean(session?.token && session.token.startsWith('local-'));

  function showToast(message, type = 'info') {
    const id = Date.now() + Math.random();
    setToast({ message, type, id });
    setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 3600);
  }

  function updateApiUrl(nextUrl) {
    const clean = (nextUrl || '').trim().replace(/\/$/, '');
    setApiUrl(clean);
    localStorage.setItem(API_URL_KEY, clean);
  }

  // ============================================================================
  // WRAPPER CHIAMATE API
  // ============================================================================
  async function apiFetch(path, options = {}) {
    const base = (apiUrl || '').trim().replace(/\/$/, '');
    if (!base) throw new Error('API_NOT_CONFIGURED');

    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (session?.token && !session.token.startsWith('local-')) {
      headers.Authorization = `Bearer ${session.token}`;
    }

    const res = await fetch(`${base}${path}`, { ...options, headers });

    const refreshedToken = res.headers.get('X-Refreshed-Token');
    if (refreshedToken && session) {
      const updatedSession = { ...session, token: refreshedToken };
      setSession(updatedSession);
      localStorage.setItem(SESSION_KEY, JSON.stringify(updatedSession));
    }

    if (res.status === 401 && session?.token) {
      const savedCode = session.inviteCode || inviteCode || '';
      setSession(null);
      localStorage.removeItem(SESSION_KEY);
      setInviteCode(savedCode);
      setInviteVerified(false);
      showToast('Sessione scaduta: reinserisci il PIN', 'warning');
      throw new Error('SESSION_EXPIRED');
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Errore HTTP ${res.status}`);
    return data;
  }

  // ============================================================================
  // CARICAMENTO INIZIALE E SINCRONIZZAZIONE
  // ============================================================================
  useEffect(() => {
    (async () => {
      const cached = await loadLocalState();
      if (cached) {
        if (cached.users?.length) setUsers(cached.users);
        if (cached.groups?.length) setGroups(cached.groups);
        if (cached.categories?.length) setCategories(cached.categories);
        if (cached.tasks) setTasks(cached.tasks);
        if (cached.attachments) setAttachments(cached.attachments);
        if (cached.mediaCleanup) setMediaCleanup(cached.mediaCleanup);
      }
    })();
  }, []);

  useEffect(() => {
    if (!session?.token || isLocalOnlySession) {
      setSyncStatus('offline');
      return;
    }
    syncFromCloud();
  }, [session?.token, isLocalOnlySession, apiUrl]);

  async function syncFromCloud() {
    if (!apiUrl) {
      setSyncStatus('offline');
      return;
    }
    if (!session?.token || session.token.startsWith('local-')) {
      setSyncStatus('offline');
      showToast('Sessione locale attiva: usa "Cambia profilo" per accedere al cloud', 'warning');
      return;
    }
    setSyncStatus('syncing');
    try {
      const data = await apiFetch('/api/sync');
      const nextUsers = data.users || [];
      const nextGroups = data.groups?.length ? data.groups : groups;
      const nextCategories = data.categories?.length ? data.categories : categories;
      const nextTasks = data.tasks || [];
      const nextAttachments = data.attachments || [];
      const nextCleanup = data.mediaCleanup || mediaCleanup;

      setUsers(nextUsers);
      setGroups(nextGroups);
      setCategories(nextCategories);
      setTasks(nextTasks);
      setAttachments(nextAttachments);
      setMediaCleanup(nextCleanup);
      setSyncStatus('synced');

      await saveLocalState({
        users: nextUsers,
        groups: nextGroups,
        categories: nextCategories,
        tasks: nextTasks,
        attachments: nextAttachments,
        mediaCleanup: nextCleanup,
      });
    } catch (err) {
      if (err.message !== 'SESSION_EXPIRED') {
        setSyncStatus('offline');
        showToast(err.message || 'Impossibile raggiungere il server API', 'warning');
      }
    }
  }

  useEffect(() => {
    if (!session) return;
    saveLocalState({ users, groups, categories, tasks, attachments, mediaCleanup });
  }, [users, groups, categories, tasks, attachments, mediaCleanup, session]);

  useEffect(() => {
    if (!mediaCleanup?.enabled || attachments.length === 0) return;
    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    const filtered = attachments.filter((att) => {
      const t = taskMap.get(att.task_id);
      return !t || !isMediaExpired(t, att, mediaCleanup);
    });
    if (filtered.length !== attachments.length) {
      const removed = attachments.length - filtered.length;
      setAttachments(filtered);
      showToast(`Pulizia automatica: rimossi ${removed} file foto/video scaduti`, 'info');
    }
  }, [tasks, attachments, mediaCleanup]);

  useEffect(() => {
    if (!activeTimerTaskId) return;
    const id = setInterval(() => {
      setTasks((prev) =>
        prev.map((t) =>
          t.id === activeTimerTaskId
            ? { ...t, tempo_impiegato_sec: (t.tempo_impiegato_sec || 0) + 1 }
            : t
        )
      );
    }, 1000);
    return () => clearInterval(id);
  }, [activeTimerTaskId]);

  // ============================================================================
  // FLUSSO LOGIN
  // ============================================================================
  async function handleVerifyInvite(e) {
    e?.preventDefault();
    if (!inviteCode.trim()) {
      showToast('Inserisci il Codice Famiglia', 'error');
      return;
    }
    setAuthLoading(true);
    try {
      if (apiUrl) {
        const res = await apiFetch('/api/auth/profiles', {
          method: 'POST',
          body: JSON.stringify({ inviteCode: inviteCode.trim() }),
        });
        const profs = res.profiles || [];
        setLoginProfiles(profs);
        setNeedsInitialAdmin(Boolean(res.needsInitialAdmin));
        if (profs.length === 1) setSelectedProfileId(profs[0].id);
        else if (profs.length > 0 && !profs.some((p) => p.id === selectedProfileId)) {
          setSelectedProfileId(profs[0].id);
        }
        setInviteVerified(true);
      } else {
        setInviteVerified(true);
        setLoginProfiles(users);
        setNeedsInitialAdmin(users.length === 0);
      }
    } catch (err) {
      showToast(err.message || 'Codice famiglia non valido', 'error');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleInitialAdminSetup(e) {
    e.preventDefault();
    if (!adminSetupForm.nome.trim() || !/^\d{4}$/.test(adminSetupForm.pin)) {
      showToast('Inserisci un nome e un PIN di 4 cifre', 'error');
      return;
    }
    setAuthLoading(true);
    try {
      if (apiUrl) {
        const res = await apiFetch('/api/auth/setup-admin', {
          method: 'POST',
          body: JSON.stringify({
            inviteCode: inviteCode.trim(),
            nome: adminSetupForm.nome.trim(),
            pin: adminSetupForm.pin,
            colore: adminSetupForm.colore,
          }),
        });
        const newSession = { token: res.token, user: res.user, inviteCode: inviteCode.trim() };
        setSession(newSession);
        localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
        setSyncStatus('synced');
        showToast(`Benvenuto ${res.user.nome}! Profilo Admin creato`, 'success');
      } else {
        const adminUser = {
          id: `usr_${Date.now()}`,
          nome: adminSetupForm.nome.trim(),
          ruolo: 'Admin',
          colore: adminSetupForm.colore,
          pinLocal: adminSetupForm.pin,
          attivo: true,
        };
        setUsers([adminUser]);
        setGroups((prev) => prev.map((g) => ({ ...g, membri_ids: [adminUser.id] })));
        const newSession = { token: `local-${Date.now()}`, user: adminUser, inviteCode: inviteCode.trim() };
        setSession(newSession);
        localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
        setSyncStatus('offline');
      }
    } catch (err) {
      showToast(err.message || 'Errore creazione Admin', 'error');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleLoginPin(e) {
    e.preventDefault();
    if (!selectedProfileId || !/^\d{4}$/.test(pinInput)) {
      showToast('Seleziona un profilo e inserisci il PIN a 4 cifre', 'error');
      return;
    }
    setAuthLoading(true);
    try {
      if (apiUrl) {
        const res = await apiFetch('/api/auth/login-pin', {
          method: 'POST',
          body: JSON.stringify({
            inviteCode: inviteCode.trim(),
            userId: selectedProfileId,
            pin: pinInput,
          }),
        });
        const newSession = { token: res.token, user: res.user, inviteCode: inviteCode.trim() };
        setSession(newSession);
        localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
        setPinInput('');
        setSyncStatus('synced');
        showToast(`Ciao ${res.user.nome}!`, 'success');
      } else {
        const found = users.find((u) => u.id === selectedProfileId);
        if (!found || (found.pinLocal && found.pinLocal !== pinInput)) {
          throw new Error('PIN errato');
        }
        const newSession = { token: `local-${Date.now()}`, user: found, inviteCode: inviteCode.trim() };
        setSession(newSession);
        localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
        setPinInput('');
        setSyncStatus('offline');
      }
    } catch (err) {
      showToast(err.message || 'Accesso non riuscito', 'error');
    } finally {
      setAuthLoading(false);
    }
  }

  function handleSwitchProfile() {
    const code = session?.inviteCode || inviteCode || '';
    setSession(null);
    localStorage.removeItem(SESSION_KEY);
    setPinInput('');
    setInviteCode(code);
    setInviteVerified(false);
  }

  // ============================================================================
  // CRUD ATTIVITÀ, PERMESSI, SOTTO-ATTIVITÀ E RICORRENZE
  // ============================================================================
  function canUserViewTask(task) {
    if (!currentUser) return false;
    if (task.visibilita === 'Privata') {
      return task.creatore_id === currentUser.id;
    }
    if (task.creatore_id === currentUser.id) return true;
    const grp = groups.find((g) => g.id === task.gruppo_id);
    if (!grp) return true;
    return Array.isArray(grp.membri_ids) && grp.membri_ids.includes(currentUser.id);
  }

  async function persistTask(taskObj) {
    const isPrivata = taskObj.visibilita === 'Privata';
    const normalized = {
      ...taskObj,
      gruppo_id: isPrivata ? null : taskObj.gruppo_id || 'grp_family',
      assegnatari_ids: isPrivata ? [taskObj.creatore_id] : taskObj.assegnatari_ids || [],
      chiunque_gruppo: isPrivata ? false : Boolean(taskObj.chiunque_gruppo),
      updated_at: new Date().toISOString(),
    };

    setTasks((prev) => {
      const exists = prev.some((t) => t.id === normalized.id);
      return exists ? prev.map((t) => (t.id === normalized.id ? normalized : t)) : [normalized, ...prev];
    });

    if (apiUrl && session?.token && !session.token.startsWith('local-')) {
      setSyncStatus('syncing');
      try {
        await apiFetch('/api/tasks', {
          method: 'POST',
          body: JSON.stringify(normalized),
        });
        setSyncStatus('synced');
      } catch {
        setSyncStatus('offline');
        showToast('Salvato in locale (sync cloud in attesa)', 'warning');
      }
    } else {
      setSyncStatus('offline');
    }
  }

  async function handleQuickAdd(e) {
    e.preventDefault();
    if (!quickTitle.trim() || !currentUser) return;

    const words = quickTitle.trim().split(/\s+/);
    const tags = [];
    const mentionedIds = [];
    const cleanWords = [];

    words.forEach((w) => {
      if (w.startsWith('#') && w.length > 1) {
        tags.push(w.slice(1).toLowerCase());
      } else if (w.startsWith('@') && w.length > 1) {
        const namePart = w.slice(1).toLowerCase();
        const foundUser = users.find((u) => u.nome.toLowerCase().startsWith(namePart));
        if (foundUser) mentionedIds.push(foundUser.id);
        cleanWords.push(w);
      } else {
        cleanWords.push(w);
      }
    });

    const newTask = {
      ...createEmptyTask(currentUser.id, categories[0]?.id),
      titolo: cleanWords.join(' ') || quickTitle.trim(),
      assegnatari_ids: mentionedIds.length ? mentionedIds : [currentUser.id],
      tag: tags,
    };

    setQuickTitle('');
    await persistTask(newTask);
    showToast('Attività creata', 'success');
  }

  async function handleCompleteTask(task) {
    const nowIso = new Date().toISOString();
    const updated = { ...task, stato: 'Completata', completata_at: nowIso };
    await persistTask(updated);

    if (task.ricorrenza && task.ricorrenza.tipo && task.ricorrenza.tipo !== 'nessuna') {
      const nextDate = computeNextRecurrenceDate(task.data_scadenza || todayISO(), task.ricorrenza);
      const nextOccurrence = {
        ...task,
        id: `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        stato: 'Aperta',
        data_scadenza: nextDate,
        completata_at: null,
        eliminata_at: null,
        tempo_impiegato_sec: 0,
        sottoattivita: (task.sottoattivita || []).map((s) => ({ ...s, done: false })),
        created_at: nowIso,
      };
      await persistTask(nextOccurrence);
      showToast(`Completata! Creata prossima occorrenza per il ${nextDate}`, 'success');
    } else {
      showToast('Attività completata', 'success');
    }
  }

  async function handleToggleSubtask(task, subId) {
    const updatedSubs = (task.sottoattivita || []).map((s) =>
      s.id === subId ? { ...s, done: !s.done } : s
    );
    const updatedTask = { ...task, sottoattivita: updatedSubs };
    await persistTask(updatedTask);

    const allDone = updatedSubs.length > 0 && updatedSubs.every((s) => s.done);
    if (allDone && task.stato !== 'Completata') {
      const confirmClose = window.confirm(
        `Hai completato tutte le sotto-attività di "${task.titolo}". Vuoi chiudere anche l'attività principale?`
      );
      if (confirmClose) {
        await handleCompleteTask(updatedTask);
      }
    }
  }

  function handleDuplicateTask(task) {
    const copy = {
      ...task,
      id: `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      titolo: `${task.titolo} (Copia)`,
      stato: 'Aperta',
      creatore_id: currentUser.id,
      completata_at: null,
      eliminata_at: null,
      tempo_impiegato_sec: 0,
      sottoattivita: (task.sottoattivita || []).map((s) => ({ ...s, done: false })),
      created_at: new Date().toISOString(),
    };
    persistTask(copy);
    showToast('Attività duplicata', 'success');
  }

  function handleMoveToTrash(task) {
    if (activeTimerTaskId === task.id) setActiveTimerTaskId(null);
    persistTask({ ...task, eliminata_at: new Date().toISOString() });
    showToast('Spostata nel cestino', 'info');
  }

  function handleRestoreFromTrash(task) {
    persistTask({ ...task, eliminata_at: null });
    showToast('Attività ripristinata', 'success');
  }

  async function handleDeletePermanently(taskId) {
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    setAttachments((prev) => prev.filter((a) => a.task_id !== taskId));
    if (apiUrl && session?.token && !session.token.startsWith('local-')) {
      try {
        await apiFetch(`/api/tasks/${taskId}`, { method: 'DELETE' });
      } catch {
        // Ignora se non presente
      }
    }
    showToast('Eliminata definitivamente', 'info');
  }

  // ============================================================================
  // DETTATURA VOCALE, REGISTRAZIONE AUDIO E ALLEGATI
  // ============================================================================
  function startVoiceDictation(onResult) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast('Dettatura vocale non supportata su questo browser', 'warning');
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = 'it-IT';
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      onResult(transcript);
    };
    recognition.onerror = () => {
      showToast('Errore durante la dettatura vocale', 'error');
    };
    recognition.start();
    showToast('Parla ora...', 'info');
  }

  async function toggleAudioRecording(taskId) {
    if (isRecordingAudio) {
      mediaRecorderRef.current?.stop();
      setIsRecordingAudio(false);
      setRecordingTaskId(null);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.onloadend = () => {
          const newAtt = {
            id: `att_${Date.now()}`,
            task_id: taskId,
            tipo: 'audio',
            nome_file: `Nota_vocale_${new Date().toLocaleTimeString('it-IT')}.webm`,
            mime_type: 'audio/webm',
            dimensione_byte: blob.size,
            data_url: reader.result,
            created_at: new Date().toISOString(),
          };
          setAttachments((prev) => [...prev, newAtt]);
          showToast('Nota vocale allegata', 'success');
        };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach((tr) => tr.stop());
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecordingAudio(true);
      setRecordingTaskId(taskId);
      showToast('Registrazione audio avviata...', 'info');
    } catch {
      showToast('Permesso microfono negato o non disponibile', 'error');
    }
  }

  async function handleFileAttachment(taskId, e) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.type.startsWith('image/')) {
      const compressed = await compressImageFile(file);
      setAttachments((prev) => [
        ...prev,
        {
          id: `att_${Date.now()}`,
          task_id: taskId,
          tipo: 'image',
          nome_file: file.name,
          mime_type: compressed.mimeType,
          dimensione_byte: compressed.size,
          data_url: compressed.dataUrl,
          created_at: new Date().toISOString(),
        },
      ]);
      showToast('Immagine compressa e allegata', 'success');
      return;
    }

    if (file.size > 6 * 1024 * 1024) {
      showToast('File troppo grande (massimo 6 MB)', 'warning');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const tipo = file.type.startsWith('video/')
        ? 'video'
        : file.type.startsWith('audio/')
          ? 'audio'
          : 'file';
      setAttachments((prev) => [
        ...prev,
        {
          id: `att_${Date.now()}`,
          task_id: taskId,
          tipo,
          nome_file: file.name,
          mime_type: file.type || 'application/octet-stream',
          dimensione_byte: file.size,
          data_url: reader.result,
          created_at: new Date().toISOString(),
        },
      ]);
      showToast('Allegato aggiunto', 'success');
    };
    reader.readAsDataURL(file);
  }

  // ============================================================================
  // FILTRI, KPI E ORDINAMENTO ATTIVITÀ VISIBILI
  // ============================================================================
  const visibleTasks = useMemo(() => {
    return tasks
      .filter((t) => canUserViewTask(t))
      .filter((t) => (activeTab === 'cestino' ? Boolean(t.eliminata_at) : !t.eliminata_at))
      .filter((t) => {
        if (activeTab === 'cestino') return true;
        if (filterStato === 'ATTIVE') return t.stato !== 'Completata' && t.stato !== 'Annullata';
        if (filterStato === 'TUTTE') return true;
        return t.stato === filterStato;
      })
      .filter((t) => (filterGruppo === 'TUTTI' ? true : t.gruppo_id === filterGruppo))
      .filter((t) => (filterTipologia === 'TUTTE' ? true : t.tipologia_id === filterTipologia))
      .filter((t) =>
        filterSoloMie
          ? t.creatore_id === currentUser?.id || (t.assegnatari_ids || []).includes(currentUser?.id)
          : true
      )
      .filter((t) => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        return (
          t.titolo.toLowerCase().includes(q) ||
          (t.note || '').toLowerCase().includes(q) ||
          (t.tag || []).some((tg) => tg.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (sortBy === 'priorita') {
          return PRIORITA.indexOf(b.priorita) - PRIORITA.indexOf(a.priorita);
        }
        if (sortBy === 'titolo') return a.titolo.localeCompare(b.titolo);
        const da = a.data_scadenza || '9999-12-31';
        const db = b.data_scadenza || '9999-12-31';
        if (da !== db) return da.localeCompare(db);
        return (a.ora_scadenza || '23:59').localeCompare(b.ora_scadenza || '23:59');
      });
  }, [
    tasks,
    currentUser,
    groups,
    activeTab,
    filterStato,
    filterGruppo,
    filterTipologia,
    filterSoloMie,
    searchQuery,
    sortBy,
  ]);

  const kpi = useMemo(() => {
    const today = todayISO();
    const active = tasks.filter(
      (t) =>
        canUserViewTask(t) &&
        !t.eliminata_at &&
        t.stato !== 'Completata' &&
        t.stato !== 'Annullata'
    );
    return {
      scadute: active.filter((t) => t.data_scadenza && t.data_scadenza < today).length,
      oggi: active.filter((t) => t.data_scadenza === today).length,
      mie: active.filter((t) => (t.assegnatari_ids || []).includes(currentUser?.id)).length,
      cestino: tasks.filter((t) => canUserViewTask(t) && Boolean(t.eliminata_at)).length,
    };
  }, [tasks, currentUser, groups]);

  // ============================================================================
  // BACKUP JSON EXPORT / IMPORT & IMPOSTAZIONI
  // ============================================================================
  function handleExportJSON() {
    const payload = {
      exportedAt: new Date().toISOString(),
      users,
      groups,
      categories,
      tasks,
      attachments,
      mediaCleanup,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `backup_todo_family_${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Backup JSON esportato', 'success');
  }

  function handleImportJSON(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        if (parsed.users) setUsers(parsed.users);
        if (parsed.groups) setGroups(parsed.groups);
        if (parsed.categories) setCategories(parsed.categories);
        if (parsed.tasks) setTasks(parsed.tasks);
        if (parsed.attachments) setAttachments(parsed.attachments);
        if (parsed.mediaCleanup) setMediaCleanup(parsed.mediaCleanup);
        showToast('Backup JSON ripristinato con successo', 'success');
      } catch {
        showToast('File JSON non valido', 'error');
      }
    };
    reader.readAsText(file);
  }

  async function handleAddUser(e) {
    e.preventDefault();
    if (!newUserForm.nome.trim() || !/^\d{4}$/.test(newUserForm.pin)) {
      showToast('Inserisci nome e PIN di 4 cifre', 'error');
      return;
    }
    const created = {
      id: `usr_${Date.now()}`,
      nome: newUserForm.nome.trim(),
      ruolo: newUserForm.ruolo,
      pin: newUserForm.pin,
      pinLocal: newUserForm.pin,
      colore: newUserForm.colore,
      attivo: true,
    };
    setUsers((prev) => [...prev, created]);
    setGroups((prev) =>
      prev.map((g) => (g.id === 'grp_family' ? { ...g, membri_ids: [...(g.membri_ids || []), created.id] } : g))
    );
    setNewUserForm({ nome: '', ruolo: 'Membro', pin: '', colore: '#10B981' });
    if (apiUrl && session?.token && !session.token.startsWith('local-')) {
      try {
        await apiFetch('/api/users', { method: 'POST', body: JSON.stringify(created) });
      } catch {
        // Ignora se endpoint non presente
      }
    }
    showToast(`Profilo ${created.nome} aggiunto`, 'success');
  }

  function handleAddGroup(e) {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    const grp = {
      id: `grp_${Date.now()}`,
      nome: newGroupName.trim(),
      is_system: false,
      membri_ids: currentUser ? [currentUser.id] : [],
    };
    setGroups((prev) => [...prev, grp]);
    setNewGroupName('');
    showToast(`Gruppo "${grp.nome}" creato`, 'success');
  }

  function handleToggleGroupMember(groupId, userId) {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        const exists = (g.membri_ids || []).includes(userId);
        return {
          ...g,
          membri_ids: exists ? g.membri_ids.filter((id) => id !== userId) : [...(g.membri_ids || []), userId],
        };
      })
    );
  }

  function handleAddCategory(e) {
    e.preventDefault();
    if (!newCategoryForm.nome.trim()) return;
    const cat = {
      id: `cat_${Date.now()}`,
      nome: newCategoryForm.nome.trim(),
      colore: newCategoryForm.colore,
      icona: 'tag',
    };
    setCategories((prev) => [...prev, cat]);
    setNewCategoryForm({ nome: '', colore: '#6366F1' });
    showToast(`Tipologia "${cat.nome}" aggiunta`, 'success');
  }

  // ============================================================================
  // SCHERMATA DI ACCESSO
  // ============================================================================
  if (!session || !currentUser) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-100 via-blue-50 to-indigo-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-slate-200 p-6 space-y-6">
          <div className="text-center space-y-1">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-blue-600 text-white text-xl font-bold shadow">
              ✓
            </div>
            <h1 className="text-2xl font-bold text-slate-900">Family ToDo PWA</h1>
            <p className="text-sm text-slate-500">Organizzazione familiare e collaborativa</p>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Server API (Neon / Render)
            </label>
            <input
              type="url"
              value={apiUrl}
              onChange={(e) => updateApiUrl(e.target.value)}
              placeholder={FALLBACK_RENDER_API_URL}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <form onSubmit={handleVerifyInvite} className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Codice Famiglia / Spazio
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={inviteCode}
                onChange={(e) => {
                  setInviteCode(e.target.value);
                  if (inviteVerified) setInviteVerified(false);
                }}
                placeholder="Es. CASA-2026"
                className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={authLoading}
                className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-50"
              >
                {authLoading ? '...' : 'Verifica'}
              </button>
            </div>
          </form>

          {inviteVerified && needsInitialAdmin && (
            <form onSubmit={handleInitialAdminSetup} className="space-y-3 border-t border-slate-100 pt-4">
              <p className="text-xs font-semibold text-blue-700 bg-blue-50 px-3 py-2 rounded-xl">
                Primo accesso rilevato: crea il profilo Admin della famiglia.
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Nome Admin</label>
                <input
                  type="text"
                  value={adminSetupForm.nome}
                  onChange={(e) => setAdminSetupForm({ ...adminSetupForm, nome: e.target.value })}
                  placeholder="Es. Luca"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">PIN (4 cifre)</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={adminSetupForm.pin}
                    onChange={(e) =>
                      setAdminSetupForm({ ...adminSetupForm, pin: e.target.value.replace(/\D/g, '') })
                    }
                    placeholder="1234"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tracking-widest"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Colore</label>
                  <input
                    type="color"
                    value={adminSetupForm.colore}
                    onChange={(e) => setAdminSetupForm({ ...adminSetupForm, colore: e.target.value })}
                    className="w-full h-[38px] rounded-xl border border-slate-300 px-1 py-1 cursor-pointer"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={authLoading}
                className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                Crea Admin ed entra
              </button>
            </form>
          )}

          {inviteVerified && !needsInitialAdmin && (
            <form onSubmit={handleLoginPin} className="space-y-3 border-t border-slate-100 pt-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                  Seleziona profilo
                </label>
                {loginProfiles.length === 0 ? (
                  <p className="text-xs text-slate-500">Nessun profilo trovato per questo codice.</p>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {loginProfiles.map((prof) => {
                      const active = selectedProfileId === prof.id;
                      return (
                        <button
                          key={prof.id}
                          type="button"
                          onClick={() => setSelectedProfileId(prof.id)}
                          className={`flex items-center gap-2 p-2.5 rounded-xl border text-left text-sm transition ${
                            active
                              ? 'border-blue-600 bg-blue-50 text-blue-900 font-semibold'
                              : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <span
                            className="w-3 h-3 rounded-full shrink-0"
                            style={{ backgroundColor: prof.colore || '#2563EB' }}
                          />
                          <span className="truncate">{prof.nome}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  PIN (4 cifre)
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="••••"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm tracking-widest focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={authLoading}
                className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                {authLoading ? 'Accesso...' : 'Accedi e sincronizza'}
              </button>
            </form>
          )}

          {toast && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                toast.type === 'error'
                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                  : toast.type === 'warning'
                    ? 'bg-amber-50 text-amber-800 border border-amber-200'
                    : 'bg-blue-50 text-blue-800 border border-blue-200'
              }`}
            >
              {toast.message}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ============================================================================
  // RENDER CARD ATTIVITÀ
  // ============================================================================
  function renderTaskCard(task) {
    const today = todayISO();
    const isOverdue =
      task.stato !== 'Completata' &&
      task.stato !== 'Annullata' &&
      task.data_scadenza &&
      task.data_scadenza < today;
    const isToday = task.data_scadenza === today;
    const group = groups.find((g) => g.id === task.gruppo_id);
    const category = categories.find((c) => c.id === task.tipologia_id);
    const taskAttachments = attachments.filter((a) => a.task_id === task.id);
    const isTimerRunning = activeTimerTaskId === task.id;
    const subs = task.sottoattivita || [];

    return (
      <div
        key={task.id}
        className={`bg-white rounded-2xl border transition ${
          isOverdue ? 'border-rose-300' : 'border-slate-200'
        } ${compactView ? 'p-3' : 'p-4'} shadow-sm space-y-2.5`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            {!task.eliminata_at && (
              <button
                type="button"
                onClick={() => handleCompleteTask(task)}
                title="Completa attività"
                className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                  task.stato === 'Completata'
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'border-slate-300 hover:border-blue-600'
                }`}
              >
                {task.stato === 'Completata' ? '✓' : ''}
              </button>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3
                  className={`font-semibold text-slate-900 ${
                    compactView ? 'text-sm' : 'text-base'
                  } ${task.stato === 'Completata' ? 'line-through text-slate-400' : ''}`}
                >
                  {task.titolo}
                </h3>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                    STATO_STYLES[task.stato] || STATO_STYLES.Aperta
                  }`}
                >
                  {task.stato}
                </span>
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                    PRIORITA_STYLES[task.priorita] || PRIORITA_STYLES.Media
                  }`}
                >
                  {task.priorita}
                </span>
                {task.visibilita === 'Privata' && (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200">
                    Privata
                  </span>
                )}
                {group && task.visibilita !== 'Privata' && (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                    {group.nome}
                  </span>
                )}
                {category && (
                  <span
                    className="text-[11px] font-medium px-2 py-0.5 rounded-full text-white"
                    style={{ backgroundColor: category.colore || '#10B981' }}
                  >
                    {category.nome}
                  </span>
                )}
                {task.data_scadenza && (
                  <span
                    className={`text-xs font-medium ${
                      isOverdue ? 'text-rose-600 font-semibold' : isToday ? 'text-blue-600' : 'text-slate-500'
                    }`}
                  >
                    📅 {task.data_scadenza} {task.ora_scadenza ? `· ${task.ora_scadenza}` : ''}
                  </span>
                )}
                {task.ricorrenza?.tipo && task.ricorrenza.tipo !== 'nessuna' && (
                  <span className="text-[11px] text-indigo-600 font-medium">
                    🔁 {task.ricorrenza.tipo}
                  </span>
                )}
              </div>

              {!compactView && task.note && (
                <p className="text-sm text-slate-600 whitespace-pre-line">{task.note}</p>
              )}

              {(task.tag || []).length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {task.tag.map((tg) => (
                    <span key={tg} className="text-[11px] text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md">
                      #{tg}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            {!task.eliminata_at ? (
              <>
                <button
                  type="button"
                  onClick={() => setActiveTimerTaskId(isTimerRunning ? null : task.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
                    isTimerRunning
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {isTimerRunning ? '⏹' : '▶'} {formatDuration(task.tempo_impiegato_sec)}
                </button>
                <button
                  type="button"
                  onClick={() => toggleAudioRecording(task.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
                    isRecordingAudio && recordingTaskId === task.id
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {isRecordingAudio && recordingTaskId === task.id ? '⏹ Stop' : '🎤 Audio'}
                </button>
                <button
                  type="button"
                  onClick={() => handleDuplicateTask(task)}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
                >
                  Duplica
                </button>
                <button
                  type="button"
                  onClick={() => setEditingTask({ ...task })}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
                >
                  Modifica
                </button>
                <button
                  type="button"
                  onClick={() => handleMoveToTrash(task)}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white text-rose-600 border border-slate-200 hover:bg-rose-50"
                >
                  🗑
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleRestoreFromTrash(task)}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-emerald-600 text-white hover:bg-emerald-700"
                >
                  Ripristina
                </button>
                <button
                  type="button"
                  onClick={() => handleDeletePermanently(task.id)}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-rose-600 text-white hover:bg-rose-700"
                >
                  Elimina
                </button>
              </>
            )}
          </div>
        </div>

        {/* Sotto-attività */}
        {!compactView && subs.length > 0 && (
          <div className="pl-8 space-y-1 pt-1">
            {subs.map((sub) => (
              <label key={sub.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(sub.done)}
                  onChange={() => handleToggleSubtask(task, sub.id)}
                  className="rounded border-slate-300"
                />
                <span className={sub.done ? 'line-through text-slate-400' : ''}>{sub.titolo}</span>
              </label>
            ))}
          </div>
        )}

        {/* Allegati */}
        {!compactView && taskAttachments.length > 0 && (
          <div className="pl-8 flex flex-wrap gap-2 pt-1">
            {taskAttachments.map((att) => (
              <div key={att.id} className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-xs">
                {att.tipo === 'audio' ? (
                  <audio controls src={att.data_url} className="h-7 max-w-[200px]" />
                ) : att.tipo === 'image' ? (
                  <button
                    type="button"
                    onClick={() => setLightboxMedia(att)}
                    className="text-blue-600 hover:underline font-medium"
                  >
                    🖼 {att.nome_file}
                  </button>
                ) : (
                  <a
                    href={att.data_url}
                    download={att.nome_file}
                    className="text-slate-700 hover:underline"
                  >
                    📎 {att.nome_file}
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // VISTA CALENDARIO
  // ============================================================================
  function renderCalendarView() {
    const year = calendarCursor.getFullYear();
    const month = calendarCursor.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells = [];

    for (let i = 0; i < startOffset; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));

    const tasksByDate = new Map();
    visibleTasks.forEach((t) => {
      if (!t.data_scadenza) return;
      const list = tasksByDate.get(t.data_scadenza) || [];
      list.push(t);
      tasksByDate.set(t.data_scadenza, list);
    });

    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-900 capitalize">
            {calendarCursor.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })}
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCalendarCursor(new Date(year, month - 1, 1))}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium hover:bg-slate-50"
            >
              ← Mese prec.
            </button>
            <button
              type="button"
              onClick={() => setCalendarCursor(new Date())}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium hover:bg-slate-50"
            >
              Oggi
            </button>
            <button
              type="button"
              onClick={() => setCalendarCursor(new Date(year, month + 1, 1))}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium hover:bg-slate-50"
            >
              Mese succ. →
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1.5 text-center text-xs font-semibold text-slate-500">
          {['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map((d) => (
            <div key={d} className="py-1">
              {d}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {cells.map((dt, idx) => {
            if (!dt) return <div key={`empty_${idx}`} className="min-h-[84px] bg-slate-50/50 rounded-xl" />;
            const iso = toLocalISO(dt);
            const dayTasks = tasksByDate.get(iso) || [];
            const isToday = iso === todayISO();
            return (
              <div
                key={iso}
                className={`min-h-[84px] rounded-xl border p-1.5 space-y-1 ${
                  isToday ? 'border-blue-500 bg-blue-50/30' : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className={`text-xs font-semibold ${isToday ? 'text-blue-600' : 'text-slate-700'}`}>
                    {dt.getDate()}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingTask({
                        ...createEmptyTask(currentUser.id, categories[0]?.id),
                        data_scadenza: iso,
                      })
                    }
                    className="text-[11px] text-slate-400 hover:text-blue-600"
                    title="Nuova attività in questa data"
                  >
                    +
                  </button>
                </div>
                {dayTasks.slice(0, 3).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setEditingTask({ ...t })}
                    className="block w-full text-left text-[11px] truncate px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 hover:bg-blue-100"
                  >
                    {t.titolo}
                  </button>
                ))}
                {dayTasks.length > 3 && (
                  <div className="text-[10px] text-slate-500 px-1">+{dayTasks.length - 3} altre</div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ============================================================================
  // VISTA IMPOSTAZIONI
  // ============================================================================
  function renderSettingsView() {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Connessione Server & Backup */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">Server API & Sincronizzazione</h2>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600">URL Backend Render / Neon</label>
            <div className="flex gap-2">
              <input
                type="url"
                value={apiUrl}
                onChange={(e) => updateApiUrl(e.target.value)}
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={syncFromCloud}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                Sincronizza ora
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2">
            <label className="flex items-center justify-between text-xs font-semibold text-slate-700">
              <span>Pulizia automatica foto/video dopo chiusura (giorni)</span>
              <input
                type="checkbox"
                checked={Boolean(mediaCleanup.enabled)}
                onChange={(e) => setMediaCleanup({ ...mediaCleanup, enabled: e.target.checked })}
              />
            </label>
            <input
              type="number"
              min={1}
              max={365}
              value={mediaCleanup.daysAfterCompletion || 15}
              onChange={(e) =>
                setMediaCleanup({ ...mediaCleanup, daysAfterCompletion: Number(e.target.value) || 15 })
              }
              className="w-28 rounded-xl border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>

          <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleExportJSON}
              className="px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
            >
              Esporta Backup JSON
            </button>
            <label className="px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
              Importa Backup JSON
              <input type="file" accept="application/json" onChange={handleImportJSON} className="hidden" />
            </label>
          </div>
        </div>

        {/* Profili Famiglia */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">Profili Famiglia</h2>
          <div className="space-y-2">
            {users.map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 text-sm"
              >
                <div className="flex items-center gap-2.5">
                  <span className="w-3.5 h-3.5 rounded-full" style={{ backgroundColor: u.colore || '#2563EB' }} />
                  <span className="font-semibold text-slate-900">{u.nome}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{u.ruolo}</span>
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddUser} className="space-y-2.5 border-t border-slate-100 pt-3">
            <p className="text-xs font-semibold text-slate-700">Nuovo profilo</p>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="Nome"
                value={newUserForm.nome}
                onChange={(e) => setNewUserForm({ ...newUserForm, nome: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                value={newUserForm.ruolo}
                onChange={(e) => setNewUserForm({ ...newUserForm, ruolo: e.target.value })}
                className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                {RUOLI.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-2">
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                placeholder="PIN 4 cifre"
                value={newUserForm.pin}
                onChange={(e) =>
                  setNewUserForm({ ...newUserForm, pin: e.target.value.replace(/\D/g, '') })
                }
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm tracking-widest"
              />
              <input
                type="color"
                value={newUserForm.colore}
                onChange={(e) => setNewUserForm({ ...newUserForm, colore: e.target.value })}
                className="w-12 h-[38px] rounded-xl border border-slate-300 p-1 cursor-pointer"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                Aggiungi
              </button>
            </div>
          </form>
        </div>

        {/* Gruppi */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">Gruppi & Membri</h2>
          <div className="space-y-3">
            {groups.map((grp) => (
              <div key={grp.id} className="p-3 rounded-xl border border-slate-200 space-y-2">
                <div className="font-semibold text-sm text-slate-900">{grp.nome}</div>
                <div className="flex flex-wrap gap-2">
                  {users.map((u) => {
                    const checked = (grp.membri_ids || []).includes(u.id);
                    return (
                      <label
                        key={u.id}
                        className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border cursor-pointer ${
                          checked ? 'bg-blue-50 border-blue-300 text-blue-800 font-medium' : 'border-slate-200 text-slate-600'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleGroupMember(grp.id, u.id)}
                          className="hidden"
                        />
                        <span>{u.nome}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddGroup} className="flex gap-2">
            <input
              type="text"
              placeholder="Nome nuovo gruppo..."
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
            >
              Crea gruppo
            </button>
          </form>
        </div>

        {/* Tipologie / Categorie */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4 shadow-sm">
          <h2 className="text-base font-bold text-slate-900">Tipologie</h2>
          <div className="flex flex-wrap gap-2">
            {categories.map((cat) => (
              <span
                key={cat.id}
                className="text-xs font-medium px-3 py-1 rounded-full text-white"
                style={{ backgroundColor: cat.colore || '#10B981' }}
              >
                {cat.nome}
              </span>
            ))}
          </div>

          <form onSubmit={handleAddCategory} className="flex gap-2">
            <input
              type="text"
              placeholder="Nuova tipologia..."
              value={newCategoryForm.nome}
              onChange={(e) => setNewCategoryForm({ ...newCategoryForm, nome: e.target.value })}
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="color"
              value={newCategoryForm.colore}
              onChange={(e) => setNewCategoryForm({ ...newCategoryForm, colore: e.target.value })}
              className="w-12 h-[38px] rounded-xl border border-slate-300 p-1 cursor-pointer"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
            >
              Aggiungi
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ============================================================================
  // LAYOUT PRINCIPALE APPLICAZIONE
  // ============================================================================
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-12 overflow-x-hidden"">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white font-bold flex items-center justify-center shadow-sm">
              ✓
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-base text-slate-900">Family ToDo</span>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    syncStatus === 'synced'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : syncStatus === 'syncing'
                        ? 'bg-blue-50 text-blue-700 border border-blue-200'
                        : 'bg-amber-50 text-amber-800 border border-amber-200'
                  }`}
                >
                  {syncStatus === 'synced'
                    ? 'Sincronizzato'
                    : syncStatus === 'syncing'
                      ? 'Sync...'
                      : 'Offline / Locale'}
                </span>
              </div>
              <div className="text-xs text-slate-500">
                Profilo: <strong className="text-slate-700">{currentUser.nome}</strong> ({currentUser.ruolo})
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isLocalOnlySession && (
              <button
                type="button"
                onClick={handleSwitchProfile}
                className="px-3 py-1.5 rounded-xl bg-amber-100 text-amber-900 text-xs font-semibold hover:bg-amber-200"
              >
                Collega al Cloud
              </button>
            )}
            <button
              type="button"
              onClick={handleSwitchProfile}
              className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cambia profilo
            </button>
            <button
              type="button"
              onClick={() => setEditingTask(createEmptyTask(currentUser.id, categories[0]?.id))}
              className="px-3.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-sm"
            >
              + Nuova
            </button>
          </div>
        </div>

        {/* Navigazione schede */}
        <nav className="max-w-6xl mx-auto px-4 flex gap-1 overflow-x-auto border-t border-slate-100">
          {[
            { id: 'dashboard', label: 'Dashboard' },
            { id: 'pianificazione', label: 'Pianificazione' },
            { id: 'calendario', label: 'Calendario' },
            { id: 'cestino', label: `Cestino (${kpi.cestino})` },
            { id: 'impostazioni', label: 'Impostazioni' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition ${
                activeTab === tab.id
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Contenuto principale */}
      <main className="max-w-6xl mx-auto px-4 pt-5 space-y-4">
        {toast && (
          <div
            className={`rounded-xl px-4 py-2.5 text-xs font-medium shadow-sm ${
              toast.type === 'error'
                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                : toast.type === 'warning'
                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                  : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
            }`}
          >
            {toast.message}
          </div>
        )}

        {activeTab === 'calendario' ? (
          renderCalendarView()
        ) : activeTab === 'impostazioni' ? (
          renderSettingsView()
        ) : (
          <>
            {/* KPI */}
            <div className="grid grid-cols-3 gap-3">
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
                <div className="text-xs font-medium text-slate-500">Scadute</div>
                <div className="text-2xl font-bold text-rose-600 mt-0.5">{kpi.scadute}</div>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
                <div className="text-xs font-medium text-slate-500">Oggi</div>
                <div className="text-2xl font-bold text-blue-600 mt-0.5">{kpi.oggi}</div>
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
                <div className="text-xs font-medium text-slate-500">Mie attive</div>
                <div className="text-2xl font-bold text-slate-900 mt-0.5">{kpi.mie}</div>
              </div>
            </div>

            {/* Inserimento rapido */}
            {activeTab !== 'cestino' && (
              <form
                onSubmit={handleQuickAdd}
                className="bg-white rounded-2xl border border-slate-200 p-3 shadow-sm flex items-center gap-2"
              >
                <input
                  type="text"
                  value={quickTitle}
                  onChange={(e) => setQuickTitle(e.target.value)}
                  placeholder="Inserimento rapido (es. Comprare latte #spesa @Giulia)..."
                  className="flex-1 rounded-xl border border-slate-200 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() =>
                    startVoiceDictation((txt) =>
                      setQuickTitle((prev) => (prev ? `${prev} ${txt}` : txt))
                    )
                  }
                  title="Dettatura vocale"
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-sm"
                >
                  🎤
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
                >
                  Aggiungi
                </button>
              </form>
            )}

            {/* Barra filtri */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3 shadow-sm flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cerca titolo, note, #tag..."
                className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs min-w-[180px] flex-1"
              />

              {activeTab !== 'cestino' && (
                <>
                  <select
                    value={filterStato}
                    onChange={(e) => setFilterStato(e.target.value)}
                    className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs bg-white"
                  >
                    <option value="ATTIVE">Stato: Attive</option>
                    <option value="TUTTE">Stato: Tutte</option>
                    {STATI.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>

                  <select
                    value={filterGruppo}
                    onChange={(e) => setFilterGruppo(e.target.value)}
                    className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs bg-white"
                  >
                    <option value="TUTTI">Tutti i gruppi</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.nome}
                      </option>
                    ))}
                  </select>

                  <select
                    value={filterTipologia}
                    onChange={(e) => setFilterTipologia(e.target.value)}
                    className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs bg-white"
                  >
                    <option value="TUTTE">Tutte le tipologie</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nome}
                      </option>
                    ))}
                  </select>

                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                    className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs bg-white"
                  >
                    <option value="scadenza">Ordina: Scadenza</option>
                    <option value="priorita">Ordina: Priorità</option>
                    <option value="titolo">Ordina: Titolo</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => setFilterSoloMie((v) => !v)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium border ${
                      filterSoloMie
                        ? 'bg-blue-50 border-blue-300 text-blue-700'
                        : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    Solo mie
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setCompactView((v) => !v)}
                className="px-3 py-1.5 rounded-xl text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                {compactView ? 'Estesa' : 'Compatta'}
              </button>
            </div>

            {/* Lista attività */}
            {visibleTasks.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500 shadow-sm">
                Nessuna attività trovata con i filtri selezionati.
              </div>
            ) : (
              <div className="space-y-2.5">{visibleTasks.map((t) => renderTaskCard(t))}</div>
            )}
          </>
        )}
      </main>

      {/* Modale Creazione / Modifica Attività */}
      {editingTask && (
        <div className="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-xl p-5 space-y-4 shadow-xl my-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                {tasks.some((t) => t.id === editingTask.id) ? 'Modifica attività' : 'Nuova attività'}
              </h2>
              <button
                type="button"
                onClick={() => setEditingTask(null)}
                className="text-slate-400 hover:text-slate-700 text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Titolo</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={editingTask.titolo}
                    onChange={(e) => setEditingTask({ ...editingTask, titolo: e.target.value })}
                    placeholder="Titolo attività..."
                    className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      startVoiceDictation((txt) =>
                        setEditingTask((prev) => ({
                          ...prev,
                          titolo: prev.titolo ? `${prev.titolo} ${txt}` : txt,
                        }))
                      )
                    }
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm"
                  >
                    🎤
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Note</label>
                <textarea
                  rows={2}
                  value={editingTask.note || ''}
                  onChange={(e) => setEditingTask({ ...editingTask, note: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Stato</label>
                  <select
                    value={editingTask.stato}
                    onChange={(e) => setEditingTask({ ...editingTask, stato: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    {STATI.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Priorità</label>
                  <select
                    value={editingTask.priorita}
                    onChange={(e) => setEditingTask({ ...editingTask, priorita: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    {PRIORITA.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Visibilità</label>
                  <select
                    value={editingTask.visibilita || 'Pubblica'}
                    onChange={(e) => setEditingTask({ ...editingTask, visibilita: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    <option value="Pubblica">Pubblica</option>
                    <option value="Privata">Privata</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Scadenza</label>
                  <input
                    type="date"
                    value={editingTask.data_scadenza || ''}
                    onChange={(e) => setEditingTask({ ...editingTask, data_scadenza: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Gruppo</label>
                  <select
                    value={editingTask.gruppo_id || 'grp_family'}
                    onChange={(e) => setEditingTask({ ...editingTask, gruppo_id: e.target.value })}
                    disabled={editingTask.visibilita === 'Privata'}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm disabled:bg-slate-100"
                  >
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.nome}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Tipologia</label>
                  <select
                    value={editingTask.tipologia_id || ''}
                    onChange={(e) => setEditingTask({ ...editingTask, tipologia_id: e.target.value || null })}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nome}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Ricorrenza */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Ricorrenza</label>
                  <select
                    value={editingTask.ricorrenza?.tipo || 'nessuna'}
                    onChange={(e) =>
                      setEditingTask({
                        ...editingTask,
                        ricorrenza: { ...(editingTask.ricorrenza || { intervallo: 1 }), tipo: e.target.value },
                      })
                    }
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                  >
                    <option value="nessuna">Nessuna</option>
                    <option value="giornaliera">Giornaliera</option>
                    <option value="settimanale">Settimanale</option>
                    <option value="mensile">Mensile</option>
                    <option value="annuale">Annuale</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Intervallo</label>
                  <input
                    type="number"
                    min={1}
                    value={editingTask.ricorrenza?.intervallo || 1}
                    onChange={(e) =>
                      setEditingTask({
                        ...editingTask,
                        ricorrenza: {
                          ...(editingTask.ricorrenza || { tipo: 'nessuna' }),
                          intervallo: Math.max(1, Number(e.target.value) || 1),
                        },
                      })
                    }
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Sotto-attività */}
              <div className="space-y-2 border-t border-slate-100 pt-3">
                <label className="block text-xs font-semibold text-slate-700">Sotto-attività</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newSubtaskTitle}
                    onChange={(e) => setNewSubtaskTitle(e.target.value)}
                    placeholder="Aggiungi sotto-attività..."
                    className="flex-1 rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newSubtaskTitle.trim()) return;
                      const nextSubs = [
                        ...(editingTask.sottoattivita || []),
                        { id: `sub_${Date.now()}`, titolo: newSubtaskTitle.trim(), done: false },
                      ];
                      setEditingTask({ ...editingTask, sottoattivita: nextSubs });
                      setNewSubtaskTitle('');
                    }}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 text-white text-xs font-semibold"
                  >
                    +
                  </button>
                </div>
                {(editingTask.sottoattivita || []).map((s) => (
                  <div key={s.id} className="flex items-center justify-between text-xs py-1">
                    <span className={s.done ? 'line-through text-slate-400' : ''}>{s.titolo}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setEditingTask({
                          ...editingTask,
                          sottoattivita: (editingTask.sottoattivita || []).filter((item) => item.id !== s.id),
                        })
                      }
                      className="text-rose-600"
                    >
                      Rimuovi
                    </button>
                  </div>
                ))}
              </div>

              {/* Allegati */}
              <div className="flex items-center justify-between border-t border-slate-100 pt-3">
                <label className="text-xs font-semibold text-blue-600 cursor-pointer hover:underline">
                  + Allega foto / file
                  <input
                    type="file"
                    accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.txt"
                    onChange={(e) => handleFileAttachment(editingTask.id, e)}
                    className="hidden"
                  />
                </label>
                <span className="text-xs text-slate-400">
                  {attachments.filter((a) => a.task_id === editingTask.id).length} allegati
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEditingTask(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700"
              >
                Annulla
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!editingTask.titolo.trim()) {
                    showToast('Inserisci un titolo per l’attività', 'error');
                    return;
                  }
                  await persistTask(editingTask);
                  setEditingTask(null);
                  showToast('Attività salvata', 'success');
                }}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                Salva attività
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox immagini */}
      {lightboxMedia && (
        <div
          onClick={() => setLightboxMedia(null)}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
        >
          <div onClick={(e) => e.stopPropagation()} className="max-w-3xl w-full space-y-2">
            <div className="flex items-center justify-between text-white text-xs">
              <span>{lightboxMedia.nome_file}</span>
              <button type="button" onClick={() => setLightboxMedia(null)} className="px-2 py-1 rounded bg-white/10">
                Chiudi ✕
              </button>
            </div>
            <img
              src={lightboxMedia.data_url}
              alt={lightboxMedia.nome_file}
              className="w-full max-h-[80vh] object-contain rounded-xl bg-black"
            />
          </div>
        </div>
      )}
    </div>
  );
}