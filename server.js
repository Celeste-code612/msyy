const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const initSqlJs = require('sql.js');

const app = express();
const PORT = process.env.PORT || 3000;

// ===== 数据库 =====
const DB_PATH = path.join(__dirname, 'data.db');
let db = null;

async function getDb() {
  if (db) return db;
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }
  db.run('PRAGMA journal_mode=WAL');
  initTables();
  saveDb();
  return db;
}

function saveDb() {
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}

function qAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function qOne(sql, params = []) {
  const rows = qAll(sql, params);
  return rows[0] || null;
}

function initTables() {
  db.run(`CREATE TABLE IF NOT EXISTS candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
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

  db.run(`CREATE TABLE IF NOT EXISTS slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    time_slot TEXT NOT NULL,
    status TEXT DEFAULT 'available',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`);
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

// ===== 岗位分组（同组人面试时间不能冲突） =====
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
function generateTimeSlots() {
  const slots = [];
  for (let h = 14; h < 22; h++) {
    for (let m = 0; m < 60; m += 10) {
      const start = `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
      const endM = m + 10;
      const end = `${String(h + (endM >= 60 ? 1 : 0)).padStart(2,'0')}:${String(endM >= 60 ? 0 : endM).padStart(2,'0')}`;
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

// 获取所有岗位分组
app.get('/api/positions', (req, res) => {
  res.json(POSITIONS_IN_GROUP);
});

// 获取已预约的时间（用于冲突检测）
app.get('/api/booked-slots', async (req, res) => {
  await getDb();
  const { date, position } = req.query;
  const group = getGroupFromPosition(position);
  if (!group) return res.json([]);
  const booked = qAll(
    `SELECT s.date, s.time_slot FROM slots s
     JOIN candidates c ON c.id = s.candidate_id
     WHERE s.status = 'booked' AND c.position_group = ? AND s.date = ?`,
    [group, date]
  );
  res.json(booked.map(b => ({ date: b.date, time_slot: b.time_slot })));
});

// 获取可用时间段
app.get('/api/timeslots', (req, res) => {
  res.json(TIME_SLOTS);
});

// 候选人列表
app.get('/api/candidates', async (req, res) => {
  await getDb();
  const candidates = qAll(`SELECT c.*,
    (SELECT COUNT(*) FROM slots WHERE candidate_id = c.id) as slot_count,
    (SELECT COUNT(*) FROM slots WHERE candidate_id = c.id AND status = 'booked') as booked_count
    FROM candidates c ORDER BY c.updated_at DESC`);

  // 对每个候选人，查已预约的时间段
  const result = candidates.map(c => {
    let bookedSlot = null;
    if (c.booked_count > 0) {
      bookedSlot = qOne('SELECT date, time_slot FROM slots WHERE candidate_id = ? AND status = "booked" LIMIT 1', [c.id]);
    }
    return { ...c, booked_slot: bookedSlot };
  });

  res.json(result);
});

// 新增候选人（招聘岗位）
app.post('/api/candidates', async (req, res) => {
  await getDb();
  const { name, phone, position, department, notes } = req.body;
  const token = genToken();
  db.run(`INSERT INTO candidates (name, phone, position, department, notes, book_token)
    VALUES (?, ?, ?, ?, ?, ?)`,
    [name || '', phone || '', position || '', department || '', notes || '', token]);
  saveDb();

  const row = qOne('SELECT id FROM candidates ORDER BY id DESC LIMIT 1');
  res.json({ success: true, id: row.id, book_token: token });
});

// 更新候选人（会议号、备注、状态）
app.put('/api/candidates/:id', async (req, res) => {
  await getDb();
  const { meeting_link, notes, status } = req.body;
  const fields = [];
  const params = [];

  if (meeting_link !== undefined) { fields.push('meeting_link=?'); params.push(meeting_link); }
  if (notes !== undefined) { fields.push('notes=?'); params.push(notes); }
  if (status !== undefined) { fields.push('status=?'); params.push(status); }

  if (fields.length === 0) return res.status(400).json({ error: '没有要更新的内容' });

  fields.push("updated_at=datetime('now','localtime')");
  params.push(req.params.id);
  db.run(`UPDATE candidates SET ${fields.join(',')} WHERE id=?`, params);
  saveDb();
  res.json({ success: true });
});

// 上传简历
app.post('/api/candidates/:id/resume', upload.single('file'), async (req, res) => {
  await getDb();
  if (!req.file) return res.status(400).json({ error: '请选择文件' });
  db.run('UPDATE candidates SET resume_path=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?',
    [req.file.filename, req.params.id]);
  saveDb();
  res.json({ success: true, filename: req.file.filename });
});

// 下载简历
app.get('/api/candidates/:id/resume', async (req, res) => {
  await getDb();
  const c = qOne('SELECT resume_path FROM candidates WHERE id=?', [req.params.id]);
  if (!c || !c.resume_path) return res.status(404).json({ error: '暂无简历' });
  const fp = path.join(uploadsDir, c.resume_path);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: '文件不存在' });
  res.download(fp);
});

// 获取候选人的时间段
app.get('/api/candidates/:id/slots', async (req, res) => {
  await getDb();
  const slots = qAll('SELECT * FROM slots WHERE candidate_id=? ORDER BY date, time_slot', [req.params.id]);
  res.json(slots);
});

