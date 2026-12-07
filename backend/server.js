// Dentro authRequired(req, res, next) in backend/server.js:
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
        { expiresIn: process.env.JWT_EXPIRES_IN || '60d' }
      );
      res.setHeader('X-Refreshed-Token', freshToken);
      res.setHeader('Access-Control-Expose-Headers', 'X-Refreshed-Token');
    }

    next();
  } catch {
    return res.status(401).json({ error: 'Sessione scaduta, reinserisci il PIN' });
  }
}