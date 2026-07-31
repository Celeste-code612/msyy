const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

// ===== 数据库选择 =====
const USE_PG = !!process.env.DATABASE_URL;

// ===== PostgreSQL 实现 =====
let pgPool = null;
async function getPgPool() {
  if (pgPool) return pgPool;
  pgPool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  // 建表
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS candidates (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      phone TEXT DEFAULT '',
      position TEXT DEFAULT '',
      position_group TEXT DEFAULT '',
      department TEXT DEFAULT '',
      resume_path TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      meeting_link TEXT DEFAULT '',
      status TEXT DEFAULT 'pending',
      book_token TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS slots (
      id SERIAL PRIMARY KEY,
      candidate_id INTEGER NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      time_slot TEXT NOT NULL,
      status TEXT DEFAULT 'available',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  return pgPool;
}

function pgQuery(text, params = []) {
  return pgPool.query(text, params);
}

function pgQAll(text, params = []) {
  return pgPool.query(text, params).then(r => r.rows);
}

function pgQOne(text, params = []) {
  return pgPool.query(text, params).then(r => r.rows[0] || null);
}

// ===== SQLite 实现 =====
const initSqlJs = require('sql.js');
const DB_PATH = path.join(__dirname, 'data.db');
let sqliteDb = null;

async function getSqliteDb() {
  if (sqliteDb) return sqliteDb;
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    sqliteDb = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    sqliteDb = new SQL.Database();
  }
  sqliteDb.run('PRAGMA journal_mode=WAL');
  sqliteDb.run(`CREATE TABLE IF NOT EXISTS candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    phone TEXT DEFAULT '',
    position TEXT DEFAULT '',
    position_group TEXT DEFAULT '',
    department TEXT DEFAULT '',
    resume_path TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    meeting_link TEXT DEFAULT '',
    status TEXT DEFAULT 'pending',
    book_token TEXT UNIQUE,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  sqliteDb.run(`CREATE TABLE IF NOT EXISTS slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    time_slot TEXT NOT NULL,
    status TEXT DEFAULT 'available',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
  saveSqliteDb();
  return sqliteDb;
}

function saveSqliteDb() {
  fs.writeFileSync(DB_PATH, Buffer.from(sqliteDb.export()));
}

function sqAll(sql, params = []) {
  const stmt = sqliteDb.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function sqOne(sql, params = []) {
  const rows = sqAll(sql, params);
  return rows[0] || null;
}

// ===== 统一数据库接口 =====
async function getDb() {
  if (USE_PG) { await getPgPool(); return pgPool; }
  else { await getSqliteDb(); return sqliteDb; }
}

function qAll(sql, params = []) {
  if (USE_PG) throw new Error('use await qAll for PG');
  return sqAll(sql, params);
}

function qOne(sql, params = []) {
  if (USE_PG) throw new Error('use await qOne for PG');
  return sqOne(sql, params);
}

async function aqAll(sql, params = []) {
  if (USE_PG) return pgQAll(sql, params);
  return sqAll(sql, params);
}

async function aqOne(sql, params = []) {
  if (USE_PG) return pgQOne(sql, params);
  return sqOne(sql, params);
}

async function aqRun(sql, params = []) {
  if (USE_PG) { await pgQuery(sql, params); }
  else { sqliteDb.run(sql, params); saveSqliteDb(); }
}

// ===== 中间件 =====
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `resume_${Date.now()}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 20 * 1024 * 1024 } });

// ===== 岗位分组 =====
const POSITIONS_IN_GROUP = {
  '技术岗': ['决策算法', '感控运控', '视觉感知'],
  '新媒体运营': ['新媒体运营'],
  '销售岗': ['销售专员', '销售助理'],
};

function getGroupFromPosition(position) {
  for (const [group, positions] of Object.entries(POSITIONS_IN_GROUP)) {
    if (positions.includes(position)) return group;
  }
  return null;
}

// ===== 工具 =====
function getTimeRangeForGroup(group) {
  // 技术岗面试时间 14:30-18:00，其他组保持 14:00-22:00
  if (group === '技术岗') return { startHour: 14, startMinute: 30, endHour: 18 };
  return { startHour: 14, startMinute: 0, endHour: 22 };
}

function generateTimeSlots(group) {
  const range = getTimeRangeForGroup(group);
  const slots = [];
  for (let h = range.startHour; h < range.endHour; h++) {
    for (let m = (h === range.startHour ? range.startMinute : 0); m < 60; m += 10) {
      const start = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      const endM = m + 10;
      const end = `${String(h + (endM >= 60 ? 1 : 0)).padStart(2, '0')}:${String(endM >= 60 ? 0 : endM).padStart(2, '0')}`;
      slots.push(`${start}-${end}`);
    }
  }
  return slots;
}
const TIME_SLOTS = generateTimeSlots();

function genToken() {
  return crypto.randomBytes(12).toString('hex');
}

// ===== API =====

// 岗位分组
app.get('/api/positions', (req, res) => {
  res.json(POSITIONS_IN_GROUP);
});

// 冲突检测
app.get('/api/booked-slots', async (req, res) => {
  await getDb();
  const { date, position } = req.query;
  const group = getGroupFromPosition(position);
  if (!group) return res.json([]);
  let rows;
  if (USE_PG) {
    const r = await pgQuery(
      `SELECT s.date, s.time_slot FROM slots s
       JOIN candidates c ON c.id = s.candidate_id
       WHERE s.status = 'booked' AND c.position_group = $1 AND s.date = $2`,
      [group, date]
    );
    rows = r.rows;
  } else {
    rows = sqAll(
      `SELECT s.date, s.time_slot FROM slots s
       JOIN candidates c ON c.id = s.candidate_id
       WHERE s.status = 'booked' AND c.position_group = ? AND s.date = ?`,
      [group, date]
    );
  }
  res.json(rows.map(b => ({ date: b.date, time_slot: b.time_slot })));
});

// 时间段（可按岗位分组过滤）
app.get('/api/timeslots', (req, res) => {
  const { group } = req.query;
  if (group) return res.json(generateTimeSlots(group));
  res.json(TIME_SLOTS);
});

// 候选人列表
app.get('/api/candidates', async (req, res) => {
  await getDb();
  let candidates;
  if (USE_PG) {
    const r = await pgQuery(`SELECT c.*,
      (SELECT COUNT(*) FROM slots WHERE candidate_id = c.id) as slot_count,
      (SELECT COUNT(*) FROM slots WHERE candidate_id = c.id AND status = 'booked') as booked_count
      FROM candidates c ORDER BY c.updated_at DESC`);
    candidates = r.rows;
    for (const c of candidates) {
      if (c.booked_count > 0) {
        const sr = await pgQuery('SELECT date, time_slot FROM slots WHERE candidate_id = $1 AND status = $2 LIMIT 1', [c.id, 'booked']);
        c.booked_slot = sr.rows[0] || null;
      } else {
        c.booked_slot = null;
      }
    }
  } else {
    candidates = sqAll(`SELECT c.*,
      (SELECT COUNT(*) FROM slots WHERE candidate_id = c.id) as slot_count,
      (SELECT COUNT(*) FROM slots WHERE candidate_id = c.id AND status = 'booked') as booked_count
      FROM candidates c ORDER BY c.updated_at DESC`);
    candidates = candidates.map(c => {
      let bookedSlot = null;
      if (c.booked_count > 0) {
        bookedSlot = sqOne('SELECT date, time_slot FROM slots WHERE candidate_id = ? AND status = "booked" LIMIT 1', [c.id]);
      }
      return { ...c, booked_slot: bookedSlot };
    });
  }
  res.json(candidates);
});

// 新增候选人
app.post('/api/candidates', async (req, res) => {
  await getDb();
  const { name, phone, position, department, notes } = req.body;
  const token = genToken();
  if (USE_PG) {
    const r = await pgQuery(
      `INSERT INTO candidates (name, phone, position, department, notes, book_token) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [name || '', phone || '', position || '', department || '', notes || '', token]
    );
    res.json({ success: true, id: r.rows[0].id, book_token: token });
  } else {
    sqliteDb.run(`INSERT INTO candidates (name, phone, position, department, notes, book_token) VALUES (?, ?, ?, ?, ?, ?)`,
      [name || '', phone || '', position || '', department || '', notes || '', token]);
    saveSqliteDb();
    const row = sqOne('SELECT id FROM candidates ORDER BY id DESC LIMIT 1');
    res.json({ success: true, id: row.id, book_token: token });
  }
});

