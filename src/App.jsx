import React, { useState, useEffect, useMemo, useRef } from 'react';

// ============================================================================
// CONFIGURAZIONE E COSTANTI
// ============================================================================
const RENDER_API_FALLBACK = 'https://todo-app-api-i7po.onrender.com';
const DEFAULT_API_URL = (import.meta?.env?.VITE_API_URL || RENDER_API_FALLBACK).trim();
const DB_NAME = 'todo_family_pwa_db';
const DB_VERSION = 1;
const SESSION_KEY = 'todo_family_session_v1';
const API_URL_KEY = 'todo_family_api_url_v1';

const STATI = ['Aperta', 'In corso', 'Posticipata', 'Completata', 'Annullata'];
const PRIORITA = ['Bassa', 'Media', 'Alta', 'Urgente'];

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
    try {
      localStorage.setItem('todo_family_fallback_v1', JSON.stringify(payload));
    } catch {
      // Ignora errori di quota storage
    }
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
    try {
      const raw = localStorage.getItem('todo_family_fallback_v1');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}

// ============================================================================
// UTILITY DATE, RICORRENZE E PULIZIA MEDIA
// ============================================================================
function todayISO() {
  return new Date().toISOString().slice(0, 10);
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

function formatDuration(sec = 0) {
  const s = Math.max(0, Number(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

// ============================================================================
// COMPONENTE PRINCIPALE
// ============================================================================
export default function App() {
  // --- Configurazione API & Sessione ---
  const [apiUrl, setApiUrl] = useState(() => {
    const envUrl = import.meta?.env?.VITE_API_URL?.trim();
    if (envUrl) {
      localStorage.setItem(API_URL_KEY, envUrl);
      return envUrl;
    }
    const saved = localStorage.getItem(API_URL_KEY)?.trim();
    return saved || DEFAULT_API_URL;
  });

  const [session, setSession] = useState(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      // Se avevamo una sessione puramente locale ma ora c'è un URL API remoto, forza il login cloud
      const activeApi =
        import.meta?.env?.VITE_API_URL?.trim() ||
        localStorage.getItem(API_URL_KEY)?.trim() ||
        DEFAULT_API_URL;
      if (parsed?.token === 'local-token' && activeApi) {
        localStorage.removeItem(SESSION_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });

  const [syncStatus, setSyncStatus] = useState('offline'); // 'synced' | 'syncing' | 'offline'

  // --- Stati Schermata Login (Codice Famiglia + Profilo + PIN) ---
  const [inviteCode, setInviteCode] = useState(() => session?.inviteCode || '');
  const [inviteVerified, setInviteVerified] = useState(() => Boolean(session?.inviteCode));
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
  const [activeTab, setActiveTab] = useState('dashboard'); // 'dashboard' | 'pianificazione' | 'calendario' | 'cestino' | 'impostazioni'
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStato, setFilterStato] = useState('ATTIVE');
  const [filterGruppo, setFilterGruppo] = useState('TUTTI');
  const [filterTipologia, setFilterTipologia] = useState('TUTTE');
  const [filterSoloMie, setFilterSoloMie] = useState(false);
  const [sortBy, setSortBy] = useState('scadenza');
  const [compactView, setCompactView] = useState(false);

  // Inserimento rapido & Modale attività
  const [quickTitle, setQuickTitle] = useState('');
  const [editingTask, setEditingTask] = useState(null);
  const [newSubtaskText, setNewSubtaskText] = useState('');
  const [newCommentText, setNewCommentText] = useState('');
  const [lightboxMedia, setLightboxMedia] = useState(null);
  const [toast, setToast] = useState(null);

  // Gestione utenti/gruppi/categorie in Impostazioni
  const [newUserForm, setNewUserForm] = useState({ nome: '', ruolo: 'Membro', pin: '', colore: '#0EA5E9' });
  const [newGroupName, setNewGroupName] = useState('');
  const [newCategoryForm, setNewCategoryForm] = useState({ nome: '', colore: '#8B5CF6' });

  // Focus Timer
  const [activeTimerTaskId, setActiveTimerTaskId] = useState(null);

  // Calendario
  const [calendarMode, setCalendarMode] = useState('month'); // 'month' | 'week'
  const [calendarCursor, setCalendarCursor] = useState(() => new Date());

  // Registrazione Audio
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  const currentUser = useMemo(
    () => users.find((u) => u.id === session?.user?.id) || session?.user || null,
    [users, session]
  );

  function showToast(message, type = 'info') {
    const id = Date.now();
    setToast({ message, type, id });
    setTimeout(() => {
      setToast((prev) => (prev && prev.id === id ? null : prev));
    }, 3500);
  }

  // ============================================================================
  // WRAPPER CHIAMATE API CON RINNOVO AUTOMATICO TOKEN JWT
  // ============================================================================
  async function apiFetch(path, options = {}) {
    const base = (apiUrl || '').trim().replace(/\/$/, '');
    if (!base) throw new Error('API_NOT_CONFIGURED');

    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (session?.token && session.token !== 'local-token') {
      headers.Authorization = `Bearer ${session.token}`;
    }

    const res = await fetch(`${base}${path}`, { ...options, headers });

    const refreshedToken = res.headers.get('X-Refreshed-Token');
    if (refreshedToken && session) {
      const updatedSession = { ...session, token: refreshedToken };
      setSession(updatedSession);
      localStorage.setItem(SESSION_KEY, JSON.stringify(updatedSession));
    }

    if (res.status === 401 && session?.token && session.token !== 'local-token') {
      const savedCode = session.inviteCode || '';
      setSession(null);
      localStorage.removeItem(SESSION_KEY);
      setInviteCode(savedCode);
      setInviteVerified(Boolean(savedCode));
      showToast('Sessione scaduta: reinserisci il PIN per continuare', 'warning');
      throw new Error('SESSION_EXPIRED');
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Errore HTTP ${res.status}`);
    return data;
  }

  // ============================================================================
  // CARICAMENTO INIZIALE (CACHE LOCALE + SINCRONIZZAZIONE NEON/POSTGRESQL)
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
    if (!session?.token) {
      setSyncStatus('offline');
      return;
    }
    syncFromCloud();
  }, [session?.token, apiUrl]);

  async function syncFromCloud() {
    if (!apiUrl) {
      setSyncStatus('offline');
      return;
    }
    setSyncStatus('syncing');
    try {
      const data = await apiFetch('/api/sync');
      if (data.users?.length) setUsers(data.users);
      if (data.groups?.length) setGroups(data.groups);
      if (data.categories?.length) setCategories(data.categories);
      if (Array.isArray(data.tasks)) setTasks(data.tasks);
      if (Array.isArray(data.attachments)) setAttachments(data.attachments);
      if (data.mediaCleanup) setMediaCleanup(data.mediaCleanup);
      setSyncStatus('synced');
      await saveLocalState({
        users: data.users || users,
        groups: data.groups || groups,
        categories: data.categories || categories,
        tasks: data.tasks || tasks,
        attachments: data.attachments || attachments,
        mediaCleanup: data.mediaCleanup || mediaCleanup,
      });
    } catch (err) {
      if (err.message !== 'SESSION_EXPIRED') {
        setSyncStatus('offline');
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
  // FLUSSO LOGIN (CODICE FAMIGLIA + SELEZIONE PROFILO + PIN 4 CIFRE)
  // ============================================================================
  async function handleVerifyInvite(e) {
    e?.preventDefault();
    if (!inviteCode.trim()) {
      showToast('Inserisci il Codice Famiglia', 'warning');
      return;
    }
    setAuthLoading(true);
    try {
      if (apiUrl) {
        const res = await apiFetch('/api/auth/profiles', {
          method: 'POST',
          body: JSON.stringify({ inviteCode: inviteCode.trim() }),
        });
        const profilesList = res.profiles || [];
        setLoginProfiles(profilesList);
        setNeedsInitialAdmin(Boolean(res.needsInitialAdmin));
        if (profilesList.length > 0) {
          setSelectedProfileId(profilesList[0].id);
        }
        setInviteVerified(true);
      } else {
        const activeProfiles = users.filter((u) => u.attivo !== false);
        setInviteVerified(true);
        setLoginProfiles(activeProfiles);
        setNeedsInitialAdmin(activeProfiles.length === 0);
        if (activeProfiles.length > 0) {
          setSelectedProfileId(activeProfiles[0].id);
        }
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
        const newSession = { token: 'local-token', user: adminUser, inviteCode: inviteCode.trim() };
        setSession(newSession);
        localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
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
        showToast(`Ciao ${res.user.nome}!`, 'success');
      } else {
        const found = users.find((u) => u.id === selectedProfileId);
        if (!found || (found.pinLocal && found.pinLocal !== pinInput)) {
          throw new Error('PIN errato');
        }
        const newSession = { token: 'local-token', user: found, inviteCode: inviteCode.trim() };
        setSession(newSession);
        localStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
        setPinInput('');
      }
    } catch (err) {
      showToast(err.message || 'Accesso non riuscito', 'error');
    } finally {
      setAuthLoading(false);
    }
  }

  function handleSwitchProfile() {
    const code = session?.inviteCode || inviteCode;
    setSession(null);
    localStorage.removeItem(SESSION_KEY);
    setPinInput('');
    if (code) {
      setInviteCode(code);
      setInviteVerified(true);
      const list = users.filter((u) => u.attivo !== false);
      setLoginProfiles(list);
      if (list.length > 0 && !selectedProfileId) {
        setSelectedProfileId(list[0].id);
      }
    }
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

    if (apiUrl && session?.token && session.token !== 'local-token') {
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
      id: `tsk_${Date.now()}`,
      titolo: cleanWords.join(' ') || quickTitle.trim(),
      note: '',
      stato: 'Aperta',
      priorita: 'Media',
      visibilita: 'Pubblica',
      gruppo_id: 'grp_family',
      tipologia_id: categories[0]?.id || null,
      creatore_id: currentUser.id,
      assegnatari_ids: mentionedIds.length ? mentionedIds : [currentUser.id],
      chiunque_gruppo: false,
      data_scadenza: todayISO(),
      ora_scadenza: '',
      alert_giorni: 0,
      durata_stimata_min: 0,
      tempo_impiegato_sec: 0,
      ricorrenza: { tipo: 'nessuna', intervallo: 1 },
      sottoattivita: [],
      tag: tags,
      commenti: [],
      completata_at: null,
      eliminata_at: null,
      created_at: new Date().toISOString(),
    };

    setQuickTitle('');
    await persistTask(newTask);
    showToast('Attività creata', 'success');
  }

  function openNewTaskModal() {
    if (!currentUser) return;
    setEditingTask({
      id: `tsk_${Date.now()}`,
      titolo: '',
      note: '',
      stato: 'Aperta',
      priorita: 'Media',
      visibilita: 'Pubblica',
      gruppo_id: groups[0]?.id || 'grp_family',
      tipologia_id: categories[0]?.id || null,
      creatore_id: currentUser.id,
      assegnatari_ids: [currentUser.id],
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
      _isNew: true,
    });
  }

  async function handleSaveModalTask(e) {
    e.preventDefault();
    if (!editingTask?.titolo?.trim()) {
      showToast('Inserisci un titolo per l’attività', 'error');
      return;
    }
    const { _isNew, ...cleanTask } = editingTask;
    await persistTask({
      ...cleanTask,
      titolo: cleanTask.titolo.trim(),
      completata_at:
        cleanTask.stato === 'Completata' && !cleanTask.completata_at
          ? new Date().toISOString()
          : cleanTask.completata_at,
    });
    setEditingTask(null);
    showToast(_isNew ? 'Attività creata' : 'Attività aggiornata', 'success');
  }

  async function handleCompleteTask(task) {
    const nowIso = new Date().toISOString();
    const updated = { ...task, stato: 'Completata', completata_at: nowIso };
    await persistTask(updated);

    if (task.ricorrenza && task.ricorrenza.tipo && task.ricorrenza.tipo !== 'nessuna') {
      const nextDate = computeNextRecurrenceDate(task.data_scadenza || todayISO(), task.ricorrenza);
      const nextOccurrence = {
        ...task,
        id: `tsk_${Date.now() + 1}`,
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
      id: `tsk_${Date.now()}`,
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

  function handlePermanentDelete(taskId) {
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    setAttachments((prev) => prev.filter((a) => a.task_id !== taskId));
    showToast('Eliminata definitivamente', 'info');
  }

  // ============================================================================
  // ALLEGATI IMMAGINI, DETTATURA VOCALE E REGISTRAZIONE AUDIO
  // ============================================================================
  async function handleImageUpload(e, taskId) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file);
      const newAtt = {
        id: `att_${Date.now()}`,
        task_id: taskId,
        tipo: 'image',
        nome_file: file.name.replace(/\.[^/.]+$/, '.jpg'),
        mime_type: compressed.mimeType,
        dimensione_byte: compressed.size,
        data_url: compressed.dataUrl,
        created_at: new Date().toISOString(),
      };
      setAttachments((prev) => [...prev, newAtt]);
      showToast('Foto allegata e compressa', 'success');
    } catch {
      showToast('Errore durante il caricamento immagine', 'error');
    }
    e.target.value = '';
  }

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
      showToast('Errore durante il riconoscimento vocale', 'error');
    };
    recognition.start();
    showToast('Parla ora...', 'info');
  }

  async function toggleAudioRecording(taskId) {
    if (isRecordingAudio) {
      mediaRecorderRef.current?.stop();
      setIsRecordingAudio(false);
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
      showToast('Registrazione audio avviata (clicca ancora per fermare)', 'info');
    } catch {
      showToast('Permesso microfono negato o non disponibile', 'error');
    }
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
  // GESTIONE IMPOSTAZIONI (API URL, MEMBRI, GRUPPI, CATEGORIE, BACKUP JSON)
  // ============================================================================
  function handleSaveApiUrl(e) {
    e.preventDefault();
    const cleaned = (apiUrl || '').trim().replace(/\/$/, '');
    setApiUrl(cleaned);
    localStorage.setItem(API_URL_KEY, cleaned);
    showToast(cleaned ? `URL API salvato: ${cleaned}` : 'Modalità locale attivata', 'success');
    if (cleaned && session?.token && session.token !== 'local-token') {
      syncFromCloud();
    }
  }

  function handleAddMember(e) {
    e.preventDefault();
    if (!newUserForm.nome.trim() || !/^\d{4}$/.test(newUserForm.pin)) {
      showToast('Inserisci nome e PIN di 4 cifre', 'error');
      return;
    }
    const created = {
      id: `usr_${Date.now()}`,
      nome: newUserForm.nome.trim(),
      ruolo: newUserForm.ruolo,
      colore: newUserForm.colore,
      pinLocal: newUserForm.pin,
      attivo: true,
    };
    setUsers((prev) => [...prev, created]);
    setGroups((prev) =>
      prev.map((g, idx) =>
        idx === 0 || (created.ruolo !== 'Ragazzo' && g.id === 'grp_adulti')
          ? { ...g, membri_ids: Array.from(new Set([...(g.membri_ids || []), created.id])) }
          : g
      )
    );
    setNewUserForm({ nome: '', ruolo: 'Membro', pin: '', colore: '#0EA5E9' });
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

  function toggleGroupMember(groupId, userId) {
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
    setNewCategoryForm({ nome: '', colore: '#8B5CF6' });
    showToast(`Tipologia "${cat.nome}" aggiunta`, 'success');
  }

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
    e.target.value = '';
  }

  // ============================================================================
  // CALENDARIO (MESE / SETTIMANA)
  // ============================================================================
  const calendarDays = useMemo(() => {
    const base = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth(), calendarCursor.getDate());
    if (calendarMode === 'week') {
      const dayOfWeek = (base.getDay() + 6) % 7; // 0 = Lun
      const monday = new Date(base);
      monday.setDate(base.getDate() - dayOfWeek);
      return Array.from({ length: 7 }, (_, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        return { date: d, iso: d.toISOString().slice(0, 10), inMonth: true };
      });
    }

    const firstOfMonth = new Date(base.getFullYear(), base.getMonth(), 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7;
    const gridStart = new Date(firstOfMonth);
    gridStart.setDate(firstOfMonth.getDate() - startOffset);

    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      return {
        date: d,
        iso: d.toISOString().slice(0, 10),
        inMonth: d.getMonth() === base.getMonth(),
      };
    });
  }, [calendarCursor, calendarMode]);

  // ============================================================================
  // SCHERMATA DI ACCESSO (CODICE FAMIGLIA + SELEZIONE PROFILO + PIN 4 CIFRE)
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
            {apiUrl && (
              <p className="text-[11px] text-slate-400 truncate">Server: {apiUrl}</p>
            )}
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
            <form onSubmit={handleInitialAdminSetup} className="space-y-4 pt-2 border-t border-slate-100">
              <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs text-blue-800">
                Spazio verificato. Configura il primo profilo <strong>Admin</strong> con un PIN a 4 cifre.
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Nome Admin</label>
                <input
                  type="text"
                  required
                  value={adminSetupForm.nome}
                  onChange={(e) => setAdminSetupForm({ ...adminSetupForm, nome: e.target.value })}
                  placeholder="Es. Luca"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">PIN (4 cifre)</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={adminSetupForm.pin}
                    onChange={(e) =>
                      setAdminSetupForm({ ...adminSetupForm, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })
                    }
                    placeholder="1234"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tracking-widest"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Colore</label>
                  <input
                    type="color"
                    value={adminSetupForm.colore}
                    onChange={(e) => setAdminSetupForm({ ...adminSetupForm, colore: e.target.value })}
                    className="w-full h-[38px] rounded-xl border border-slate-300 px-1 py-0.5 cursor-pointer"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={authLoading}
                className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                {authLoading ? 'Creazione...' : 'Crea Profilo Admin'}
              </button>
            </form>
          )}

          {inviteVerified && !needsInitialAdmin && (
            <form onSubmit={handleLoginPin} className="space-y-4 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Seleziona Profilo
                </label>
                <div className="grid grid-cols-2 gap-2 max-h-44 overflow-y-auto">
                  {loginProfiles.map((prof) => {
                    const active = selectedProfileId === prof.id;
                    return (
                      <button
                        type="button"
                        key={prof.id}
                        onClick={() => setSelectedProfileId(prof.id)}
                        className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition ${
                          active
                            ? 'border-blue-600 bg-blue-50 ring-2 ring-blue-200'
                            : 'border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                          style={{ backgroundColor: prof.colore || '#2563EB' }}
                        >
                          {prof.nome?.slice(0, 2).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-800 truncate">{prof.nome}</div>
                          <div className="text-[11px] text-slate-500">{prof.ruolo || 'Membro'}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">PIN (4 cifre)</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  required
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-center text-lg tracking-[0.5em] font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={authLoading}
                className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                {authLoading ? 'Accesso...' : 'Entra'}
              </button>
            </form>
          )}

          {toast && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
                toast.type === 'error'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : toast.type === 'warning'
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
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
  // INTERFACCIA PRINCIPALE GESTIONALE PWA
  // ============================================================================
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      {/* Topbar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold shadow-sm">
              ✓
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight">Family ToDo</h1>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                    syncStatus === 'synced'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : syncStatus === 'syncing'
                      ? 'bg-blue-50 text-blue-700 border-blue-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {syncStatus === 'synced'
                    ? 'Sincronizzato'
                    : syncStatus === 'syncing'
                    ? 'Sync...'
                    : 'Offline / Locale'}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Profilo: <strong className="text-slate-700">{currentUser.nome}</strong> ({currentUser.ruolo || 'Membro'})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {apiUrl && (
              <button
                type="button"
                onClick={syncFromCloud}
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                title="Sincronizza ora con il server"
              >
                ↻ Sync
              </button>
            )}
            <button
              type="button"
              onClick={handleSwitchProfile}
              className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cambia profilo
            </button>
            <button
              type="button"
              onClick={openNewTaskModal}
              className="px-3.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 shadow-sm"
            >
              + Nuova
            </button>
          </div>
        </div>

        {/* Navigazione Schede */}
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

      {/* Toast notifiche */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm">
          <div
            className={`rounded-xl px-4 py-3 text-xs font-semibold shadow-lg border ${
              toast.type === 'error'
                ? 'bg-rose-600 text-white border-rose-700'
                : toast.type === 'warning'
                ? 'bg-amber-500 text-white border-amber-600'
                : 'bg-slate-900 text-white border-slate-800'
            }`}
          >
            {toast.message}
          </div>
        </div>
      )}

      <main className="max-w-6xl mx-auto px-4 pt-5 space-y-5">
        {/* ====================================================================
            SCHEDA 1: DASHBOARD
        ==================================================================== */}
        {activeTab === 'dashboard' && (
          <>
            {/* KPI */}
            <div className="grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => {
                  setFilterStato('ATTIVE');
                  setFilterSoloMie(false);
                }}
                className="bg-white rounded-2xl border border-slate-200 p-4 text-left hover:border-rose-300 transition"
              >
                <div className="text-xs font-medium text-slate-500">Scadute</div>
                <div className="text-2xl font-bold text-rose-600 mt-1">{kpi.scadute}</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFilterStato('ATTIVE');
                  setFilterSoloMie(false);
                }}
                className="bg-white rounded-2xl border border-slate-200 p-4 text-left hover:border-blue-300 transition"
              >
                <div className="text-xs font-medium text-slate-500">Oggi</div>
                <div className="text-2xl font-bold text-blue-600 mt-1">{kpi.oggi}</div>
              </button>
              <button
                type="button"
                onClick={() => setFilterSoloMie((prev) => !prev)}
                className={`rounded-2xl border p-4 text-left transition ${
                  filterSoloMie
                    ? 'bg-blue-50 border-blue-400'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="text-xs font-medium text-slate-500">Mie attive</div>
                <div className="text-2xl font-bold text-slate-900 mt-1">{kpi.mie}</div>
              </button>
            </div>

            {/* Inserimento Rapido + Dettatura */}
            <form
              onSubmit={handleQuickAdd}
              className="bg-white rounded-2xl border border-slate-200 p-3 flex items-center gap-2 shadow-xs"
            >
              <input
                type="text"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder="Inserimento rapido (es. Comprare latte #spesa @Giulia)..."
                className="flex-1 bg-transparent px-2.5 py-1.5 text-sm focus:outline-none"
              />
              <button
                type="button"
                onClick={() =>
                  startVoiceDictation((text) =>
                    setQuickTitle((prev) => (prev ? `${prev} ${text}` : text))
                  )
                }
                className="px-3 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-sm"
                title="Dettatura vocale"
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

            {/* Barra Filtri */}
            <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cerca titolo, note, #tag..."
                className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs flex-1 min-w-[170px]"
              />
              <select
                value={filterStato}
                onChange={(e) => setFilterStato(e.target.value)}
                className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="ATTIVE">Stato: Attive</option>
                <option value="TUTTE">Stato: Tutte</option>
                {STATI.map((st) => (
                  <option key={st} value={st}>
                    {st}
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
                onClick={() => setCompactView((v) => !v)}
                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold ${
                  compactView
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                Compatta
              </button>
            </div>

            {/* Lista Attività */}
            <div className="space-y-3">
              {visibleTasks.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
                  Nessuna attività trovata con i filtri attivi.
                </div>
              ) : (
                visibleTasks.map((task) => {
                  const grp = groups.find((g) => g.id === task.gruppo_id);
                  const cat = categories.find((c) => c.id === task.tipologia_id);
                  const creator = users.find((u) => u.id === task.creatore_id);
                  const taskAtts = attachments.filter((a) => a.task_id === task.id);
                  const isTimerRunning = activeTimerTaskId === task.id;
                  const isDone = task.stato === 'Completata';

                  return (
                    <div
                      key={task.id}
                      className={`bg-white rounded-2xl border border-slate-200 border-l-4 border-l-blue-600 transition ${
                        compactView ? 'p-3' : 'p-4'
                      } space-y-2.5`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={isDone}
                            onChange={() =>
                              isDone
                                ? persistTask({ ...task, stato: 'Aperta', completata_at: null })
                                : handleCompleteTask(task)
                            }
                            className="mt-1 w-4 h-4 rounded border-slate-300 text-blue-600 cursor-pointer"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`text-sm font-bold ${
                                  isDone ? 'line-through text-slate-400' : 'text-slate-900'
                                }`}
                              >
                                {task.titolo}
                              </span>
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                                  STATO_STYLES[task.stato] || STATO_STYLES.Aperta
                                }`}
                              >
                                {task.stato}
                              </span>
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                                  PRIORITA_STYLES[task.priorita] || PRIORITA_STYLES.Media
                                }`}
                              >
                                {task.priorita}
                              </span>
                              {task.visibilita === 'Privata' ? (
                                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                                  🔒 Privata
                                </span>
                              ) : (
                                grp && (
                                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                                    👥 {grp.nome}
                                  </span>
                                )
                              )}
                              {cat && (
                                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                                  {cat.nome}
                                </span>
                              )}
                              {task.data_scadenza && (
                                <span className="text-[11px] font-medium text-slate-600">
                                  📅 {task.data_scadenza}
                                  {task.ora_scadenza ? ` ${task.ora_scadenza}` : ''}
                                </span>
                              )}
                              {task.ricorrenza?.tipo && task.ricorrenza.tipo !== 'nessuna' && (
                                <span className="text-[11px] font-medium text-purple-700 bg-purple-50 px-2 py-0.5 rounded-full">
                                  🔁 {task.ricorrenza.tipo}
                                </span>
                              )}
                            </div>

                            {!compactView && task.note && (
                              <p className="text-xs text-slate-600 mt-1 whitespace-pre-line">
                                {task.note}
                              </p>
                            )}

                            {!compactView && (task.tag || []).length > 0 && (
                              <div className="flex flex-wrap gap-1.5 mt-1.5">
                                {task.tag.map((tg) => (
                                  <span
                                    key={tg}
                                    className="text-[11px] text-blue-600 bg-blue-50 px-2 py-0.5 rounded-md"
                                  >
                                    #{tg}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Sotto-attività */}
                      {!compactView && (task.sottoattivita || []).length > 0 && (
                        <div className="pl-7 space-y-1">
                          {task.sottoattivita.map((sub) => (
                            <label
                              key={sub.id}
                              className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(sub.done)}
                                onChange={() => handleToggleSubtask(task, sub.id)}
                                className="rounded border-slate-300"
                              />
                              <span className={sub.done ? 'line-through text-slate-400' : ''}>
                                {sub.titolo}
                              </span>
                            </label>
                          ))}
                        </div>
                      )}

                      {/* Allegati immagine & audio */}
                      {!compactView && taskAtts.length > 0 && (
                        <div className="pl-7 flex flex-wrap gap-2 pt-1">
                          {taskAtts.map((att) =>
                            att.tipo === 'image' ? (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() => setLightboxMedia(att)}
                                className="group relative rounded-xl overflow-hidden border border-slate-200 w-16 h-16"
                              >
                                <img
                                  src={att.data_url}
                                  alt={att.nome_file}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            ) : (
                              <div
                                key={att.id}
                                className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5"
                              >
                                <span className="text-[11px] font-medium text-slate-700">
                                  {att.nome_file}
                                </span>
                                <audio controls src={att.data_url} className="h-7 max-w-[180px]" />
                              </div>
                            )
                          )}
                        </div>
                      )}

                      {/* Footer Azioni */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs text-slate-500">
                        <div>
                          Da: <strong className="text-slate-700">{creator?.nome || 'Membro'}</strong>
                          {(task.tempo_impiegato_sec || 0) > 0 && (
                            <span className="ml-2 font-mono text-[11px] text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md">
                              ⏱ {formatDuration(task.tempo_impiegato_sec)}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setActiveTimerTaskId((cur) => (cur === task.id ? null : task.id))
                            }
                            className={`px-2.5 py-1 rounded-lg border text-xs font-medium ${
                              isTimerRunning
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {isTimerRunning ? '⏸ Pausa' : '▶ Timer'}
                          </button>

                          <button
                            type="button"
                            onClick={() => toggleAudioRecording(task.id)}
                            className={`px-2.5 py-1 rounded-lg border text-xs font-medium ${
                              isRecordingAudio
                                ? 'bg-rose-50 text-rose-700 border-rose-300'
                                : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            🎤 Audio
                          </button>

                          <label className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">
                            📷 Foto
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              onChange={(e) => handleImageUpload(e, task.id)}
                              className="hidden"
                            />
                          </label>

                          <button
                            type="button"
                            onClick={() => handleDuplicateTask(task)}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Duplica
                          </button>

                          <button
                            type="button"
                            onClick={() => setEditingTask({ ...task })}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Modifica
                          </button>

                          <button
                            type="button"
                            onClick={() => handleMoveToTrash(task)}
                            className="px-2 py-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Sposta nel cestino"
                          >
                            🗑
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}

        {/* ====================================================================
            SCHEDA 2: PIANIFICAZIONE
        ==================================================================== */}
        {activeTab === 'pianificazione' && (
          <div className="grid md:grid-cols-3 gap-4">
            {[
              {
                title: 'Scadute / In ritardo',
                items: visibleTasks.filter((t) => t.data_scadenza && t.data_scadenza < todayISO()),
              },
              {
                title: 'In programma oggi',
                items: visibleTasks.filter((t) => t.data_scadenza === todayISO()),
              },
              {
                title: 'Prossime / Senza data',
                items: visibleTasks.filter(
                  (t) => !t.data_scadenza || t.data_scadenza > todayISO()
                ),
              },
            ].map((col) => (
              <div
                key={col.title}
                className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-800">{col.title}</h2>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                    {col.items.length}
                  </span>
                </div>
                <div className="space-y-2">
                  {col.items.length === 0 ? (
                    <p className="text-xs text-slate-400">Nessuna attività</p>
                  ) : (
                    col.items.map((item) => (
                      <div
                        key={item.id}
                        onClick={() => setEditingTask({ ...item })}
                        className="p-3 rounded-xl border border-slate-200 hover:border-blue-300 cursor-pointer bg-slate-50/50"
                      >
                        <div className="text-xs font-bold text-slate-800">{item.titolo}</div>
                        <div className="flex items-center justify-between mt-1 text-[11px] text-slate-500">
                          <span>{item.data_scadenza || 'Senza data'}</span>
                          <span>{item.priorita}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ====================================================================
            SCHEDA 3: CALENDARIO
        ==================================================================== */}
        {activeTab === 'calendario' && (
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setCalendarCursor((d) =>
                      calendarMode === 'month'
                        ? new Date(d.getFullYear(), d.getMonth() - 1, 1)
                        : new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7)
                    )
                  }
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold hover:bg-slate-50"
                >
                  ← Precedente
                </button>
                <h2 className="text-sm font-bold text-slate-800 px-2">
                  {calendarCursor.toLocaleDateString('it-IT', {
                    month: 'long',
                    year: 'numeric',
                  })}
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    setCalendarCursor((d) =>
                      calendarMode === 'month'
                        ? new Date(d.getFullYear(), d.getMonth() + 1, 1)
                        : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7)
                    )
                  }
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold hover:bg-slate-50"
                >
                  Successivo →
                </button>
              </div>

              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setCalendarMode('month')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                    calendarMode === 'month'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  Mese
                </button>
                <button
                  type="button"
                  onClick={() => setCalendarMode('week')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                    calendarMode === 'week'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'border-slate-200 text-slate-700'
                  }`}
                >
                  Settimana
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold text-slate-500">
              {['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map((day) => (
                <div key={day} className="py-1">
                  {day}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {calendarDays.map(({ iso, inMonth }) => {
                const dayTasks = tasks.filter(
                  (t) => canUserViewTask(t) && !t.eliminata_at && t.data_scadenza === iso
                );
                const isToday = iso === todayISO();
                return (
                  <div
                    key={iso}
                    className={`min-h-[86px] rounded-xl border p-1.5 text-left ${
                      isToday
                        ? 'border-blue-500 bg-blue-50/40'
                        : inMonth
                        ? 'border-slate-200 bg-white'
                        : 'border-slate-100 bg-slate-50/70 opacity-60'
                    }`}
                  >
                    <div className="text-[11px] font-semibold text-slate-700 mb-1">
                      {iso.slice(8, 10)}
                    </div>
                    <div className="space-y-1">
                      {dayTasks.map((dt) => (
                        <button
                          key={dt.id}
                          type="button"
                          onClick={() => setEditingTask({ ...dt })}
                          className="w-full text-left truncate text-[10px] font-medium px-1.5 py-0.5 rounded bg-blue-100 text-blue-900 hover:bg-blue-200"
                        >
                          {dt.ora_scadenza ? `${dt.ora_scadenza} ` : ''}
                          {dt.titolo}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ====================================================================
            SCHEDA 4: CESTINO
        ==================================================================== */}
        {activeTab === 'cestino' && (
          <div className="space-y-3">
            {visibleTasks.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
                Il cestino è vuoto.
              </div>
            ) : (
              visibleTasks.map((task) => (
                <div
                  key={task.id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-sm font-bold text-slate-800">{task.titolo}</div>
                    <div className="text-xs text-slate-500">
                      Eliminata il {new Date(task.eliminata_at).toLocaleString('it-IT')}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleRestoreFromTrash(task)}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                    >
                      Ripristina
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePermanentDelete(task.id)}
                      className="px-3 py-1.5 rounded-xl border border-rose-200 text-rose-600 text-xs font-semibold hover:bg-rose-50"
                    >
                      Elimina per sempre
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* ====================================================================
            SCHEDA 5: IMPOSTAZIONI
        ==================================================================== */}
        {activeTab === 'impostazioni' && (
          <div className="grid md:grid-cols-2 gap-4">
            {/* Connessione Backend & Pulizia Media */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
              <h2 className="text-sm font-bold text-slate-900">Sincronizzazione Cloud & Media</h2>
              <form onSubmit={handleSaveApiUrl} className="space-y-2">
                <label className="block text-xs font-semibold text-slate-600">
                  URL Backend API (Render / Node)
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={apiUrl}
                    onChange={(e) => setApiUrl(e.target.value)}
                    placeholder="https://todo-app-api-i7po.onrender.com"
                    className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
                  >
                    Salva
                  </button>
                </div>
              </form>

              <div className="pt-2 border-t border-slate-100 space-y-2">
                <label className="flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span>