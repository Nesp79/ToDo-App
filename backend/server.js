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
  console.error('Errore: variabile d\'ambiente DATABASE_URL mancante');
  process.exit(1);
}

if (!JWT_SECRET) {
  console.error('Errore: variabile d\'ambiente JWT_SECRET mancante');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const app = express();

// CORS configurabile tramite CORS_ORIGIN (separato da virgole se più origini)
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

// Middleware di autenticazione JWT con rinnovo silenzioso
function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Accesso richiesto' });

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;

    // Rinnovo silenzioso se mancano meno di 15 giorni alla scadenza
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

// Inizializzazione tabelle su PostgreSQL (Neon)
async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      ruolo TEXT NOT NULL DEFAULT 'membro',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS categories (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL UNIQUE,
      colore TEXT DEFAULT '#4f46e5',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id SERIAL PRIMARY KEY,
      titolo TEXT NOT NULL,
      descrizione TEXT DEFAULT '',
      completata BOOLEAN NOT NULL DEFAULT FALSE,
      priorita TEXT NOT NULL DEFAULT 'media',
      scadenza DATE,
      categoria_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      assegnato_a INTEGER REFERENCES users(id) ON DELETE SET NULL,
      creato_da INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Categorie di base se non presenti
  await pool.query(`
    INSERT INTO categories (nome, colore)
    VALUES
      ('Casa', '#10b981'),
      ('Spesa', '#f59e0b'),
      ('Famiglia', '#6366f1'),
      ('Urgente', '#ef4444')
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

// Health check per Render
app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    console.error('Healthcheck DB error:', err);
    res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

// Registrazione nuovo membro famiglia con codice invito
app.post('/api/auth/register', async (req, res) => {
  try {
    const { nome, pin, inviteCode, ruolo } = req.body || {};
    if (!nome || !pin) {
      return res.status(400).json({ error: 'Nome e PIN sono obbligatori' });
    }
    if (FAMILY_INVITE_CODE && inviteCode !== FAMILY_INVITE_CODE) {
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

    const pinHash = await bcrypt.hash(String(pin), 10);
    const safeRole = ruolo === 'admin' ? 'admin' : 'membro';

    const inserted = await pool.query(
      `INSERT INTO users (nome, pin_hash, ruolo)
       VALUES ($1, $2, $3)
       RETURNING id, nome, ruolo, created_at`,
      [String(nome).trim(), pinHash, safeRole]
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
      'SELECT id, nome, pin_hash, ruolo FROM users WHERE LOWER(nome) = LOWER($1)',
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
      user: { id: user.id, nome: user.nome, ruolo: user.ruolo },
    });
  } catch (err) {
    console.error('Errore /api/auth/login:', err);
    return res.status(500).json({ error: 'Errore durante l\'accesso' });
  }
});

// Elenco membri famiglia (visibile per selezione rapida al login)
app.get('/api/users', async (_req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, nome, ruolo FROM users ORDER BY id ASC'
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Errore GET /api/users:', err);
    res.status(500).json({ error: 'Errore nel recupero dei membri' });
  }
});

// Categorie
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
    const result = await pool.query(
      `INSERT INTO categories (nome, colore)
       VALUES ($1, $2)
       ON CONFLICT (nome) DO UPDATE SET colore = EXCLUDED.colore
       RETURNING *`,
      [String(nome).trim(), colore || '#4f46e5']
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Errore POST /api/categories:', err);
    res.status(500).json({ error: 'Errore nella creazione della categoria' });
  }
});

// Tasks (ToDo)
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
    const { titolo, descrizione, priorita, scadenza, categoria_id, assegnato_a } = req.body || {};
    if (!titolo || !String(titolo).trim()) {
      return res.status(400).json({ error: 'Il titolo è obbligatorio' });
    }

    const result = await pool.query(
      `INSERT INTO tasks (titolo, descrizione, priorita, scadenza, categoria_id, assegnato_a, creato_da)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        String(titolo).trim(),
        descrizione ? String(descrizione).trim() : '',
        priorita || 'media',
        scadenza || null,
        categoria_id || null,
        assegnato_a || req.user.id,
        req.user.id,
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Errore POST /api/tasks:', err);
    res.status(500).json({ error: 'Errore nella creazione dell\'attività' });
  }
});

app.put('/api/tasks/:id', authRequired, async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId)) {
      return res.status(400).json({ error: 'ID attività non valido' });
    }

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
    res.status(500).json({ error: 'Errore nell\'aggiornamento dell\'attività' });
  }
});

app.delete('/api/tasks/:id', authRequired, async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    if (!Number.isInteger(taskId)) {
      return res.status(400).json({ error: 'ID attività non valido' });
    }
    const deleted = await pool.query('DELETE FROM tasks WHERE id = $1 RETURNING id', [taskId]);
    if (deleted.rows.length === 0) {
      return res.status(404).json({ error: 'Attività non trovata' });
    }
    res.json({ deleted: true, id: taskId });
  } catch (err) {
    console.error('Errore DELETE /api/tasks/:id:', err);
    res.status(500).json({ error: 'Errore nell\'eliminazione dell\'attività' });
  }
});

// Avvio server solo dopo inizializzazione DB
async function start() {
  try {
    await initDatabase();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Server avviato sulla porta ${PORT}`);
    });
  } catch (err) {
    console.error('Errore critico all\'avvio del server:', err);
    process.exit(1);
  }
}

start();