// 更新候选人
app.put('/api/candidates/:id', async (req, res) => {
  await getDb();
  const { meeting_link, notes, status } = req.body;
  const fields = [];
  const params = [];

  if (meeting_link !== undefined) { fields.push(USE_PG ? `meeting_link=$${fields.length + 1}` : 'meeting_link=?'); params.push(meeting_link); }
  if (notes !== undefined) { fields.push(USE_PG ? `notes=$${fields.length + 1}` : 'notes=?'); params.push(notes); }
  if (status !== undefined) { fields.push(USE_PG ? `status=$${fields.length + 1}` : 'status=?'); params.push(status); }

  if (fields.length === 0) return res.status(400).json({ error: '没有要更新的内容' });

  if (USE_PG) {
    fields.push(`updated_at=NOW()`);
    params.push(req.params.id);
    await pgQuery(`UPDATE candidates SET ${fields.join(',')} WHERE id=$${params.length}`, params);
  } else {
    fields.push(`updated_at=datetime('now','localtime')`);
    params.push(req.params.id);
    sqliteDb.run(`UPDATE candidates SET ${fields.join(',')} WHERE id=?`, params);
    saveSqliteDb();
  }
  res.json({ success: true });
});

// 上传简历
app.post('/api/candidates/:id/resume', upload.single('file'), async (req, res) => {
  await getDb();
  if (!req.file) return res.status(400).json({ error: '请选择文件' });
  if (USE_PG) {
    await pgQuery(`UPDATE candidates SET resume_path=$1, updated_at=NOW() WHERE id=$2`, [req.file.filename, req.params.id]);
  } else {
    sqliteDb.run(`UPDATE candidates SET resume_path=?, updated_at=datetime('now','localtime') WHERE id=?`, [req.file.filename, req.params.id]);
    saveSqliteDb();
  }
  res.json({ success: true, filename: req.file.filename });
});

