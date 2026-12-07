import React, { useState, useEffect, useMemo, useRef } from 'react';

// ============================================================================
// CONFIGURAZIONE E COSTANTI
// ============================================================================
const DEFAULT_API_URL = import.meta?.env?.VITE_API_URL || '';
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
// UTILITY DATE, RICORRENZE E PULIZIA MEDIA
// ============================================================================
function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysISO(dateStr, days) {
  const base = dateStr ? new Date(`${dateStr}T12:00:00`) : new Date();
  base.setDate(base.getDate() + days);
  return base.toISOString().slice(0, 10);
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

// ============================================================================
// COMPONENTE PRINCIPALE
// ============================================================================
export default function App() {
  // --- Configurazione API & Sessione ---
  const [apiUrl, setApiUrl] = useState(() => localStorage.getItem(API_URL_KEY) || DEFAULT_API_URL);
  const [session, setSession] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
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
  const [lightboxMedia, setLightboxMedia] = useState(null);
  const [toast, setToast] = useState(null);

  // Focus Timer
  const [activeTimerTaskId, setActiveTimerTaskId] = useState(null);

  // Calendario
  const [calendarMode, setCalendarMode] = useState('month'); // 'month' | 'week'
  const [calendarCursor, setCalendarCursor] = useState(() => new Date());

  // Registrazione Audio & Dettatura
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  const currentUser = useMemo(
    () => users.find((u) => u.id === session?.user?.id) || session?.user || null,
    [users, session]
  );

  function showToast(message, type = 'info') {
    setToast({ message, type, id: Date.now() });
    setTimeout(() => {
      setToast((prev) => (prev && Date.now() - prev.id >= 3400 ? null : prev));
    }, 3500);
  }

  // ============================================================================
  // WRAPPER CHIAMATE API CON RINNOVO AUTOMATICO TOKEN JWT
  // ============================================================================
  async function apiFetch(path, options = {}) {
    const base = (apiUrl || '').replace(/\/$/, '');
    if (!base) throw new Error('API_NOT_CONFIGURED');

    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (session?.token) {
      headers.Authorization = `Bearer ${session.token}`;
    }

    const res = await fetch(`${base}${path}`, { ...options, headers });

    // Intercetta il token rinnovato silenziosamente dal server (prima della scadenza dei 60gg)
    const refreshedToken = res.headers.get('X-Refreshed-Token');
    if (refreshedToken && session) {
      const updatedSession = { ...session, token: refreshedToken };
      setSession(updatedSession);
      localStorage.setItem(SESSION_KEY, JSON.stringify(updatedSession));
    }

    if (res.status === 401 && session?.token) {
      // Sessione scaduta dopo 60 giorni di inattività: richiede nuovamente il PIN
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
    if (!session?.token) return;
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
      setUsers(data.users || []);
      setGroups(data.groups || []);
      setCategories(data.categories || []);
      setTasks(data.tasks || []);
      setAttachments(data.attachments || []);
      if (data.mediaCleanup) setMediaCleanup(data.mediaCleanup);
      setSyncStatus('synced');
      await saveLocalState(data);
    } catch (err) {
      if (err.message !== 'SESSION_EXPIRED') {
        setSyncStatus('offline');
      }
    }
  }

  // Salvataggio locale automatico ad ogni variazione
  useEffect(() => {
    if (!session) return;
    saveLocalState({ users, groups, categories, tasks, attachments, mediaCleanup });
  }, [users, groups, categories, tasks, attachments, mediaCleanup, session]);

  // Pulizia automatica locale foto/video scaduti dopo N giorni dalla chiusura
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

  // Focus Timer attivo (tick ogni secondo)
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
    if (!inviteCode.trim()) return;
    setAuthLoading(true);
    try {
      if (apiUrl) {
        const res = await apiFetch('/api/auth/profiles', {
          method: 'POST',
          body: JSON.stringify({ inviteCode: inviteCode.trim() }),
        });
        setLoginProfiles(res.profiles || []);
        setNeedsInitialAdmin(Boolean(res.needsInitialAdmin));
        if (res.profiles?.length === 1) setSelectedProfileId(res.profiles[0].id);
        setInviteVerified(true);
      } else {
        // Modalità locale senza server configurato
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
      setLoginProfiles(users.filter((u) => u.attivo !== false));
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

    if (apiUrl && session?.token) {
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

    // Parsing rapido: #tag e @nome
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

  async function handleCompleteTask(task) {
    const nowIso = new Date().toISOString();
    const updated = { ...task, stato: 'Completata', completata_at: nowIso };
    await persistTask(updated);

    // Se è ricorrente, genera automaticamente la nuova occorrenza aperta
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

    // Se tutte le sotto-attività sono spuntate e l'attività non è ancora chiusa, chiedi conferma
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
    persistTask({ ...task, eliminata_at: new Date().toISOString() });
    showToast('Spostata nel cestino', 'info');
  }

  function handleRestoreFromTrash(task) {
    persistTask({ ...task, eliminata_at: null });
    showToast('Attività ripristinata', 'success');
  }

  // ============================================================================
  // DETTATURA VOCALE E REGISTRAZIONE AUDIO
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
      showToast('Registrazione audio avviata...', 'info');
    } catch {
      showToast('Permesso microfono negato o non disponibile', 'error');
    }
  }

  // ============================================================================
  // FILTRI, KPI E ORDINAMENTO ATTIVITÀ VISIBILI
  // ============================================================================
  const visibleTasks = useMemo(() => {
    const today = todayISO();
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
    const active = tasks.filter((t) => canUserViewTask(t) && !t.eliminata_at && t.stato !== 'Completata' && t.stato !== 'Annullata');
    return {
      scadute: active.filter((t) => t.data_scadenza && t.data_scadenza < today).length,
      oggi: active.filter((t) => t.data_scadenza === today).length,
      mie: active.filter((t) => (t.assegnatari_ids || []).includes(currentUser?.id)).length,
      cestino: tasks.filter((t) => canUserViewTask(t) && Boolean(t.eliminata_at)).length,
    };
  }, [tasks, currentUser, groups]);

  // ============================================================================
  // BACKUP JSON EXPORT / IMPORT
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
          </div>

          {/* Step 1: Codice Famiglia */}
          <form onSubmit={handleVerifyInvite} className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Codice Famiglia / Spazio
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="Es. CASA-2026"
                className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={authLoading}
                className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-50"
              >
                Verifica
              </button>
            </div>
          </form>

          {/* Step 2A: Setup Primo Admin se DB vuoto */}
          {inviteVerified && needsInitialAdmin && (
            <form onSubmit={handleInitialAdminSetup} className="space-y-4 pt-2 border-t border-slate-100">
              <div className="p-3 rounded-xl bg-blue-50 text-blue-800 text-xs">
                Nessun profilo presente: crea il primo profilo <strong>Amministratore</strong>.
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Tuo Nome</label>
                <input
                  type="text"
                  required
                  value={adminSetupForm.nome}
                  onChange={(e) => setAdminSetupForm({ ...adminSetupForm, nome: e.target.value })}
                  placeholder="Es. Marco"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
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
                      setAdminSetupForm({ ...adminSetupForm, pin: e.target.value.replace(/\D/g, '') })
                    }
                    placeholder="••••"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-center tracking-widest font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Colore Profilo</label>
                  <input
                    type="color"
                    value={adminSetupForm.colore}
                    onChange={(e) => setAdminSetupForm({ ...adminSetupForm, colore: e.target.value })}
                    className="w-full h-10 rounded-xl border border-slate-300 cursor-pointer"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={authLoading}
                className="w-full py-3 rounded-xl bg-blue-600 text-white font-semibold text-sm hover:bg-blue-700 shadow"
              >
                Crea Admin ed Entra
              </button>
            </form>
          )}

          {/* Step 2B: Selezione Profilo + PIN 4 cifre */}
          {inviteVerified && !needsInitialAdmin && (
            <form onSubmit={handleLoginPin} className="space-y-4 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Chi sei?
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  {loginProfiles.map((p) => {
                    const selected = selectedProfileId === p.id;
                    return (
                      <button
                        type="button"
                        key={p.id}
                        onClick={() => setSelectedProfileId(p.id)}
                        className={`flex items-center gap-2.5 p-3 rounded-xl border text-left transition ${
                          selected
                            ? 'border-blue-600 bg-blue-50/70 ring-2 ring-blue-500/30'
                            : 'border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className="w-4 h-4 rounded-full shrink-0"
                          style={{ backgroundColor: p.colore || '#3B82F6' }}
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 truncate">{p.nome}</div>
                          <div className="text-[11px] text-slate-500">{p.ruolo}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {selectedProfileId && (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    PIN a 4 cifre
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    autoFocus
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••"
                    className="w-full rounded-xl border border-slate-300 px-4 py-3 text-center text-xl tracking-[0.6em] font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authLoading || !selectedProfileId || pinInput.length !== 4}
                className="w-full py-3 rounded-xl bg-blue-600 text-white font-semibold text-sm hover:bg-blue-700 disabled:opacity-40 shadow"
              >
                Entra (Sessione 60 giorni)
              </button>
            </form>
          )}

          {/* Configurazione rapida URL Backend Render */}
          <details className="text-xs text-slate-500 pt-2 border-t border-slate-100">
            <summary className="cursor-pointer font-medium hover:text-slate-700">
              Configurazione Server API (Render / Neon)
            </summary>
            <div className="mt-2 space-y-2">
              <input
                type="url"
                value={apiUrl}
                onChange={(e) => {
                  setApiUrl(e.target.value);
                  localStorage.setItem(API_URL_KEY, e.target.value);
                }}
                placeholder="https://tuo-backend.onrender.com (vuoto = solo locale)"
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>
          </details>
        </div>

        {toast && (
          <div className="fixed bottom-4 right-4 bg-slate-900 text-white text-sm px-4 py-2.5 rounded-xl shadow-lg">
            {toast.message}
          </div>
        )}
      </div>
    );
  }

  // ============================================================================
  // INTERFACCIA PRINCIPALE DELL'APPLICAZIONE
  // ============================================================================
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-20 md:pb-6">
      {/* HEADER SUPERIORE */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200 px-4 py-3">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span
              className="w-3.5 h-8 rounded-full"
              style={{ backgroundColor: currentUser.colore || '#2563EB' }}
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-base sm:text-lg text-slate-900">Family ToDo</h1>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                    syncStatus === 'synced'
                      ? 'bg-emerald-50 text-emerald-700'
                      : syncStatus === 'syncing'
                      ? 'bg-blue-50 text-blue-700'
                      : 'bg-amber-50 text-amber-700'
                  }`}
                >
                  {syncStatus === 'synced'
                    ? 'Cloud OK'
                    : syncStatus === 'syncing'
                    ? 'Sync...'
                    : 'Offline / Locale'}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Profilo: <strong>{currentUser.nome}</strong> ({currentUser.ruolo})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleSwitchProfile}
              className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cambia profilo
            </button>
            <button
              onClick={() =>
                setEditingTask({
                  id: `tsk_${Date.now()}`,
                  titolo: '',
                  note: '',
                  stato: 'Aperta',
                  priorita: 'Media',
                  visibilita: 'Pubblica',
                  gruppo_id: 'grp_family',
                  tipologia_id: categories[0]?.id || '',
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
                })
              }
              className="px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs sm:text-sm font-semibold hover:bg-blue-700 shadow-sm"
            >
              + Nuova
            </button>
          </div>
        </div>
      </header>

      {/* LAYOUT PRINCIPALE */}
      <div className="max-w-6xl mx-auto px-4 pt-4 grid grid-cols-1 md:grid-cols-[220px_1fr] gap-5">
        {/* SIDEBAR DESKTOP */}
        <aside className="hidden md:flex flex-col gap-1.5">
          {[
            { id: 'dashboard', label: 'Dashboard' },
            { id: 'pianificazione', label: 'Pianificazione' },
            { id: 'calendario', label: 'Calendario' },
            { id: 'cestino', label: `Cestino (${kpi.cestino})` },
            { id: 'impostazioni', label: 'Impostazioni & Admin' },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`px-3.5 py-2.5 rounded-xl text-left text-sm font-semibold transition ${
                activeTab === item.id
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-700 hover:bg-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </aside>

        {/* CONTENUTO CENTRALE */}
        <main className="space-y-4">
          {/* KPI RAPIDI */}
          {(activeTab === 'dashboard' || activeTab === 'pianificazione') && (
            <div className="grid grid-cols-3 gap-2.5">
              <button
                onClick={() => setFilterStato('ATTIVE')}
                className="bg-white p-3 rounded-2xl border border-slate-200 text-left hover:border-rose-300"
              >
                <div className="text-xs text-slate-500">Scadute</div>
                <div className="text-xl font-bold text-rose-600">{kpi.scadute}</div>
              </button>
              <button
                onClick={() => setFilterStato('ATTIVE')}
                className="bg-white p-3 rounded-2xl border border-slate-200 text-left hover:border-blue-300"
              >
                <div className="text-xs text-slate-500">Oggi</div>
                <div className="text-xl font-bold text-blue-600">{kpi.oggi}</div>
              </button>
              <button
                onClick={() => setFilterSoloMie((v) => !v)}
                className={`p-3 rounded-2xl border text-left transition ${
                  filterSoloMie ? 'bg-blue-50 border-blue-400' : 'bg-white border-slate-200'
                }`}
              >
                <div className="text-xs text-slate-500">Mie attive</div>
                <div className="text-xl font-bold text-slate-900">{kpi.mie}</div>
              </button>
            </div>
          )}

          {/* BARRA INSERIMENTO RAPIDO + DETTATURA */}
          {activeTab === 'dashboard' && (
            <form onSubmit={handleQuickAdd} className="flex gap-2">
              <input
                type="text"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder="Inserimento rapido (es. Comprare latte #spesa @Giulia)..."
                className="flex-1 bg-white rounded-2xl border border-slate-200 px-4 py-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="button"
                onClick={() => startVoiceDictation((txt) => setQuickTitle((p) => `${p} ${txt}`.trim()))}
                title="Dettatura vocale"
                className="px-3.5 py-3 rounded-2xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100"
              >
                🎤
              </button>
              <button
                type="submit"
                className="px-5 py-3 rounded-2xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
              >
                Aggiungi
              </button>
            </form>
          )}

          {/* FILTRI E ORDINAMENTO */}
          {(activeTab === 'dashboard' || activeTab === 'pianificazione') && (
            <div className="bg-white p-3 rounded-2xl border border-slate-200 flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cerca titolo, note, #tag..."
                className="flex-1 min-w-[160px] rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
              />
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
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                {compactView ? 'Vista estesa' : 'Compatta'}
              </button>
            </div>
          )}

          {/* LISTA ATTIVITÀ (DASHBOARD / PIANIFICAZIONE / CESTINO) */}
          {(activeTab === 'dashboard' || activeTab === 'pianificazione' || activeTab === 'cestino') && (
            <div className="space-y-3">
              {visibleTasks.length === 0 && (
                <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
                  Nessuna attività trovata con i filtri attuali.
                </div>
              )}

              {visibleTasks.map((task) => {
                const creator = users.find((u) => u.id === task.creatore_id);
                const group = groups.find((g) => g.id === task.gruppo_id);
                const category = categories.find((c) => c.id === task.tipologia_id);
                const taskAttachments = attachments.filter((a) => a.task_id === task.id);
                const isOverdue =
                  task.data_scadenza &&
                  task.data_scadenza < todayISO() &&
                  task.stato !== 'Completata' &&
                  task.stato !== 'Annullata';

                return (
                  <div
                    key={task.id}
                    className={`bg-white rounded-2xl border shadow-sm transition overflow-hidden ${
                      isOverdue ? 'border-rose-300' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex">
                      {/* Barra colore utente creatore */}
                      <div
                        className="w-1.5 shrink-0"
                        style={{ backgroundColor: creator?.colore || '#3B82F6' }}
                      />

                      <div className="flex-1 p-3.5 sm:p-4 space-y-2.5">
                        {/* Riga titolo e badge */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5">
                            {activeTab !== 'cestino' && (
                              <input
                                type="checkbox"
                                checked={task.stato === 'Completata'}
                                onChange={() =>
                                  task.stato === 'Completata'
                                    ? persistTask({ ...task, stato: 'Aperta', completata_at: null })
                                    : handleCompleteTask(task)
                                }
                                className="mt-1 w-4 h-4 rounded accent-blue-600 cursor-pointer"
                              />
                            )}
                            <div>
                              <h3
                                className={`font-semibold text-sm sm:text-base ${
                                  task.stato === 'Completata'
                                    ? 'line-through text-slate-400'
                                    : 'text-slate-900'
                                }`}
                              >
                                {task.titolo}
                              </h3>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                                <span
                                  className={`px-2 py-0.5 rounded-full border font-medium ${
                                    STATO_STYLES[task.stato] || ''
                                  }`}
                                >
                                  {task.stato}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full border font-medium ${
                                    PRIORITA_STYLES[task.priorita] || ''
                                  }`}
                                >
                                  {task.priorita}
                                </span>
                                {task.visibilita === 'Privata' ? (
                                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-white font-medium">
                                    🔒 Privata
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-medium">
                                    👥 {group?.nome || 'Family'}
                                  </span>
                                )}
                                {category && (
                                  <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                                    {category.nome}
                                  </span>
                                )}
                                {task.data_scadenza && (
                                  <span
                                    className={`font-medium ${
                                      isOverdue ? 'text-rose-600' : 'text-slate-500'
                                    }`}
                                  >
                                    📅 {task.data_scadenza} {task.ora_scadenza || ''}
                                  </span>
                                )}
                                {task.ricorrenza?.tipo && task.ricorrenza.tipo !== 'nessuna' && (
                                  <span className="text-indigo-600 font-medium">
                                    🔁 {task.ricorrenza.tipo}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Dettagli estesi (nascosti in vista compatta) */}
                        {!compactView && (
                          <>
                            {task.note && <p className="text-xs text-slate-600">{task.note}</p>}

                            {/* Sotto-attività con spunta rapida */}
                            {task.sottoattivita?.length > 0 && (
                              <div className="pl-2 border-l-2 border-slate-100 space-y-1">
                                {task.sottoattivita.map((sub) => (
                                  <label
                                    key={sub.id}
                                    className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={Boolean(sub.done)}
                                      onChange={() => handleToggleSubtask(task, sub.id)}
                                      className="rounded accent-blue-600"
                                    />
                                    <span className={sub.done ? 'line-through text-slate-400' : ''}>
                                      {sub.titolo}
                                    </span>
                                  </label>
                                ))}
                              </div>
                            )}

                            {/* Allegati foto / audio / video */}
                            {taskAttachments.length > 0 && (
                              <div className="flex flex-wrap gap-2 pt-1">
                                {taskAttachments.map((att) =>
                                  att.tipo === 'image' ? (
                                    <img
                                      key={att.id}
                                      src={att.data_url}
                                      alt={att.nome_file}
                                      onClick={() => setLightboxMedia(att)}
                                      className="w-14 h-14 object-cover rounded-xl border border-slate-200 cursor-pointer hover:opacity-90"
                                    />
                                  ) : att.tipo === 'audio' ? (
                                    <audio
                                      key={att.id}
                                      controls
                                      src={att.data_url}
                                      className="h-8 max-w-[210px]"
                                    />
                                  ) : (
                                    <span
                                      key={att.id}
                                      className="text-xs px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700"
                                    >
                                      📎 {att.nome_file}
                                    </span>
                                  )
                                )}
                              </div>
                            )}
                          </>
                        )}

                        {/* Barra azioni card */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
                          <div className="flex items-center gap-2 text-slate-500">
                            <span>Da: {creator?.nome || 'Utente'}</span>
                            {task.tempo_impiegato_sec > 0 && (
                              <span>⏱️ {Math.floor(task.tempo_impiegato_sec / 60)}m</span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {activeTab === 'cestino' ? (
                              <>
                                <button
                                  onClick={() => handleRestoreFromTrash(task)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-medium"
                                >
                                  Ripristina
                                </button>
                                <button
                                  onClick={() =>
                                    setTasks((prev) => prev.filter((t) => t.id !== task.id))
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 font-medium"
                                >
                                  Elimina def.
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  onClick={() =>
                                    setActiveTimerTaskId((cur) => (cur === task.id ? null : task.id))
                                  }
                                  className={`px-2 py-1 rounded-lg border ${
                                    activeTimerTaskId === task.id
                                      ? 'bg-amber-50 border-amber-300 text-amber-800 font-semibold'
                                      : 'border-slate-200 text-slate-600'
                                  }`}
                                >
                                  {activeTimerTaskId === task.id ? '⏸ Timer' : '▶ Timer'}
                                </button>
                                <button
                                  onClick={() => toggleAudioRecording(task.id)}
                                  className="px-2 py-1 rounded-lg border border-slate-200 text-slate-600"
                                >
                                  {isRecordingAudio ? '⏹ Stop' : '🎤 Audio'}
                                </button>
                                <button
                                  onClick={() => handleDuplicateTask(task)}
                                  className="px-2 py-1 rounded-lg border border-slate-200 text-slate-600"
                                >
                                  Duplica
                                </button>
                                <button
                                  onClick={() => setEditingTask(task)}
                                  className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 font-medium"
                                >
                                  Modifica
                                </button>
                                <button
                                  onClick={() => handleMoveToTrash(task)}
                                  className="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50"
                                >
                                  🗑️
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* VISTA CALENDARIO MENSILE / SETTIMANALE */}
          {activeTab === 'calendario' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-base">
                  Calendario ({calendarCursor.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })})
                </h2>
                <div className="flex gap-2">
                  <button
                    onClick={() => setCalendarMode((m) => (m === 'month' ? 'week' : 'month'))}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold"
                  >
                    Vista: {calendarMode === 'month' ? 'Mensile' : 'Settimanale'}
                  </button>
                  <button
                    onClick={() =>
                      setCalendarCursor(
                        new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() - 1, 1)
                      )
                    }
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs"
                  >
                    ◀
                  </button>
                  <button
                    onClick={() =>
                      setCalendarCursor(
                        new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + 1, 1)
                      )
                    }
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs"
                  >
                    ▶
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1.5 text-xs">
                {['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map((d) => (
                  <div key={d} className="font-semibold text-center text-slate-500 py-1">
                    {d}
                  </div>
                ))}
                {Array.from({ length: calendarMode === 'week' ? 7 : 35 }).map((_, idx) => {
                  const base = new Date(
                    calendarCursor.getFullYear(),
                    calendarCursor.getMonth(),
                    idx + 1
                  );
                  const iso = base.toISOString().slice(0, 10);
                  const dayTasks = tasks.filter(
                    (t) => canUserViewTask(t) && !t.eliminata_at && t.data_scadenza === iso
                  );
                  return (
                    <div
                      key={idx}
                      onClick={() =>
                        setEditingTask({
                          id: `tsk_${Date.now()}`,
                          titolo: '',
                          note: '',
                          stato: 'Aperta',
                          priorita: 'Media',
                          visibilita: 'Pubblica',
                          gruppo_id: 'grp_family',
                          tipologia_id: categories[0]?.id || '',
                          creatore_id: currentUser.id,
                          assegnatari_ids: [currentUser.id],
                          data_scadenza: iso,
                          sottoattivita: [],
                          tag: [],
                          commenti: [],
                        })
                      }
                      className="min-h-[76px] p-1.5 rounded-xl border border-slate-100 hover:border-blue-300 cursor-pointer bg-slate-50/40"
                    >
                      <div className="font-semibold text-slate-600 mb-1">{base.getDate()}</div>
                      <div className="space-y-1">
                        {dayTasks.slice(0, 2).map((dt) => (
                          <div
                            key={dt.id}
                            className="truncate px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[10px] font-medium"
                          >
                            {dt.titolo}
                          </div>
                        ))}
                        {dayTasks.length > 2 && (
                          <div className="text-[10px] text-slate-400">+{dayTasks.length - 2} altre</div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* VISTA IMPOSTAZIONI, PULIZIA MEDIA, BACKUP & ADMIN */}
          {activeTab === 'impostazioni' && (
            <div className="space-y-4">
              {/* Regola pulizia automatica foto e video */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                <h2 className="font-bold text-base">Pulizia automatica Foto e Video</h2>
                <p className="text-xs text-slate-500">
                  Elimina automaticamente solo gli allegati foto e video sulle attività{' '}
                  <strong>Completate</strong> dopo il numero di giorni impostato, mantenendo intatti testo,
                  note e commenti.
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={Boolean(mediaCleanup.enabled)}
                      onChange={(e) =>
                        setMediaCleanup({ ...mediaCleanup, enabled: e.target.checked })
                      }
                      className="rounded accent-blue-600"
                    />
                    Attiva pulizia automatica
                  </label>
                  <div className="flex items-center gap-2 text-sm">
                    <span>Dopo</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={mediaCleanup.daysAfterCompletion || 15}
                      onChange={(e) =>
                        setMediaCleanup({
                          ...mediaCleanup,
                          daysAfterCompletion: Number(e.target.value || 15),
                        })
                      }
                      className="w-20 rounded-xl border border-slate-300 px-2.5 py-1 text-center font-semibold"
                    />
                    <span>giorni dalla chiusura</span>
                  </div>
                </div>
              </div>

              {/* Backup JSON */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                <h2 className="font-bold text-base">Backup e Ripristino JSON</h2>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={handleExportJSON}
                    className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold"
                  >
                    Esporta Backup JSON
                  </button>
                  <label className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold cursor-pointer hover:bg-slate-50">
                    Importa Backup JSON
                    <input type="file" accept=".json" onChange={handleImportJSON} className="hidden" />
                  </label>
                </div>
              </div>

              {/* Gestione Utenti (solo Admin) */}
              {currentUser.ruolo === 'Admin' && (
                <AdminUsersPanel
                  users={users}
                  setUsers={setUsers}
                  apiUrl={apiUrl}
                  apiFetch={apiFetch}
                  showToast={showToast}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {/* BARRA NAVIGAZIONE INFERIORE MOBILE */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 flex justify-around py-2 z-30">
        {[
          { id: 'dashboard', label: 'Home', icon: '🏠' },
          { id: 'pianificazione', label: 'Piani', icon: '🗓️' },
          { id: 'calendario', label: 'Calendario', icon: '📅' },
          { id: 'cestino', label: 'Cestino', icon: '🗑️' },
          { id: 'impostazioni', label: 'Opzioni', icon: '⚙️' },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex flex-col items-center text-[11px] font-semibold ${
              activeTab === tab.id ? 'text-blue-600' : 'text-slate-500'
            }`}
          >
            <span className="text-base">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      {/* MODALE CREAZIONE / MODIFICA ATTIVITÀ */}
      {editingTask && (
        <TaskEditorModal
          task={editingTask}
          users={users}
          groups={groups}
          categories={categories}
          currentUser={currentUser}
          attachments={attachments.filter((a) => a.task_id === editingTask.id)}
          onAddAttachment={(att) => setAttachments((prev) => [...prev, att])}
          onClose={() => setEditingTask(null)}
          onSave={async (saved) => {
            await persistTask(saved);
            setEditingTask(null);
            showToast('Attività salvata', 'success');
          }}
        />
      )}

      {/* LIGHTBOX IMMAGINI */}
      {lightboxMedia && (
        <div
          onClick={() => setLightboxMedia(null)}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
        >
          <img
            src={lightboxMedia.data_url}
            alt={lightboxMedia.nome_file}
            className="max-w-full max-h-[85vh] rounded-2xl shadow-2xl"
          />
        </div>
      )}

      {/* TOAST NOTIFICHE */}
      {toast && (
        <div className="fixed bottom-16 md:bottom-5 right-4 z-50 bg-slate-900 text-white text-xs sm:text-sm px-4 py-2.5 rounded-xl shadow-lg">
          {toast.message}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// SUB-COMPONENTE: MODALE EDITOR ATTIVITÀ
// ============================================================================
function TaskEditorModal({
  task,
  users,
  groups,
  categories,
  currentUser,
  attachments,
  onAddAttachment,
  onClose,
  onSave,
}) {
  const [form, setForm] = useState({ ...task });
  const [newSubTitle, setNewSubTitle] = useState('');
  const [newComment, setNewComment] = useState('');

  async function handleFileUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.type.startsWith('image/')) {
      const compressed = await compressImageFile(file);
      onAddAttachment({
        id: `att_${Date.now()}`,
        task_id: form.id,
        tipo: 'image',
        nome_file: file.name,
        mime_type: compressed.mimeType,
        dimensione_byte: compressed.size,
        data_url: compressed.dataUrl,
        created_at: new Date().toISOString(),
      });
    } else {
      const reader = new FileReader();
      reader.onload = (ev) => {
        onAddAttachment({
          id: `att_${Date.now()}`,
          task_id: form.id,
          tipo: file.type.startsWith('video/') ? 'video' : 'file',
          nome_file: file.name,
          mime_type: file.type || 'application/octet-stream',
          dimensione_byte: file.size,
          data_url: ev.target.result,
          created_at: new Date().toISOString(),
        });
      };
      reader.readAsDataURL(file);
    }
  }

  return (
    <div className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-3 overflow-y-auto">
      <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 p-5 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-lg">Dettagli Attività</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-lg">
            ✕
          </button>
        </div>

        <div className="space-y-3 text-sm">
          <input
            type="text"
            value={form.titolo}
            onChange={(e) => setForm({ ...form, titolo: e.target.value })}
            placeholder="Titolo attività..."
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-semibold"
          />

          <textarea
            rows={2}
            value={form.note || ''}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
            placeholder="Note aggiuntive..."
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs"
          />

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Visibilità</label>
              <select
                value={form.visibilita}
                onChange={(e) => setForm({ ...form, visibilita: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                <option value="Pubblica">👥 Pubblica (Gruppo)</option>
                <option value="Privata">🔒 Privata (Solo io)</option>
              </select>
            </div>

            {form.visibilita === 'Pubblica' && (
              <div>
                <label className="block text-xs text-slate-500 mb-1">Gruppo</label>
                <select
                  value={form.gruppo_id || 'grp_family'}
                  onChange={(e) => setForm({ ...form, gruppo_id: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
                >
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.nome}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-500 mb-1">Stato</label>
              <select
                value={form.stato}
                onChange={(e) => setForm({ ...form, stato: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                {STATI.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Priorità</label>
              <select
                value={form.priorita}
                onChange={(e) => setForm({ ...form, priorita: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                {PRIORITA.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Scadenza</label>
              <input
                type="date"
                value={form.data_scadenza || ''}
                onChange={(e) => setForm({ ...form, data_scadenza: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Ora (opzionale)</label>
              <input
                type="time"
                value={form.ora_scadenza || ''}
                onChange={(e) => setForm({ ...form, ora_scadenza: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Ricorrenza</label>
              <select
                value={form.ricorrenza?.tipo || 'nessuna'}
                onChange={(e) =>
                  setForm({
                    ...form,
                    ricorrenza: { tipo: e.target.value, intervallo: form.ricorrenza?.intervallo || 1 },
                  })
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                <option value="nessuna">Nessuna</option>
                <option value="giornaliera">Giornaliera</option>
                <option value="settimanale">Settimanale</option>
                <option value="mensile">Mensile</option>
                <option value="annuale">Annuale</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Tipologia</label>
              <select
                value={form.tipologia_id || ''}
                onChange={(e) => setForm({ ...form, tipologia_id: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs bg-white"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nome}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Sotto-attività */}
          <div className="space-y-1.5 pt-2 border-t border-slate-100">
            <label className="block text-xs font-semibold text-slate-600">Sotto-attività</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newSubTitle}
                onChange={(e) => setNewSubTitle(e.target.value)}
                placeholder="Nuovo passaggio..."
                className="flex-1 rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newSubTitle.trim()) return;
                  setForm({
                    ...form,
                    sottoattivita: [
                      ...(form.sottoattivita || []),
                      { id: `sub_${Date.now()}`, titolo: newSubTitle.trim(), done: false },
                    ],
                  });
                  setNewSubTitle('');
                }}
                className="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-semibold"
              >
                +
              </button>
            </div>
            {(form.sottoattivita || []).map((s) => (
              <div key={s.id} className="flex items-center justify-between text-xs bg-slate-50 px-2.5 py-1.5 rounded-lg">
                <span>{s.titolo}</span>
                <button
                  type="button"
                  onClick={() =>
                    setForm({
                      ...form,
                      sottoattivita: form.sottoattivita.filter((item) => item.id !== s.id),
                    })
                  }
                  className="text-rose-500"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>

          {/* Allegati Foto/Video */}
          <div className="space-y-1.5 pt-2 border-t border-slate-100">
            <label className="block text-xs font-semibold text-slate-600">
              Allega Foto o Video ({attachments.length})
            </label>
            <input type="file" accept="image/*,video/*" onChange={handleFileUpload} className="text-xs" />
          </div>

          {/* Commenti con @menzioni */}
          <div className="space-y-1.5 pt-2 border-t border-slate-100">
            <label className="block text-xs font-semibold text-slate-600">Commenti</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newComment}
                onChange={(e) => setNewComment(e.target.value)}
                placeholder="Scrivi un commento (usa @nome)..."
                className="flex-1 rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newComment.trim()) return;
                  setForm({
                    ...form,
                    commenti: [
                      ...(form.commenti || []),
                      {
                        id: `cmt_${Date.now()}`,
                        autore: currentUser.nome,
                        testo: newComment.trim(),
                        createdAt: new Date().toISOString(),
                      },
                    ],
                  });
                  setNewComment('');
                }}
                className="px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold"
              >
                Invia
              </button>
            </div>
            {(form.commenti || []).map((c) => (
              <div key={c.id} className="text-xs bg-slate-50 p-2 rounded-lg">
                <strong>{c.autore}:</strong> {c.testo}
              </div>
            ))}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
          >
            Annulla
          </button>
          <button
            type="button"
            onClick={() => form.titolo.trim() && onSave(form)}
            className="px-5 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
          >
            Salva Attività
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// SUB-COMPONENTE: GESTIONE PROFILI FAMIGLIA (SOLO ADMIN)
// ============================================================================
function AdminUsersPanel({ users, setUsers, apiUrl, apiFetch, showToast }) {
  const [nome, setNome] = useState('');
  const [pin, setPin] = useState('');
  const [ruolo, setRuolo] = useState('Utente');
  const [colore, setColore] = useState('#10B981');

  async function handleAddUser(e) {
    e.preventDefault();
    if (!nome.trim() || !/^\d{4}$/.test(pin)) {
      showToast('Inserisci nome e PIN di 4 cifre', 'error');
      return;
    }
    try {
      if (apiUrl) {
        const res = await apiFetch('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({ nome: nome.trim(), ruolo, colore, pin, attivo: true }),
        });
        setUsers((prev) => [
          ...prev,
          { id: res.id || `usr_${Date.now()}`, nome: nome.trim(), ruolo, colore, attivo: true },
        ]);
      } else {
        setUsers((prev) => [
          ...prev,
          { id: `usr_${Date.now()}`, nome: nome.trim(), ruolo, colore, pinLocal: pin, attivo: true },
        ]);
      }
      setNome('');
      setPin('');
      showToast('Profilo aggiunto', 'success');
    } catch (err) {
      showToast(err.message || 'Errore salvataggio profilo', 'error');
    }
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
      <h2 className="font-bold text-base">Gestione Profili Famiglia (Admin)</h2>

      <form onSubmit={handleAddUser} className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <input
          type="text"
          value={nome}
          onChange={(e) => setNome(e.target.value)}
          placeholder="Nome"
          className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
        />
        <input
          type="password"
          inputMode="numeric"
          maxLength={4}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          placeholder="PIN 4 cifre"
          className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-center"
        />
        <select
          value={ruolo}
          onChange={(e) => setRuolo(e.target.value)}
          className="rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
        >
          <option value="Utente">Utente</option>
          <option value="Admin">Admin</option>
        </select>
        <input
          type="color"
          value={colore}
          onChange={(e) => setColore(e.target.value)}
          className="w-full h-9 rounded-xl border border-slate-300 cursor-pointer"
        />
        <button
          type="submit"
          className="col-span-2 sm:col-span-1 rounded-xl bg-blue-600 text-white text-xs font-semibold py-2"
        >
          + Aggiungi
        </button>
      </form>

      <div className="divide-y divide-slate-100">
        {users.map((u) => (
          <div key={u.id} className="py-2 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <span className="w-3.5 h-3.5 rounded-full" style={{ backgroundColor: u.colore }} />
              <span className="font-semibold">{u.nome}</span>
              <span className="text-slate-400">({u.ruolo})</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}