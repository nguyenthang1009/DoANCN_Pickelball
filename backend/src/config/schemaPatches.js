const pool = require('./db');

// Cột mới thêm sau khi các máy đã tạo CSDL: thêm vào khi khởi động nếu còn thiếu, không xóa, không đổi dữ liệu cũ.
// CSDL tạo mới từ database/schema.sql đã có sẵn các cột này nên không làm gì.
// after: chạy ngay sau khi thêm cột (VD: tài khoản có từ trước khi có xác thực email thì coi như đã xác thực)
const PATCHES = [
  { table: 'users', column: 'locale', ddl: "ALTER TABLE users ADD COLUMN locale ENUM('vi', 'en') NOT NULL DEFAULT 'vi' AFTER can_review" },
  { table: 'users', column: 'booking_reminder', ddl: 'ALTER TABLE users ADD COLUMN booking_reminder BOOLEAN NOT NULL DEFAULT TRUE AFTER locale' },
  { table: 'bookings', column: 'reminded_at', ddl: 'ALTER TABLE bookings ADD COLUMN reminded_at TIMESTAMP NULL' },
  // Cột đã có nhưng thiếu giá trị: needs là chuỗi phải có trong kiểu cột; nullable: cột phải cho phép NULL
  { table: 'email_outbox', column: 'template', needs: "'REMINDER'", ddl: "ALTER TABLE email_outbox MODIFY template ENUM('TICKET', 'CANCELLED', 'REFUND_FIX', 'REFUNDED', 'REMINDER') NOT NULL" },
  { table: 'venues', column: 'deleted_at', ddl: 'ALTER TABLE venues ADD COLUMN deleted_at TIMESTAMP NULL AFTER is_active' },
  { table: 'users', column: 'email_verified_at', ddl: 'ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMP NULL AFTER locale', after: 'UPDATE users SET email_verified_at = NOW()' },
  // Đèn thông minh: cảnh đèn do khách hoặc lễ tân chọn, có hạn; cơ sở cho phép khách tự điều khiển hay không
  { table: 'court_lighting', column: 'scene', ddl: "ALTER TABLE court_lighting ADD COLUMN scene ENUM('PLAY', 'REST', 'OFF') NULL AFTER bulb_ip" },
  { table: 'court_lighting', column: 'scene_by', ddl: "ALTER TABLE court_lighting ADD COLUMN scene_by ENUM('CUSTOMER', 'STAFF') NULL AFTER scene" },
  { table: 'court_lighting', column: 'scene_booking', ddl: 'ALTER TABLE court_lighting ADD COLUMN scene_booking VARCHAR(20) NULL AFTER scene_by' },
  { table: 'court_lighting', column: 'scene_actor', ddl: 'ALTER TABLE court_lighting ADD COLUMN scene_actor INT UNSIGNED NULL AFTER scene_booking' },
  { table: 'court_lighting', column: 'scene_until', ddl: 'ALTER TABLE court_lighting ADD COLUMN scene_until TIMESTAMP NULL AFTER scene_actor' },
  { table: 'court_lighting', column: 'bulb_id', ddl: 'ALTER TABLE court_lighting ADD COLUMN bulb_id VARCHAR(32) NULL AFTER bulb_ip' },
  { table: 'venues', column: 'light_customer_control', ddl: 'ALTER TABLE venues ADD COLUMN light_customer_control BOOLEAN NOT NULL DEFAULT TRUE AFTER deleted_at' },
  { table: 'users', column: 'light_pref', ddl: "ALTER TABLE users ADD COLUMN light_pref ENUM('PLAY', 'REST') NULL AFTER locale" },
  // Tài khoản đã xóa vĩnh viễn nhưng còn chứng từ: dòng giữ lại chỉ để các bảng khác không mất liên kết
  { table: 'users', column: 'deleted_at', ddl: 'ALTER TABLE users ADD COLUMN deleted_at TIMESTAMP NULL AFTER is_active' },
  // Ngày lễ luật định Admin đã xóa khỏi bảng giá lễ
  { table: 'holidays', column: 'is_hidden', ddl: 'ALTER TABLE holidays ADD COLUMN is_hidden BOOLEAN NOT NULL DEFAULT FALSE AFTER is_holiday' },
  // Ca đã xếp giữ riêng tên ca và không còn phụ thuộc mẫu ca, để Admin sửa tên, xóa mẫu ca mà lịch sử chấm công không đổi
  { table: 'shift_assignments', column: 'shift_name', ddl: 'ALTER TABLE shift_assignments ADD COLUMN shift_name VARCHAR(50) NULL AFTER template_id', after: 'UPDATE shift_assignments a JOIN shift_templates t ON t.id = a.template_id SET a.shift_name = t.name' },
  { table: 'shift_assignments', column: 'template_id', nullable: true, ddl: 'ALTER TABLE shift_assignments DROP FOREIGN KEY fk_assign_template, MODIFY template_id INT UNSIGNED NULL, ADD CONSTRAINT fk_assign_shift_template FOREIGN KEY (template_id) REFERENCES shift_templates(id) ON DELETE SET NULL' },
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
  // Tham số mới: CSDL cũ chưa có dòng này thì thêm giá trị mặc định, đã có thì giữ giá trị Admin đặt
  "INSERT IGNORE INTO system_configs (config_key, config_value, description) VALUES ('REMINDER_HOURS_BEFORE', '2', 'Gửi thư nhắc lịch cho khách trước giờ chơi bao nhiêu giờ, 0 là tắt')",
  "INSERT IGNORE INTO system_configs (config_key, config_value, description) VALUES ('LIGHTING_END_NOTICE_MINUTES', '5', 'Trước khi hết giờ chơi bao nhiêu phút thì đèn dịu bớt để báo khách, 0 là tắt')",
  // Quyền mới cho lễ tân: chỉ thêm khi chưa có, không đụng vào vai trò Admin đã chỉnh tay
  "INSERT IGNORE INTO permissions (code, module, description, admin_only, frontline, requires_shift, sort_order) VALUES ('lighting.operate', 'Chiếu sáng', 'Bật tắt đèn sân theo cảnh tại quầy, tự về tự động khi hết hạn', 0, 1, 1, 42)",
];

