const pool = require('./db');

// Cột mới thêm sau khi các máy đã tạo CSDL: thêm vào khi khởi động nếu còn thiếu, không xóa, không đổi dữ liệu cũ.
// CSDL tạo mới từ database/schema.sql đã có sẵn các cột này nên không làm gì.
// after: chạy ngay sau khi thêm cột (VD: tài khoản có từ trước khi có xác thực email thì coi như đã xác thực)
const PATCHES = [
  { table: 'users', column: 'locale', ddl: "ALTER TABLE users ADD COLUMN locale ENUM('vi', 'en') NOT NULL DEFAULT 'vi' AFTER can_review" },
  { table: 'venues', column: 'deleted_at', ddl: 'ALTER TABLE venues ADD COLUMN deleted_at TIMESTAMP NULL AFTER is_active' },
  { table: 'users', column: 'email_verified_at', ddl: 'ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMP NULL AFTER locale', after: 'UPDATE users SET email_verified_at = NOW()' },
];
const TABLES = [
  `CREATE TABLE IF NOT EXISTS email_verifications (
    user_id INT UNSIGNED PRIMARY KEY,
    code_hash CHAR(64) NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    sent_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    send_count TINYINT UNSIGNED NOT NULL DEFAULT 1,
    window_started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_email_verifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`,
];

async function applySchemaPatches() {
  for (const p of PATCHES) {
    const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [p.table, p.column]);
    if (Number(row.n)) continue;
    try {
      await pool.query(p.ddl);
      if (p.after) await pool.query(p.after);
      console.log(`Đã thêm cột ${p.table}.${p.column}`);
    } catch (err) {
      // Tài khoản CSDL không có quyền ALTER (thường gặp ở máy chủ thật): báo rõ câu lệnh để người quản trị chạy tay
      throw new Error(`Thiếu cột ${p.table}.${p.column} và không tự thêm được (${err.code}). Chạy lệnh sau trong MySQL rồi khởi động lại: ${p.ddl}${p.after ? `; ${p.after}` : ''}`);
    }
  }
  for (const ddl of TABLES) await pool.query(ddl);
}

module.exports = { applySchemaPatches };
