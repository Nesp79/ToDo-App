import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import pkg from 'pg';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

dotenv.config();

const { Pool } = pkg;

const PORT = process.env.PORT || 10000;
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '60d';
const FAMILY_INVITE_CODE = process.env.FAMILY_INVITE_CODE;

if (!DATABASE_URL) {
  console.error("Errore: variabile d'ambiente DATABASE_URL mancante");
  process.exit(1);
}

if (!JWT_SECRET) {
  console.error("Errore: variabile d'ambiente JWT_SECRET mancante");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const app = express();

const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Origine non consentita da CORS'));
    },
    credentials: true,
    exposedHeaders: ['X-Refreshed-Token'],
  })
);

app.use(express.json({ limit: '5mb' }));

function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Accesso richiesto' });

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;

    const nowSec = Math.floor(Date.now() / 1000);
    const daysLeft = (decoded.exp - nowSec) / 86400;
    if (daysLeft < 15) {
      const freshToken = jwt.sign(
        { id: decoded.id, nome: decoded.nome, ruolo: decoded.ruolo },
        JWT_SECRET,
        { expiresIn: JWT_EXPIRES_IN }
      );
      res.setHeader('X-Refreshed-Token', freshToken);
      res.setHeader('Access-Control-Expose-Headers', 'X-Refreshed-Token');
    }

    next();
  } catch {
    return res.status(401).json({ error: 'Sessione scaduta, reinserisci il PIN' });
  }
}