// 设置候选人的时间段
app.post('/api/candidates/:id/slots', async (req, res) => {
  await getDb();
  const { dates, time_slots } = req.body; // dates: ['2026-07-28', ...], time_slots: ['14:00-15:00', ...]
  if (!dates || !time_slots || dates.length === 0 || time_slots.length === 0) {
    return res.status(400).json({ error: '请选择日期和时间段' });
  }

  const cid = req.params.id;

  // 删除旧的 available  slots（保留已预约的）
  db.run('DELETE FROM slots WHERE candidate_id=? AND status="available"', [cid]);

  // 插入新 slots
  const insert = db.prepare('INSERT INTO slots (candidate_id, date, time_slot) VALUES (?, ?, ?)');
  for (const date of dates) {
    for (const ts of time_slots) {
      insert.bind([cid, date, ts]);
      insert.step();
      insert.reset();
    }
  }

  // 更新候选人状态
  db.run("UPDATE candidates SET status='slots_ready', updated_at=datetime('now','localtime') WHERE id=?", [cid]);
  saveDb();
  res.json({ success: true });
});

// 硬删除候选人（彻底删除，包括关联的时间段）
app.delete('/api/candidates/:id', async (req, res) => {
  await getDb();
  const c = qOne('SELECT id FROM candidates WHERE id=?', [req.params.id]);
  if (!c) return res.status(404).json({ error: '候选人不存在' });
  db.run('DELETE FROM slots WHERE candidate_id=?', [req.params.id]);
  db.run('DELETE FROM candidates WHERE id=?', [req.params.id]);
  saveDb();
  res.json({ success: true });
});

// 删除某个时间段
app.delete('/api/slots/:id', async (req, res) => {
  await getDb();
  db.run('DELETE FROM slots WHERE id=? AND status="available"', [req.params.id]);
  saveDb();
  res.json({ success: true });
});

// ===== 应聘者预约页面 API =====

// 获取预约信息（公开）
app.get('/api/booking/:token', async (req, res) => {
  await getDb();
  const c = qOne('SELECT id, name, position, department, meeting_link, status FROM candidates WHERE book_token=?', [req.params.token]);
  if (!c) return res.status(404).json({ error: '链接无效' });

  // 如果已预约，查预约信息
  let myBooking = null;
  if (c.status === 'booked' || c.status === 'completed') {
    myBooking = qOne('SELECT date, time_slot FROM slots WHERE candidate_id=? AND status="booked" LIMIT 1', [c.id]);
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

// 预约时间段（公开）— 支持候选人在线填写全部信息
app.post('/api/booking/:token', upload.single('resume'), async (req, res) => {
  await getDb();
  const { name, phone, position, department, date, time_slot } = req.body;
  if (!name) return res.status(400).json({ error: '请填写姓名' });
  if (!date || !time_slot) return res.status(400).json({ error: '请选择日期和时间' });

  const c = qOne('SELECT id, status FROM candidates WHERE book_token=?', [req.params.token]);
  if (!c) return res.status(404).json({ error: '链接无效' });
  if (c.status === 'booked' || c.status === 'completed') return res.status(400).json({ error: '您已预约过了' });

  // 同组冲突检测
  let detectedGroup = null;
  if (position) {
    detectedGroup = getGroupFromPosition(position);
    if (detectedGroup) {
      const conflict = qOne(
        `SELECT c.name FROM slots s
         JOIN candidates c ON c.id = s.candidate_id
         WHERE s.status = 'booked' AND c.position_group = ?
         AND s.date = ? AND s.time_slot = ?`,
        [detectedGroup, date, time_slot]
      );
      if (conflict) {
        return res.status(409).json({ error: `该时间段已被同组（${detectedGroup}）的其他应聘者预约，请选择其他时间` });
      }
    }
  }
  let resumePath = '';
  if (req.file) resumePath = req.file.filename;

  db.run('UPDATE candidates SET name=?, phone=?, position=?, position_group=?, department=?, resume_path=?, status="booked", updated_at=datetime(\'now\',\'localtime\') WHERE id=?',
    [name, phone || '', position || '', detectedGroup || '', department || '', resumePath, c.id]);
  db.run('INSERT INTO slots (candidate_id, date, time_slot, status) VALUES (?, ?, ?, "booked")', [c.id, date, time_slot]);
  saveDb();

  const c2 = qOne('SELECT meeting_link, position, department FROM candidates WHERE id=?', [c.id]);

  res.json({
    success: true,
    date,
    time_slot,
    position: c2.position || '',
    department: c2.department || '',
    meeting_link: c2.meeting_link || ''
  });
});

// 获取预约链接
app.get('/api/candidates/:id/link', async (req, res) => {
  await getDb();
  const c = qOne('SELECT book_token FROM candidates WHERE id=?', [req.params.id]);
  if (!c) return res.status(404).json({ error: '候选人不存在' });
  res.json({ token: c.book_token, url: `/book?token=${c.book_token}` });
});

// ===== 前端 =====

// SPA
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
    console.log(`  📍 http://localhost:${PORT}\n`);
  });
}

start().catch(err => {
  console.error('启动失败:', err);
  process.exit(1);
});