async function applySchemaPatches() {
  for (const p of PATCHES) {
    const [[row]] = await pool.query('SELECT COUNT(*) AS n, MAX(column_type) AS type, MAX(is_nullable) AS nullable FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [p.table, p.column]);
    if (Number(row.n) && (!p.needs || String(row.type).includes(p.needs)) && (!p.nullable || row.nullable === 'YES')) continue;
    try {
      await pool.query(p.ddl);
      if (p.after) await pool.query(p.after);
      console.log(`Đã ${p.needs || p.nullable ? 'cập nhật' : 'thêm'} cột ${p.table}.${p.column}`);
    } catch (err) {
      // Tài khoản CSDL không có quyền ALTER (thường gặp ở máy chủ thật): báo rõ câu lệnh để người quản trị chạy tay
      throw new Error(`Thiếu cột ${p.table}.${p.column} và không tự thêm được (${err.code}). Chạy lệnh sau trong MySQL rồi khởi động lại: ${p.ddl}${p.after ? `; ${p.after}` : ''}`);
    }
  }
  const [[known]] = await pool.query("SELECT COUNT(*) AS n FROM permissions WHERE code = 'lighting.operate'");
  for (const ddl of TABLES) await pool.query(ddl);
  // Quyền vừa được thêm lần đầu thì cấp cho Quản lý và Lễ tân như CSDL tạo mới; đã có thì giữ phân quyền Admin đã chỉnh
  if (!Number(known.n)) await pool.query("INSERT IGNORE INTO role_permissions (role_id, permission_code) SELECT id, 'lighting.operate' FROM roles WHERE code IN ('MANAGER', 'STAFF')");
}

module.exports = { applySchemaPatches };
