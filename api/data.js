const TURSO_URL = (process.env.TURSO_URL || '').replace('libsql://', 'https://');
const TURSO_TOKEN = process.env.TURSO_TOKEN;

async function turso(sql, args = []) {
  const res = await fetch(`${TURSO_URL}/v2/pipeline`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${TURSO_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      requests: [
        { type: 'execute', stmt: { sql, args: args.map(v => {
          if (v === null) return { type: 'null' };
          if (typeof v === 'boolean') return { type: 'integer', value: v ? '1' : '0' };
          if (typeof v === 'number') return { type: 'integer', value: String(v) };
          return { type: 'text', value: String(v) };
        })}},
        { type: 'close' }
      ]
    })
  });
  const data = await res.json();
  if (data.results?.[0]?.type === 'error') {
    throw new Error(`Turso error: ${data.results[0].error.message} | SQL: ${sql}`);
  }
  return data.results?.[0]?.response?.result;
}

function rowToTask(cols, row) {
  const obj = {};
  cols.forEach((col, i) => {
    const val = row[i];
    if (val.type === 'null') obj[col.name] = null;
    else if (col.name === 'recurring') obj[col.name] = val.value === '1' || val.value === 1;
    else if (col.name === 'duration') obj[col.name] = val.value ? parseInt(val.value) : null;
    else obj[col.name] = val.value;
  });
  return obj;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const rawUrl = req.url || '';
  const qs = rawUrl.includes('?') ? rawUrl.slice(rawUrl.indexOf('?') + 1) : '';
  const params = new URLSearchParams(qs);
  const type = params.get('type');

  // Read raw body via stream
  let body = {};
  if (req.method === 'POST' || req.method === 'DELETE') {
    const rawBody = await new Promise((resolve, reject) => {
      let data = '';
      req.on('data', chunk => { data += chunk; });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });
    try { body = rawBody ? JSON.parse(rawBody) : {}; } catch(e) { body = {}; }
  }

  try {
    const now = new Date().toISOString();

    // --- TASKS ---
    if (type === 'tasks') {

      if (req.method === 'GET') {
        // Auto-archive done tasks older than 30 days
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - 30);
        await turso(
          "UPDATE tasks SET archived = 1 WHERE status = 'done' AND status_updated < ? AND (archived = 0 OR archived IS NULL)",
          [cutoff.toISOString()]
        );
        const boardId = params.get('board_id') || 'main';
        // board_id=all returns non-archived tasks across every board (used by overview.html)
        const result = boardId === 'all'
          ? await turso('SELECT * FROM tasks WHERE (archived = 0 OR archived IS NULL) AND board_id NOT IN (SELECT id FROM boards WHERE archived = 1) ORDER BY created DESC')
          : await turso('SELECT * FROM tasks WHERE board_id = ? AND (archived = 0 OR archived IS NULL) ORDER BY created DESC', [boardId]);
        const tasks = result.rows.map(row => rowToTask(result.cols, row));
        return res.json({ version: '1.0', tasks });
      }

      if (req.method === 'POST') {
        const t = body;
        if (!t || !t.id) return res.status(400).json({ error: 'id required', received: JSON.stringify(t) });

        const existing = await turso('SELECT id, status, recurring FROM tasks WHERE id = ?', [t.id]);

        if (existing.rows.length) {
          // Update existing task
          const prev = rowToTask(existing.cols, existing.rows[0]);
          const statusChanged = t.status && t.status !== prev.status;

          if (statusChanged) {
            await turso(
              'UPDATE tasks SET title=?, notes=?, status=?, priority=?, duration=?, label=?, scheduled_on=?, due=?, recurring=?, board_id=?, updated=?, status_updated=? WHERE id=?',
              [t.title, t.notes||null, t.status||'backlog', t.priority||null, t.duration||null, t.label||null, t.scheduled_on||null, t.due||null, t.recurring?1:0, t.board_id||'main', now, now, t.id]
            );
            // Handle recurring completion
            if (t.status === 'done' && prev.recurring) {
              const base = t.scheduled_on || now.slice(0, 10);
              const next = new Date(base + 'T12:00:00');
              next.setDate(next.getDate() + 7);
              const nextDate = next.toISOString().slice(0, 10);
              const newId = 'tm-' + Date.now();
              await turso(
                "INSERT INTO tasks (id, title, notes, status, priority, duration, label, scheduled_on, due, recurring, board_id, created, updated, status_updated) VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)",
                [newId, t.title, t.notes||null, t.priority||null, t.duration||null, t.label||null, nextDate, t.due?nextDate:null, t.board_id||'main', now, now, now]
              );
              return res.json({ ok: true, recurring_clone_id: newId, recurring_scheduled_on: nextDate });
            }
          } else {
            await turso(
              'UPDATE tasks SET title=?, notes=?, status=?, priority=?, duration=?, label=?, scheduled_on=?, due=?, recurring=?, board_id=?, updated=? WHERE id=?',
              [t.title, t.notes||null, t.status||'backlog', t.priority||null, t.duration||null, t.label||null, t.scheduled_on||null, t.due||null, t.recurring?1:0, t.board_id||'main', now, t.id]
            );
          }
        } else {
          // Insert new task
          await turso(
            'INSERT INTO tasks (id, title, notes, status, priority, duration, label, scheduled_on, due, recurring, board_id, created, updated, status_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [t.id, t.title, t.notes||null, t.status||'backlog', t.priority||null, t.duration||null, t.label||null, t.scheduled_on||null, t.due||null, t.recurring?1:0, t.board_id||'main', now, now, now]
          );
        }
        return res.json({ ok: true });
      }

      if (req.method === 'DELETE') {
        const { id } = body;
        if (!id) return res.status(400).json({ error: 'id required' });
        await turso('DELETE FROM tasks WHERE id = ?', [id]);
        return res.json({ ok: true });
      }
    }

    // --- LABELS ---
    if (type === 'labels') {
      if (req.method === 'GET') {
        const result = await turso('SELECT name FROM labels ORDER BY name');
        return res.json({ labels: result.rows.map(r => r[0].value) });
      }
      if (req.method === 'POST') {
        const { label } = body;
        if (!label) return res.status(400).json({ error: 'label required' });
        await turso('INSERT OR IGNORE INTO labels (name) VALUES (?)', [label]);
        return res.json({ ok: true });
      }
      if (req.method === 'DELETE') {
        const { label } = body;
        if (!label) return res.status(400).json({ error: 'label required' });
        await turso('DELETE FROM labels WHERE name = ?', [label]);
        return res.json({ ok: true });
      }
    }

    // --- BOARDS ---
    if (type === 'boards') {
      if (req.method === 'GET') {
        // Archived boards are excluded unless ?include_archived=1
        const includeArchived = params.get('include_archived') === '1';
        const boards = await turso(includeArchived
          ? 'SELECT * FROM boards ORDER BY created ASC'
          : 'SELECT * FROM boards WHERE (archived = 0 OR archived IS NULL) ORDER BY created ASC');
        const statuses = await turso('SELECT * FROM board_statuses ORDER BY board_id, position ASC');
        const counts = await turso('SELECT board_id, COUNT(*) AS n FROM tasks GROUP BY board_id');
        const countMap = {};
        counts.rows.forEach(r => { countMap[r[0].value] = parseInt(r[1].value); });
        const boardList = boards.rows.map(row => rowToTask(boards.cols, row));
        const statusList = statuses.rows.map(row => rowToTask(statuses.cols, row));
        boardList.forEach(b => {
          b.archived = b.archived === '1';
          b.task_count = countMap[b.id] || 0; // includes archived tasks
          b.statuses = statusList.filter(s => s.board_id === b.id);
        });
        return res.json({ boards: boardList });
      }
      if (req.method === 'POST') {
        const { name, id } = body;
        // Archive / restore: { id, archived: true|false }
        if (id && typeof body.archived === 'boolean') {
          if (id === 'main') return res.status(400).json({ error: 'The main board cannot be archived' });
          const found = await turso('SELECT id FROM boards WHERE id = ?', [id]);
          if (!found.rows.length) return res.status(404).json({ error: 'Board not found' });
          await turso('UPDATE boards SET archived = ?, archived_at = ? WHERE id = ?',
            [body.archived ? 1 : 0, body.archived ? now : null, id]);
          return res.json({ ok: true, id, archived: body.archived });
        }
        if (!name) return res.status(400).json({ error: 'name required' });
        if (id) {
          const existing = await turso('SELECT id FROM boards WHERE id = ?', [id]);
          if (existing.rows.length) {
            // Rename existing board — cosmetic only, tasks reference board_id not name
            await turso('UPDATE boards SET name = ? WHERE id = ?', [name, id]);
            return res.json({ ok: true, id, renamed: true });
          }
        }
        const boardId = id || 'board-' + Date.now();
        await turso('INSERT OR IGNORE INTO boards (id, name, created) VALUES (?, ?, ?)', [boardId, name, now]);
        // Default statuses
        const defaults = [['Backlog','backlog',0],['In Progress','doing',1],['Done','done',2]];
        for (const [sname, slug, pos] of defaults) {
          await turso('INSERT OR IGNORE INTO board_statuses (id, board_id, name, slug, position) VALUES (?, ?, ?, ?, ?)',
            [`${boardId}-${slug}`, boardId, sname, slug, pos]);
        }
        return res.json({ ok: true, id: boardId });
      }
      if (req.method === 'DELETE') {
        // Permanent delete — archived boards only. { id, tasks: 'move'|'delete', move_to? }
        const { id, tasks: mode, move_to } = body;
        if (!id) return res.status(400).json({ error: 'id required' });
        if (id === 'main') return res.status(400).json({ error: 'The main board cannot be deleted' });
        const found = await turso('SELECT id, archived FROM boards WHERE id = ?', [id]);
        if (!found.rows.length) return res.status(404).json({ error: 'Board not found' });
        if (found.rows[0][1].value !== '1') return res.status(400).json({ error: 'Archive the board before deleting it' });
        if (mode !== 'move' && mode !== 'delete') return res.status(400).json({ error: "tasks must be 'move' or 'delete'" });
        let affected = 0;
        if (mode === 'move') {
          if (!move_to || move_to === id) return res.status(400).json({ error: 'move_to must be a different board' });
          const target = await turso('SELECT id FROM boards WHERE id = ? AND (archived = 0 OR archived IS NULL)', [move_to]);
          if (!target.rows.length) return res.status(400).json({ error: 'move_to must be an active board' });
          // Tasks keep their status and their own archived flag (UI columns are fixed; per-board statuses are spec-08)
          const r = await turso('UPDATE tasks SET board_id = ?, updated = ? WHERE board_id = ?', [move_to, now, id]);
          affected = r.affected_row_count || 0;
        } else {
          const r = await turso('DELETE FROM tasks WHERE board_id = ?', [id]);
          affected = r.affected_row_count || 0;
        }
        await turso('DELETE FROM board_statuses WHERE board_id = ?', [id]);
        await turso('DELETE FROM boards WHERE id = ?', [id]);
        return res.json({ ok: true, id, tasks: mode, affected });
      }
    }

    // --- ARCHIVE ---
    if (type === 'archive') {
      if (req.method === 'GET') {
        // List all archived tasks for this board
        const boardId = params.get('board_id') || 'main';
        const result = await turso('SELECT * FROM tasks WHERE board_id = ? AND archived = 1 ORDER BY status_updated DESC', [boardId]);
        const tasks = result.rows.map(row => rowToTask(result.cols, row));
        return res.json({ version: '1.0', tasks });
      }
      if (req.method === 'POST') {
        // Archive or unarchive a task
        const { id, archived } = body;
        if (!id) return res.status(400).json({ error: 'id required' });
        await turso('UPDATE tasks SET archived = ?, updated = ? WHERE id = ?', [archived ? 1 : 0, now, id]);
        return res.json({ ok: true });
      }
    }

    return res.status(400).json({ error: 'type must be tasks, labels, boards or archive' });

  } catch(e) {
    console.error('data.js error:', e.message, e.stack);
    return res.status(500).json({ error: e.message, stack: e.stack?.split('\n')[0] });
  }
}
