const pool = require('./db');

// Cột mới thêm sau khi các máy đã tạo CSDL: thêm vào khi khởi động nếu còn thiếu, không xóa, không đổi dữ liệu cũ.
// CSDL tạo mới từ database/schema.sql đã có sẵn các cột này nên không làm gì.
const PATCHES = [
  { table: 'users', column: 'locale', ddl: "ALTER TABLE users ADD COLUMN locale ENUM('vi', 'en') NOT NULL DEFAULT 'vi' AFTER can_review" },
];

async function applySchemaPatches() {
  for (const p of PATCHES) {
    const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [p.table, p.column]);
    if (Number(row.n)) continue;
    try {
      await pool.query(p.ddl);
      console.log(`Đã thêm cột ${p.table}.${p.column}`);
    } catch (err) {
      // Tài khoản CSDL không có quyền ALTER (thường gặp ở máy chủ thật): báo rõ câu lệnh để người quản trị chạy tay
      throw new Error(`Thiếu cột ${p.table}.${p.column} và không tự thêm được (${err.code}). Chạy lệnh sau trong MySQL rồi khởi động lại: ${p.ddl}`);
    }
  }
}

module.exports = { applySchemaPatches };