// 下载简历
app.get('/api/candidates/:id/resume', async (req, res) => {
  await getDb();
  let c;
  if (USE_PG) {
    const r = await pgQuery('SELECT resume_path FROM candidates WHERE id=$1', [req.params.id]);
    c = r.rows[0];
  } else {
    c = sqOne('SELECT resume_path FROM candidates WHERE id=?', [req.params.id]);
  }
  if (!c || !c.resume_path) return res.status(404).json({ error: '暂无简历' });
  const fp = path.join(uploadsDir, c.resume_path);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: '文件不存在' });
  res.download(fp);
});

// 获取候选人的时间段
app.get('/api/candidates/:id/slots', async (req, res) => {
  await getDb();
  let rows;
  if (USE_PG) {
    const r = await pgQuery('SELECT * FROM slots WHERE candidate_id=$1 ORDER BY date, time_slot', [req.params.id]);
    rows = r.rows;
  } else {
    rows = sqAll('SELECT * FROM slots WHERE candidate_id=? ORDER BY date, time_slot', [req.params.id]);
  }
  res.json(rows);
});

// 设置候选人的时间段
app.post('/api/candidates/:id/slots', async (req, res) => {
  await getDb();
  const { dates, time_slots } = req.body;
  if (!dates || !time_slots || dates.length === 0 || time_slots.length === 0) {
    return res.status(400).json({ error: '请选择日期和时间段' });
  }
  const cid = req.params.id;

  if (USE_PG) {
    await pgQuery(`DELETE FROM slots WHERE candidate_id=$1 AND status='available'`, [cid]);
    for (const date of dates) {
      for (const ts of time_slots) {
        await pgQuery(`INSERT INTO slots (candidate_id, date, time_slot) VALUES ($1, $2, $3)`, [cid, date, ts]);
      }
    }
    await pgQuery(`UPDATE candidates SET status='slots_ready', updated_at=NOW() WHERE id=$1`, [cid]);
  } else {
    sqliteDb.run('DELETE FROM slots WHERE candidate_id=? AND status="available"', [cid]);
    const insert = sqliteDb.prepare('INSERT INTO slots (candidate_id, date, time_slot) VALUES (?, ?, ?)');
    for (const date of dates) {
      for (const ts of time_slots) {
        insert.bind([cid, date, ts]);
        insert.step();
        insert.reset();
      }
    }
    sqliteDb.run("UPDATE candidates SET status='slots_ready', updated_at=datetime('now','localtime') WHERE id=?", [cid]);
    saveSqliteDb();
  }
  res.json({ success: true });
});

