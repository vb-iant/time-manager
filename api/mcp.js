const REPO = 'vb-iant/time-manager';
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/main`;
const API_BASE = `https://api.github.com/repos/${REPO}/contents`;
async function turso(sql, args = []) {
  const TURSO_URL = (process.env.TURSO_URL || '').replace('libsql://', 'https://');
  const TURSO_TOKEN = process.env.TURSO_TOKEN;
  const res = await fetch(`${TURSO_URL}/v2/pipeline`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${TURSO_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [
      { type: 'execute', stmt: { sql, args: args.map(v => {
        if (v === null) return { type: 'null' };
        if (typeof v === 'number') return { type: 'integer', value: String(v) };
        return { type: 'text', value: String(v) };
      })}},
      { type: 'close' }
    ]})
  });
  const data = await res.json();
  if (data.results?.[0]?.type === 'error') throw new Error(data.results[0].error.message);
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

async function githubRead(path) {
  const res = await fetch(`${RAW_BASE}/${path}?t=${Date.now()}`);
  if (!res.ok) throw new Error(`Not found: ${path}`);
  return res.text();
}

async function githubWrite(path, content) {
  const TOKEN = process.env.GITHUB_TOKEN;
  const api = `${API_BASE}/${path}`;
  let sha;
  const check = await fetch(api, { headers: { Authorization: `token ${TOKEN}` } });
  if (check.ok) sha = (await check.json()).sha;
  const encoded = btoa(unescape(encodeURIComponent(content)));
  const body = { message: `MCP update: ${path}`, content: encoded };
  if (sha) body.sha = sha;
  const res = await fetch(api, {
    method: 'PUT',
    headers: { Authorization: `token ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!data.content) throw new Error(data.message || 'Write failed');
  return data.content.sha;
}

async function resolveBoardId(input) {
  if (!input) return { id: 'main', all: false };
  if (String(input).toLowerCase() === 'all') return { id: null, all: true };
  const result = await turso('SELECT id, name, archived FROM boards');
  const boards = result.rows.map(row => ({ id: row[0].value, name: row[1].value, archived: row[2].value === '1' }));
  const exact = boards.find(b => b.id === input);
  if (exact) return { id: exact.id, name: exact.name, archived: exact.archived, all: false };
  const byName = boards.find(b => b.name.toLowerCase() === String(input).toLowerCase());
  if (byName) return { id: byName.id, name: byName.name, archived: byName.archived, all: false };
  const available = boards.map(b => `${b.id} (${b.name}${b.archived ? ', archived' : ''})`).join(', ');
  throw new Error(`Board not found: "${input}". Available boards: ${available}`);
}

const TOOLS = [
  { name: 'get_now', description: 'Get the current date, time and day of week from the server', inputSchema: { type: 'object', properties: {}, required: [] } },
  { name: 'get_readme', description: 'Returns a capability reference for CTRL: the data model, full tool list, and key conventions. Call this first if you have not already done so this session and the user asks you to do anything with CTRL.', inputSchema: { type: 'object', properties: {}, required: [] } },
  { name: 'get_tasks', description: 'Get tasks from CTRL with optional filters. Use filters to reduce data — avoid fetching all tasks unless necessary.', inputSchema: { type: 'object', properties: {
    board_id: { type: 'string', description: 'Filter by board ID, board name (case-insensitive), or "all" for tasks across every board. Defaults to "main" if not specified. Call get_boards first if resolving a name you are unsure of.' },
    status: { type: 'string', description: 'Filter by status or comma-separated statuses e.g. "today" or "today,doing,blocked"' },
    label: { type: 'string', description: 'Filter by label e.g. "Business Development"' },
    scheduled_on: { type: 'string', description: 'Filter by exact scheduled date YYYY-MM-DD' },
    scheduled_from: { type: 'string', description: 'Filter tasks scheduled on or after this date YYYY-MM-DD' },
    scheduled_to: { type: 'string', description: 'Filter tasks scheduled on or before this date YYYY-MM-DD' },
    status_updated_from: { type: 'string', description: 'Filter tasks whose status last changed on or after this date YYYY-MM-DD. Combine with status to find e.g. what was completed in a date range.' },
    status_updated_to: { type: 'string', description: 'Filter tasks whose status last changed on or before this date YYYY-MM-DD. Combine with status to find e.g. what was completed in a date range.' },
    archived: { type: 'boolean', description: 'Defaults to false (excludes archived tasks, matching the UI). Set true to see ONLY archived tasks.' },
    limit: { type: 'number', description: 'Max number of tasks to return (default 100)' }
  }, required: [] } },
  { name: 'add_task', description: 'Add a single new task', inputSchema: { type: 'object', properties: {
    title: { type: 'string' }, notes: { type: 'string' },
    status: { type: 'string', description: 'backlog | scheduled | today | doing | blocked | done. Defaults to backlog.' },
    priority: { type: 'string', description: 'High | Medium | Low' },
    duration: { type: 'number', description: 'Minutes' },
    label: { type: 'string' }, scheduled_on: { type: 'string', description: 'YYYY-MM-DD' },
    due: { type: 'string', description: 'YYYY-MM-DD' }, recurring: { type: 'boolean' },
    crm_contact_id: { type: 'string' }, external_system: { type: 'string' }, external_task_id: { type: 'string' },
    board_id: { type: 'string', description: 'Board to add task to, defaults to main' }
  }, required: ['title'] }},
  { name: 'update_task', description: 'Update a single task by id — only fields provided will change', inputSchema: { type: 'object', properties: {
    id: { type: 'string' }, title: { type: 'string' }, notes: { type: 'string' },
    status: { type: 'string' }, priority: { type: 'string' }, duration: { type: 'number' },
    label: { type: 'string' }, scheduled_on: { type: 'string' }, due: { type: 'string' },
    recurring: { type: 'boolean' }, crm_contact_id: { type: 'string' },
    external_system: { type: 'string' }, external_task_id: { type: 'string' },
    board_id: { type: 'string', description: 'Move task to a different board' },
    archived: { type: 'boolean', description: 'Set true to archive the task, false to restore it' }
  }, required: ['id'] }},
  { name: 'delete_task', description: 'Delete a task by id', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }},
  { name: 'find_task_by_external_id', description: 'Find a CTRL task by external system and task ID. Returns task or null.', inputSchema: { type: 'object', properties: { external_system: { type: 'string' }, external_task_id: { type: 'string' } }, required: ['external_system', 'external_task_id'] }},
  { name: 'find_tasks_by_crm_contact', description: 'Find all CTRL tasks linked to a CRM contact ID', inputSchema: { type: 'object', properties: { crm_contact_id: { type: 'string' } }, required: ['crm_contact_id'] }},
  { name: 'get_boards', description: 'Get all active boards with their statuses. Archived boards are excluded unless include_archived is true.', inputSchema: { type: 'object', properties: {
    include_archived: { type: 'boolean', description: 'Include archived boards (each has archived: true and archived_at)' }
  }, required: [] } },
  { name: 'create_board', description: 'Create a new board', inputSchema: { type: 'object', properties: {
    name: { type: 'string', description: 'Board name' },
    label: { type: 'string', description: 'Optional label to filter tasks for this board' }
  }, required: ['name'] } },
  { name: 'update_board', description: 'Rename a board. Purely cosmetic — tasks reference the board by id, not name, so this is safe.', inputSchema: { type: 'object', properties: {
    id: { type: 'string', description: 'Board ID or current name (case-insensitive) — call get_boards first if unsure' },
    name: { type: 'string', description: 'New board name' }
  }, required: ['id', 'name'] } },
  { name: 'archive_board', description: 'Archive a board. Reversible: the board and its tasks are hidden from board lists and "all" queries, but nothing is changed or deleted. The main board cannot be archived.', inputSchema: { type: 'object', properties: {
    id: { type: 'string', description: 'Board ID or name (case-insensitive)' }
  }, required: ['id'] } },
  { name: 'restore_board', description: 'Restore an archived board, exactly as it was.', inputSchema: { type: 'object', properties: {
    id: { type: 'string', description: 'Board ID or name (case-insensitive) — use get_boards with include_archived to find it' }
  }, required: ['id'] } },
  { name: 'delete_board', description: 'PERMANENTLY delete a board. Cannot be undone. The board must already be archived. Only call when Ian has explicitly asked to delete it and said what to do with its tasks.', inputSchema: { type: 'object', properties: {
    id: { type: 'string', description: 'Board ID or name (case-insensitive)' },
    tasks: { type: 'string', enum: ['move', 'delete'], description: 'What happens to ALL tasks on the board (including archived ones): move them to another board, or delete them permanently' },
    move_to: { type: 'string', description: 'Required when tasks is "move": active board ID or name to move tasks to' },
    confirm_name: { type: 'string', description: 'Must exactly match the board\'s current name (case-sensitive)' }
  }, required: ['id', 'tasks', 'confirm_name'] } },
  { name: 'get_labels', description: 'Get all task labels', inputSchema: { type: 'object', properties: {}, required: [] }},
  { name: 'add_label', description: 'Add a new label', inputSchema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] }},
  { name: 'delete_label', description: 'Delete a label', inputSchema: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'] }},
  { name: 'get_plan', description: 'Read a daily plan, weekly plan or reflection file', inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'e.g. daily/2026-06-25.md' } }, required: ['path'] }},
  { name: 'save_plan', description: 'Write a daily plan, weekly plan or reflection markdown file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] }},
  { name: 'list_plans', description: 'List available plan files in a folder', inputSchema: { type: 'object', properties: { folder: { type: 'string', description: 'daily | weekly | reflections' } }, required: ['folder'] }}
];

async function callTool(name, args) {
  const now = new Date().toISOString();

  if (name === 'get_now') {
    const now = new Date();
    return JSON.stringify({
      iso: now.toISOString(),
      date: now.toISOString().slice(0, 10),
      time: now.toTimeString().slice(0, 8),
      day: now.toLocaleDateString('en-GB', { weekday: 'long' }),
      datetime: now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' ' + now.toTimeString().slice(0, 5) + ' UTC'
    });
  }
  if (name === 'get_tasks') {
    const conditions = [];
    const params = [];
    let userFiltered = false;

    const resolvedBoard = await resolveBoardId(args.board_id);
    if (!resolvedBoard.all) {
      conditions.push('board_id = ?');
      params.push(resolvedBoard.id);
    } else {
      // "all" excludes tasks on archived boards
      conditions.push('board_id NOT IN (SELECT id FROM boards WHERE archived = 1)');
    }

    if (args.status) {
      const statuses = args.status.split(',').map(s => s.trim());
      if (statuses.length === 1) {
        conditions.push('status = ?');
        params.push(statuses[0]);
      } else {
        conditions.push(`status IN (${statuses.map(() => '?').join(',')})`);
        params.push(...statuses);
      }
      userFiltered = true;
    }
    if (args.label) {
      conditions.push('label = ?');
      params.push(args.label);
      userFiltered = true;
    }
    if (args.scheduled_on) {
      conditions.push('scheduled_on = ?');
      params.push(args.scheduled_on);
      userFiltered = true;
    }
    if (args.scheduled_from) {
      conditions.push('scheduled_on >= ?');
      params.push(args.scheduled_from);
      userFiltered = true;
    }
    if (args.scheduled_to) {
      conditions.push('scheduled_on <= ?');
      params.push(args.scheduled_to);
      userFiltered = true;
    }
    if (args.status_updated_from) {
      conditions.push('status_updated >= ?');
      params.push(args.status_updated_from);
      userFiltered = true;
    }
    if (args.status_updated_to) {
      conditions.push('status_updated <= ?');
      params.push(args.status_updated_to + 'T23:59:59.999Z');
      userFiltered = true;
    }
    if (args.archived) {
      conditions.push('archived = 1');
      userFiltered = true;
    } else {
      conditions.push('archived = 0');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = args.limit ? `LIMIT ${parseInt(args.limit)}` : 'LIMIT 100';
    const sql = `SELECT * FROM tasks ${where} ORDER BY created DESC ${limit}`;

    const result = await turso(sql, params);
    const tasks = result.rows.map(row => rowToTask(result.cols, row));
    return JSON.stringify({ version: '1.0', tasks, count: tasks.length, filtered: userFiltered }, null, 2);
  }

  if (name === 'add_task') {
    const id = 'tm-' + Date.now();
    const resolvedBoard = await resolveBoardId(args.board_id);
    if (resolvedBoard.all) throw new Error('board_id cannot be "all" when adding a task — specify a real board.');
    if (resolvedBoard.archived) throw new Error(`Board "${resolvedBoard.name}" is archived — restore it first (restore_board) or pick another board.`);
    await turso(
      'INSERT INTO tasks (id, title, notes, status, priority, duration, label, scheduled_on, due, recurring, crm_contact_id, external_system, external_task_id, board_id, created, updated, status_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, args.title, args.notes||null, args.status||'backlog', args.priority||null, args.duration||null, args.label||null, args.scheduled_on||null, args.due||null, args.recurring?1:0, args.crm_contact_id||null, args.external_system||null, args.external_task_id||null, resolvedBoard.id, now, now, now]
    );
    return `Task added: "${args.title}" (id: ${id})`;
  }

  if (name === 'update_task') {
    const existing = await turso('SELECT * FROM tasks WHERE id = ?', [args.id]);
    if (!existing.rows.length) throw new Error(`Task not found: ${args.id}`);
    const task = rowToTask(existing.cols, existing.rows[0]);
    const prevStatus = task.status;

    if (args.board_id !== undefined) {
      const resolvedBoard = await resolveBoardId(args.board_id);
      if (resolvedBoard.all) throw new Error('board_id cannot be "all" when updating a task — specify a real board.');
      if (resolvedBoard.archived) throw new Error(`Board "${resolvedBoard.name}" is archived — restore it first (restore_board) or pick another board.`);
      args.board_id = resolvedBoard.id;
    }

    const fields = ['title', 'notes', 'priority', 'duration', 'label', 'scheduled_on', 'due', 'crm_contact_id', 'external_system', 'external_task_id', 'board_id'];
    const updates = ['updated = ?'];
    const values = [now];
    for (const f of fields) {
      if (args[f] !== undefined) { updates.push(`${f} = ?`); values.push(args[f]); }
    }
    if (args.status !== undefined) {
      updates.push('status = ?'); values.push(args.status || 'backlog');
      if (args.status !== prevStatus) { updates.push('status_updated = ?'); values.push(now); }
    }
    if (args.recurring !== undefined) { updates.push('recurring = ?'); values.push(args.recurring ? 1 : 0); }
    if (args.archived !== undefined) { updates.push('archived = ?'); values.push(args.archived ? 1 : 0); }
    values.push(args.id);
    await turso(`UPDATE tasks SET ${updates.join(', ')} WHERE id = ?`, values);

    if (args.status === 'done' && prevStatus !== 'done' && task.recurring) {
      const base = task.scheduled_on || now.slice(0, 10);
      const next = new Date(base + 'T12:00:00');
      next.setDate(next.getDate() + 7);
      const nextDate = next.toISOString().slice(0, 10);
      await turso(
        "INSERT INTO tasks (id, title, notes, status, priority, duration, label, scheduled_on, due, recurring, crm_contact_id, external_system, external_task_id, created, updated, status_updated) VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)",
        ['tm-' + Date.now(), task.title, task.notes, task.priority, task.duration, task.label, nextDate, task.due ? nextDate : null, task.crm_contact_id, task.external_system, task.external_task_id, now, now, now]
      );
    }
    const updated = await turso('SELECT title FROM tasks WHERE id = ?', [args.id]);
    return `Task updated: "${updated.rows[0][0].value}" (id: ${args.id})`;
  }

  if (name === 'delete_task') {
    const existing = await turso('SELECT title FROM tasks WHERE id = ?', [args.id]);
    if (!existing.rows.length) throw new Error(`Task not found: ${args.id}`);
    const title = existing.rows[0][0].value;
    await turso('DELETE FROM tasks WHERE id = ?', [args.id]);
    return `Task deleted: "${title}" (id: ${args.id})`;
  }

  if (name === 'find_task_by_external_id') {
    const result = await turso('SELECT * FROM tasks WHERE external_system = ? AND external_task_id = ? LIMIT 1', [args.external_system, args.external_task_id]);
    return result.rows.length ? JSON.stringify(rowToTask(result.cols, result.rows[0]), null, 2) : 'null';
  }

  if (name === 'find_tasks_by_crm_contact') {
    const result = await turso('SELECT * FROM tasks WHERE crm_contact_id = ?', [args.crm_contact_id]);
    return JSON.stringify(result.rows.map(row => rowToTask(result.cols, row)), null, 2);
  }

  if (name === 'get_boards') {
    const result = await turso(args.include_archived
      ? 'SELECT * FROM boards ORDER BY created ASC'
      : 'SELECT * FROM boards WHERE (archived = 0 OR archived IS NULL) ORDER BY created ASC');
    const boards = result.rows.map(row => rowToTask(result.cols, row));
    boards.forEach(b => { b.archived = b.archived === '1'; });
    // Get statuses for each board
    const statusResult = await turso('SELECT * FROM board_statuses ORDER BY board_id, position ASC');
    const statuses = statusResult.rows.map(row => rowToTask(statusResult.cols, row));
    boards.forEach(b => { b.statuses = statuses.filter(s => s.board_id === b.id); });
    return JSON.stringify(boards, null, 2);
  }

  if (name === 'create_board') {
    const id = 'board-' + Date.now();
    const now = new Date().toISOString();
    await turso('INSERT INTO boards (id, name, created) VALUES (?, ?, ?)', [id, args.name, now]);
    // Clone default statuses from main board
    const defaultStatuses = ['backlog', 'doing', 'done'];
    const statusNames = { backlog: 'Backlog', doing: 'In Progress', done: 'Done' };
    for (let i = 0; i < defaultStatuses.length; i++) {
      const slug = defaultStatuses[i];
      await turso('INSERT INTO board_statuses (id, board_id, name, slug, position) VALUES (?, ?, ?, ?, ?)',
        [`${id}-${slug}`, id, statusNames[slug], slug, i]);
    }
    return `Board created: "${args.name}" (id: ${id})`;
  }

  if (name === 'update_board') {
    const resolved = await resolveBoardId(args.id);
    if (resolved.all) throw new Error('Cannot rename "all" — specify a real board.');
    await turso('UPDATE boards SET name = ? WHERE id = ?', [args.name, resolved.id]);
    return `Board renamed to "${args.name}" (id: ${resolved.id})`;
  }

  if (name === 'archive_board' || name === 'restore_board') {
    const archiving = name === 'archive_board';
    const resolved = await resolveBoardId(args.id);
    if (resolved.all) throw new Error('Specify a real board, not "all".');
    if (resolved.id === 'main') throw new Error('The main board cannot be archived.');
    if (archiving && resolved.archived) return `Board "${resolved.name}" is already archived.`;
    if (!archiving && !resolved.archived) return `Board "${resolved.name}" is not archived.`;
    await turso('UPDATE boards SET archived = ?, archived_at = ? WHERE id = ?', [archiving ? 1 : 0, archiving ? now : null, resolved.id]);
    return archiving
      ? `Board "${resolved.name}" archived (id: ${resolved.id}). Its tasks are hidden but untouched — restore_board brings it back.`
      : `Board "${resolved.name}" restored (id: ${resolved.id}).`;
  }

  if (name === 'delete_board') {
    const resolved = await resolveBoardId(args.id);
    if (resolved.all) throw new Error('Specify a real board, not "all".');
    if (resolved.id === 'main') throw new Error('The main board cannot be deleted.');
    if (!resolved.archived) throw new Error(`Board "${resolved.name}" must be archived (archive_board) before it can be deleted.`);
    if (args.confirm_name !== resolved.name) throw new Error(`confirm_name must exactly match the board name: "${resolved.name}".`);
    if (args.tasks !== 'move' && args.tasks !== 'delete') throw new Error('tasks must be "move" or "delete".');
    let affected = 0;
    let target = null;
    if (args.tasks === 'move') {
      if (!args.move_to) throw new Error('move_to is required when tasks is "move".');
      target = await resolveBoardId(args.move_to);
      if (target.all || target.archived || target.id === resolved.id) throw new Error('move_to must be a different, active board.');
      const r = await turso('UPDATE tasks SET board_id = ?, updated = ? WHERE board_id = ?', [target.id, now, resolved.id]);
      affected = r.affected_row_count || 0;
    } else {
      const r = await turso('DELETE FROM tasks WHERE board_id = ?', [resolved.id]);
      affected = r.affected_row_count || 0;
    }
    await turso('DELETE FROM board_statuses WHERE board_id = ?', [resolved.id]);
    await turso('DELETE FROM boards WHERE id = ?', [resolved.id]);
    return args.tasks === 'move'
      ? `Board "${resolved.name}" permanently deleted. ${affected} task(s) moved to "${target.name}".`
      : `Board "${resolved.name}" permanently deleted, along with ${affected} task(s).`;
  }

  if (name === 'get_labels') {
    const result = await turso('SELECT name FROM labels ORDER BY name');
    return JSON.stringify({ labels: result.rows.map(r => r[0].value) }, null, 2);
  }

  if (name === 'add_label') {
    await turso('INSERT OR IGNORE INTO labels (name) VALUES (?)', [args.label]);
    return `Label added: "${args.label}"`;
  }

  if (name === 'delete_label') {
    await turso('DELETE FROM labels WHERE name = ?', [args.label]);
    return `Label deleted: "${args.label}"`;
  }

  if (name === 'get_readme') {
    return await githubRead('CTRL-README.md');
  }

  if (name === 'get_plan') {
    return await githubRead(args.path);
  }

  if (name === 'save_plan') {
    const allowed = ['daily/', 'weekly/', 'reflections/'];
    if (!allowed.some(p => args.path.startsWith(p))) throw new Error('Path not permitted');
    await githubWrite(args.path, args.content);
    return `Saved ${args.path}`;
  }

  if (name === 'list_plans') {
    const TOKEN = process.env.GITHUB_TOKEN;
    const res = await fetch(`${API_BASE}/${args.folder}`, { headers: { Authorization: `token ${TOKEN}` } });
    if (!res.ok) return 'No files found.';
    const files = await res.json();
    return files.filter(f => f.name.endsWith('.md')).map(f => f.name).sort().reverse().join('\n');
  }

  throw new Error(`Unknown tool: ${name}`);
}

export default async function handler(req) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
    'Content-Type': 'application/json'
  };

  if (req.method === 'OPTIONS') return new Response(null, { status: 200, headers });
  if (req.method === 'GET') return new Response(JSON.stringify({ status: 'ok', store: 'turso' }), { headers });
  if (req.method !== 'POST') return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers });

  let body;
  try { body = await req.json(); } catch(e) {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers });
  }

  const { method, params, id } = body;

  if (method === 'notifications/initialized') return new Response(null, { status: 202, headers });

  if (method === 'initialize') {
    return new Response(JSON.stringify({
      jsonrpc: '2.0', id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'ctrl', version: '2.0.0' } }
    }), { headers });
  }

  if (method === 'tools/list') {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: TOOLS } }), { headers });
  }

  if (method === 'tools/call') {
    try {
      const result = await callTool(params.name, params.arguments || {});
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: result }] } }), { headers });
    } catch(e) {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: e.message } }), { headers });
    }
  }

  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }), { status: 404, headers });
}

export const config = { runtime: 'edge' };

