// Khóa CÔNG KHAI của nhà cung cấp: chỉ dùng để kiểm chữ ký gói quy định, không ký được gói mới.
// Đổi khóa: thêm khóa mới vào danh sách, giữ khóa cũ để gói đã phát hành vẫn kiểm được.
const LEGAL_PACK_PUBLIC_KEYS = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA2vNZr5KcTdwks9+2FcP0GflAk75CD8ESvq4QB9ifhwg=
-----END PUBLIC KEY-----`,
];

module.exports = { LEGAL_PACK_PUBLIC_KEYS };