// 硬删除候选人
app.delete('/api/candidates/:id', async (req, res) => {
  await getDb();
  if (USE_PG) {
    const r = await pgQuery('SELECT id FROM candidates WHERE id=$1', [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ error: '候选人不存在' });
    await pgQuery('DELETE FROM candidates WHERE id=$1', [req.params.id]);
  } else {
    const c = sqOne('SELECT id FROM candidates WHERE id=?', [req.params.id]);
    if (!c) return res.status(404).json({ error: '候选人不存在' });
    sqliteDb.run('DELETE FROM slots WHERE candidate_id=?', [req.params.id]);
    sqliteDb.run('DELETE FROM candidates WHERE id=?', [req.params.id]);
    saveSqliteDb();
  }
  res.json({ success: true });
});

// 删除时间段
app.delete('/api/slots/:id', async (req, res) => {
  await getDb();
  if (USE_PG) {
    await pgQuery(`DELETE FROM slots WHERE id=$1 AND status='available'`, [req.params.id]);
  } else {
    sqliteDb.run('DELETE FROM slots WHERE id=? AND status="available"', [req.params.id]);
    saveSqliteDb();
  }
  res.json({ success: true });
});

// ===== 预约页面 API =====

// 获取预约信息
app.get('/api/booking/:token', async (req, res) => {
  await getDb();
  let c;
  if (USE_PG) {
    const r = await pgQuery('SELECT id, name, position, department, meeting_link, status FROM candidates WHERE book_token=$1', [req.params.token]);
    c = r.rows[0];
  } else {
    c = sqOne('SELECT id, name, position, department, meeting_link, status FROM candidates WHERE book_token=?', [req.params.token]);
  }
  if (!c) return res.status(404).json({ error: '链接无效' });

  let myBooking = null;
  if (c.status === 'booked' || c.status === 'completed') {
    if (USE_PG) {
      const r = await pgQuery('SELECT date, time_slot FROM slots WHERE candidate_id=$1 AND status=$2 LIMIT 1', [c.id, 'booked']);
      myBooking = r.rows[0] || null;
    } else {
      myBooking = sqOne('SELECT date, time_slot FROM slots WHERE candidate_id=? AND status="booked" LIMIT 1', [c.id]);
    }
  }

  res.json({
    position: c.position || '',
    department: c.department || '',
    candidate_name: c.name || '',
    meeting_link: c.meeting_link || '',
    status: c.status,
    my_booking: myBooking
  });
});