function generateUserId() {
  return `usr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      ruolo TEXT NOT NULL DEFAULT 'membro',
      colore TEXT DEFAULT '#2563EB',
      attivo BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE users ADD COLUMN IF NOT EXISTS colore TEXT DEFAULT '#2563EB';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS attivo BOOLEAN DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL UNIQUE,
      colore TEXT DEFAULT '#4f46e5',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE categories ADD COLUMN IF NOT EXISTS colore TEXT DEFAULT '#4f46e5';
    ALTER TABLE categories ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      titolo TEXT NOT NULL,
      descrizione TEXT DEFAULT '',
      completata BOOLEAN NOT NULL DEFAULT FALSE,
      priorita TEXT NOT NULL DEFAULT 'media',
      scadenza DATE,
      categoria_id TEXT,
      assegnato_a TEXT,
      creato_da TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await pool.query(`
    INSERT INTO categories (id, nome, colore)
    VALUES
      ('cat_casa', 'Casa', '#10b981'),
      ('cat_spesa', 'Spesa', '#f59e0b'),
      ('cat_famiglia', 'Famiglia', '#6366f1'),
      ('cat_urgente', 'Urgente', '#ef4444')
    ON CONFLICT (nome) DO NOTHING;
  `);
}

function issueToken(user) {
  return jwt.sign(
    { id: user.id, nome: user.nome, ruolo: user.ruolo },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

function verifyInvite(inviteCode) {
  if (!FAMILY_INVITE_CODE) return true;
  return String(inviteCode || '').trim() === String(FAMILY_INVITE_CODE).trim();
}

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    console.error('Healthcheck DB error:', err);
    res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

// Verifica codice invito e restituisce profili esistenti o flag primo admin
app.post('/api/auth/profiles', async (req, res) => {
  try {
    const { inviteCode } = req.body || {};
    if (!verifyInvite(inviteCode)) {
      return res.status(403).json({ error: 'Codice invito famiglia non valido' });
    }

    const result = await pool.query(
      'SELECT id, nome, ruolo, colore FROM users ORDER BY created_at ASC, id ASC'
    );

    return res.json({
      profiles: result.rows,
      needsInitialAdmin: result.rows.length === 0,
    });
  } catch (err) {
    console.error('Errore POST /api/auth/profiles:', err);
    return res.status(500).json({ error: 'Errore durante la verifica del codice' });
  }
});

// Setup iniziale primo Admin
app.post('/api/auth/setup-admin', async (req, res) => {
  try {
    const { nome, pin, inviteCode, colore } = req.body || {};
    if (!verifyInvite(inviteCode)) {
      return res.status(403).json({ error: 'Codice invito famiglia non valido' });
    }
    if (!nome || !String(nome).trim() || !/^\d{4,8}$/.test(String(pin || ''))) {
      return res.status(400).json({ error: 'Nome e PIN (4-8 cifre) sono obbligatori' });
    }

    const existing = await pool.query('SELECT id FROM users LIMIT 1');
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Esiste già almeno un profilo configurato' });
    }

    const userId = generateUserId();
    const pinHash = await bcrypt.hash(String(pin), 10);
    const inserted = await pool.query(
      `INSERT INTO users (id, nome, pin_hash, ruolo, colore, attivo)
       VALUES ($1, $2, $3, 'Admin', $4, TRUE)
       RETURNING id, nome, ruolo, colore`,
      [userId, String(nome).trim(), pinHash, colore || '#2563EB']
    );

    const user = inserted.rows[0];
    const token = issueToken(user);
    return res.status(201).json({ token, user });
  } catch (err) {
    console.error('Errore POST /api/auth/setup-admin:', err);
    return res.status(500).json({ error: 'Errore nella creazione del profilo Admin' });
  }
});

// Login con userId + PIN
app.post('/api/auth/login-pin', async (req, res) => {
  try {
    const { userId, pin, inviteCode } = req.body || {};
    if (!verifyInvite(inviteCode)) {
      return res.status(403).json({ error: 'Codice invito famiglia non valido' });
    }
    if (!userId || !pin) {
      return res.status(400).json({ error: 'Profilo e PIN sono obbligatori' });
    }

    const result = await pool.query(
      'SELECT id, nome, pin_hash, ruolo, colore FROM users WHERE id = $1',
      [String(userId)]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Profilo non trovato' });
    }

    const user = result.rows[0];
    const validPin = await bcrypt.compare(String(pin), user.pin_hash);
    if (!validPin) {
      return res.status(401).json({ error: 'PIN non valido' });
    }

    const token = issueToken(user);
    return res.json({
      token,
      user: { id: user.id, nome: user.nome, ruolo: user.ruolo, colore: user.colore },
    });
  } catch (err) {
    console.error('Errore POST /api/auth/login-pin:', err);
    return res.status(500).json({ error: 'Errore durante il login con PIN' });
  }
});

// Sincronizzazione iniziale dati
app.get('/api/sync', authRequired, async (_req, res) => {
  try {
    const [usersRes, catsRes, tasksRes] = await Promise.all([
      pool.query('SELECT id, nome, ruolo, colore FROM users ORDER BY created_at ASC, id ASC'),
      pool.query('SELECT * FROM categories ORDER BY id ASC'),
      pool.query(`
        SELECT
          t.*,
          c.nome AS categoria_nome,
          c.colore AS categoria_colore,
          u_ass.nome AS assegnato_nome,
          u_cre.nome AS creato_nome
        FROM tasks t
        LEFT JOIN categories c ON t.categoria_id = c.id
        LEFT JOIN users u_ass ON t.assegnato_a = u_ass.id
        LEFT JOIN users u_cre ON t.creato_da = u_cre.id
        ORDER BY t.completata ASC, t.created_at DESC
      `),
    ]);

    return res.json({
      users: usersRes.rows,
      categories: catsRes.rows,
      tasks: tasksRes.rows,
    });
  } catch (err) {
    console.error('Errore GET /api/sync:', err);
    return res.status(500).json({ error: 'Errore durante la sincronizzazione' });
  }
});

// Registrazione nuovo membro famiglia con codice invito
app.post('/api/auth/register', async (req, res) => {
  try {
    const { nome, pin, inviteCode, ruolo, colore } = req.body || {};
    if (!nome || !pin) {
      return res.status(400).json({ error: 'Nome e PIN sono obbligatori' });
    }
    if (!verifyInvite(inviteCode)) {
      return res.status(403).json({ error: 'Codice invito famiglia non valido' });
    }
    if (!/^\d{4,8}$/.test(String(pin))) {
      return res.status(400).json({ error: 'Il PIN deve contenere da 4 a 8 cifre' });
    }

    const existing = await pool.query(
      'SELECT id FROM users WHERE LOWER(nome) = LOWER($1)',
      [String(nome).trim()]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Esiste già un membro con questo nome' });
    }

    const userId = generateUserId();
    const pinHash = await bcrypt.hash(String(pin), 10);
    const safeRole = ruolo === 'admin' || ruolo === 'Admin' ? 'Admin' : 'Membro';

    const inserted = await pool.query(
      `INSERT INTO users (id, nome, pin_hash, ruolo, colore, attivo)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING id, nome, ruolo, colore, created_at`,
      [userId, String(nome).trim(), pinHash, safeRole, colore || '#10B981']
    );

    const user = inserted.rows[0];
    const token = issueToken(user);
    return res.status(201).json({ token, user });
  } catch (err) {
    console.error('Errore /api/auth/register:', err);
    return res.status(500).json({ error: 'Errore durante la registrazione' });
  }
});

// Login con nome e PIN
app.post('/api/auth/login', async (req, res) => {
  try {
    const { nome, pin } = req.body || {};
    if (!nome || !pin) {
      return res.status(400).json({ error: 'Nome e PIN sono obbligatori' });
    }

    const result = await pool.query(
      'SELECT id, nome, pin_hash, ruolo, colore FROM users WHERE LOWER(nome) = LOWER($1)',
      [String(nome).trim()]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Credenziali non valide' });
    }

    const user = result.rows[0];
    const validPin = await bcrypt.compare(String(pin), user.pin_hash);
    if (!validPin) {
      return res.status(401).json({ error: 'PIN non valido' });
    }

    const token = issueToken(user);
    return res.json({
      token,
      user: { id: user.id, nome: user.nome, ruolo: user.ruolo, colore: user.colore },
    });
  } catch (err) {
    console.error("Errore /api/auth/login:", err);
    return res.status(500).json({ error: "Errore durante l'accesso" });
  }
});

app.get('/api/users', async (_req, res) => {
  try {
    const result = await pool.query('SELECT id, nome, ruolo, colore FROM users ORDER BY created_at ASC, id ASC');
    res.json(result.rows);
  } catch (err) {
    console.error('Errore GET /api/users:', err);
    res.status(500).json({ error: 'Errore nel recupero dei membri' });
  }
});

app.get('/api/categories', authRequired, async (_req, res) => {
  try {
    const result = await pool.query('SELECT * FROM categories ORDER BY id ASC');
    res.json(result.rows);
  } catch (err) {
    console.error('Errore GET /api/categories:', err);
    res.status(500).json({ error: 'Errore nel recupero delle categorie' });
  }
});

app.post('/api/categories', authRequired, async (req, res) => {
  try {
    const { nome, colore } = req.body || {};
    if (!nome || !String(nome).trim()) {
      return res.status(400).json({ error: 'Il nome della categoria è obbligatorio' });
    }
    const catId = `cat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const result = await pool.query(
      `INSERT INTO categories (id, nome, colore)
       VALUES ($1, $2, $3)
       ON CONFLICT (nome) DO UPDATE SET colore = EXCLUDED.colore
       RETURNING *`,
      [catId, String(nome).trim(), colore || '#4f46e5']
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Errore POST /api/categories:', err);
    res.status(500).json({ error: 'Errore nella creazione della categoria' });
  }
});

