/**
 * Minimal HIIT JSON file server
 * - Per-user plan storage in ./data/<user>.json
 * - Endpoints:
 *    GET  /api/state/:user   - load { profile, plans }
 *    PUT  /api/state/:user   - save { profile, plans }
 * - Also serves static client files at /
 *
 * Usage:
 *   cd server
 *   npm install
 *   npm start
 * Then open http://localhost:3000
 */
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const app = express();

app.use(cors());
app.use(morgan('dev'));
app.use(express.json({ limit: '1mb' }));

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

function userFile(user) {
  const safe = String(user || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_') || 'default';
  return path.join(dataDir, safe + '.json');
}

// GET: load plans for a user
app.get('/api/state/:user', async (req, res) => {
  try {
    const file = userFile(req.params.user);
    if (!fs.existsSync(file)) {
      // New user: return empty plans; client may seed defaults if needed
      return res.json({ profile: null, plans: [] });
    }
    const txt = await fsp.readFile(file, 'utf-8');
    const obj = JSON.parse(txt);
    res.json(obj);
  } catch (e) {
    res.status(500).json({ error: 'read_failed', detail: String(e) });
  }
});

// PUT: save plans for a user
app.put('/api/state/:user', async (req, res) => {
  try {
    const body = req.body || {};
    if (!body || typeof body !== 'object' || !Array.isArray(body.plans)) {
      return res.status(400).json({ error: 'invalid_body' });
    }
    const toSave = {
      profile: body.profile || null, // { id, name } of the profile bound to this user
      plans: body.plans,             // array of plans (only those for this profile)
      savedAt: Date.now()
    };
    const file = userFile(req.params.user);
    await fsp.writeFile(file, JSON.stringify(toSave, null, 2), 'utf-8');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'write_failed', detail: String(e) });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

// Serve static client if available (../client)
const clientDir = path.join(__dirname, '..', 'client');
if (fs.existsSync(clientDir)) {
  app.use('/', express.static(clientDir));
}

app.listen(PORT, HOST, () => {
  console.log('HIIT server listening on http://' + HOST + ':' + PORT);
});