// 预约提交
app.post('/api/booking/:token', upload.single('resume'), async (req, res) => {
  await getDb();
  const { name, phone, position, department, date, time_slot } = req.body;
  if (!name) return res.status(400).json({ error: '请填写姓名' });
  if (!date || !time_slot) return res.status(400).json({ error: '请选择日期和时间' });

  let c;
  if (USE_PG) {
    const r = await pgQuery('SELECT id, status FROM candidates WHERE book_token=$1', [req.params.token]);
    c = r.rows[0];
  } else {
    c = sqOne('SELECT id, status FROM candidates WHERE book_token=?', [req.params.token]);
  }
  if (!c) return res.status(404).json({ error: '链接无效' });
  if (c.status === 'booked' || c.status === 'completed') return res.status(400).json({ error: '您已预约过了' });

  // 同组冲突检测
  let detectedGroup = null;
  if (position) {
    detectedGroup = getGroupFromPosition(position);
    if (detectedGroup) {
      let conflict;
      if (USE_PG) {
        const r = await pgQuery(
          `SELECT c.name FROM slots s JOIN candidates c ON c.id = s.candidate_id
           WHERE s.status = 'booked' AND c.position_group = $1 AND s.date = $2 AND s.time_slot = $3`,
          [detectedGroup, date, time_slot]
        );
        conflict = r.rows[0];
      } else {
        conflict = sqOne(
          `SELECT c.name FROM slots s JOIN candidates c ON c.id = s.candidate_id
           WHERE s.status = 'booked' AND c.position_group = ? AND s.date = ? AND s.time_slot = ?`,
          [detectedGroup, date, time_slot]
        );
      }
      if (conflict) {
        return res.status(409).json({ error: `该时间段已被同组（${detectedGroup}）的其他应聘者预约，请选择其他时间` });
      }
    }
  }

  let resumePath = '';
  if (req.file) resumePath = req.file.filename;

  if (USE_PG) {
    await pgQuery(
      `UPDATE candidates SET name=$1, phone=$2, position=$3, position_group=$4, department=$5, resume_path=$6, status='booked', updated_at=NOW() WHERE id=$7`,
      [name, phone || '', position || '', detectedGroup || '', department || '', resumePath, c.id]
    );
    await pgQuery(`INSERT INTO slots (candidate_id, date, time_slot, status) VALUES ($1, $2, $3, 'booked')`, [c.id, date, time_slot]);
    const r2 = await pgQuery('SELECT meeting_link, position, department FROM candidates WHERE id=$1', [c.id]);
    const c2 = r2.rows[0];
    res.json({ success: true, date, time_slot, position: c2.position || '', department: c2.department || '', meeting_link: c2.meeting_link || '' });
  } else {
    sqliteDb.run(`UPDATE candidates SET name=?, phone=?, position=?, position_group=?, department=?, resume_path=?, status="booked", updated_at=datetime('now','localtime') WHERE id=?`,
      [name, phone || '', position || '', detectedGroup || '', department || '', resumePath, c.id]);
    sqliteDb.run('INSERT INTO slots (candidate_id, date, time_slot, status) VALUES (?, ?, ?, "booked")', [c.id, date, time_slot]);
    saveSqliteDb();
    const c2 = sqOne('SELECT meeting_link, position, department FROM candidates WHERE id=?', [c.id]);
    res.json({ success: true, date, time_slot, position: c2.position || '', department: c2.department || '', meeting_link: c2.meeting_link || '' });
  }
});

// 获取预约链接
app.get('/api/candidates/:id/link', async (req, res) => {
  await getDb();
  let c;
  if (USE_PG) {
    const r = await pgQuery('SELECT book_token FROM candidates WHERE id=$1', [req.params.id]);
    c = r.rows[0];
  } else {
    c = sqOne('SELECT book_token FROM candidates WHERE id=?', [req.params.id]);
  }
  if (!c) return res.status(404).json({ error: '候选人不存在' });
  res.json({ token: c.book_token, url: `/book?token=${c.book_token}` });
});

// ===== 前端 =====
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/book', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'book.html'));
});

// ===== 启动 =====
async function start() {
  await getDb();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n  ✨ 面试工作平台已启动`);
    console.log(`  📍 http://localhost:${PORT}`);
    console.log(`  📦 数据库: ${USE_PG ? 'PostgreSQL' : 'SQLite'}\n`);
  });
}

start().catch(err => {
  console.error('启动失败:', err);
  process.exit(1);
});