app.get('/api/tasks', authRequired, async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        t.*,
        c.nome AS categoria_nome,
        c.colore AS categoria_colore,
        u_ass.nome AS assegnato_nome,
        u_cre.nome AS creato_nome
      FROM tasks t
      LEFT JOIN categories c ON t.categoria_id = c.id
      LEFT JOIN users u_ass ON t.assegnato_a = u_ass.id
      LEFT JOIN users u_cre ON t.creato_da = u_cre.id
      ORDER BY t.completata ASC, t.created_at DESC
    `);
    res.json(result.rows);
  } catch (err) {
    console.error('Errore GET /api/tasks:', err);
    res.status(500).json({ error: 'Errore nel recupero delle attività' });
  }
});

app.post('/api/tasks', authRequired, async (req, res) => {
  try {
    const body = req.body || {};
    const titolo = body.titolo;
    if (!titolo || !String(titolo).trim()) {
      return res.status(400).json({ error: 'Il titolo è obbligatorio' });
    }

    const taskId = body.id ? String(body.id) : `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const descrizione = body.descrizione ?? body.note ?? '';
    const priorita = body.priorita || 'media';
    const scadenza = body.scadenza || body.data_scadenza || null;
    const categoriaId = body.categoria_id ? String(body.categoria_id) : null;
    const assegnatoA =
      body.assegnato_a ||
      (Array.isArray(body.assegnatari_ids) && body.assegnatari_ids[0]
        ? String(body.assegnatari_ids[0])
        : String(req.user.id));

    const result = await pool.query(
      `INSERT INTO tasks (id, titolo, descrizione, priorita, scadenza, categoria_id, assegnato_a, creato_da)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         titolo = EXCLUDED.titolo,
         descrizione = EXCLUDED.descrizione,
         priorita = EXCLUDED.priorita,
         scadenza = EXCLUDED.scadenza,
         categoria_id = EXCLUDED.categoria_id,
         assegnato_a = EXCLUDED.assegnato_a,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [
        taskId,
        String(titolo).trim(),
        String(descrizione).trim(),
        priorita,
        scadenza,
        categoriaId,
        assegnatoA,
        String(req.user.id),
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Errore POST /api/tasks:', err);
    res.status(500).json({ error: "Errore nella creazione dell'attività" });
  }
});

app.put('/api/tasks/:id', authRequired, async (req, res) => {
  try {
    const taskId = String(req.params.id);
    const currentRes = await pool.query('SELECT * FROM tasks WHERE id = $1', [taskId]);
    if (currentRes.rows.length === 0) {
      return res.status(404).json({ error: 'Attività non trovata' });
    }
    const current = currentRes.rows[0];

    const {
      titolo = current.titolo,
      descrizione = current.descrizione,
      completata = current.completata,
      priorita = current.priorita,
      scadenza = current.scadenza,
      categoria_id = current.categoria_id,
      assegnato_a = current.assegnato_a,
    } = req.body || {};

    const updated = await pool.query(
      `UPDATE tasks
       SET titolo = $1,
           descrizione = $2,
           completata = $3,
           priorita = $4,
           scadenza = $5,
           categoria_id = $6,
           assegnato_a = $7,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $8
       RETURNING *`,
      [
        String(titolo).trim(),
        descrizione ?? '',
        Boolean(completata),
        priorita,
        scadenza || null,
        categoria_id || null,
        assegnato_a || null,
        taskId,
      ]
    );

    res.json(updated.rows[0]);
  } catch (err) {
    console.error('Errore PUT /api/tasks/:id:', err);
    res.status(500).json({ error: "Errore nell'aggiornamento dell'attività" });
  }
});

app.delete('/api/tasks/:id', authRequired, async (req, res) => {
  try {
    const taskId = String(req.params.id);
    const deleted = await pool.query('DELETE FROM tasks WHERE id = $1 RETURNING id', [taskId]);
    if (deleted.rows.length === 0) {
      return res.status(404).json({ error: 'Attività non trovata' });
    }
    res.json({ deleted: true, id: taskId });
  } catch (err) {
    console.error('Errore DELETE /api/tasks/:id:', err);
    res.status(500).json({ error: "Errore nell'eliminazione dell'attività" });
  }
});

async function start() {
  try {
    await initDatabase();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Server avviato sulla porta ${PORT}`);
    });
  } catch (err) {
    console.error("Errore critico all'avvio del server:", err);
    process.exit(1);
  }
}

start();