#!/usr/bin/env bash
# Tạo CSDL trình diễn pickleball_booking_demo và nạp bộ dữ liệu mẫu. Không đụng tới CSDL pickleball_booking đang dùng.
# Chạy website trên dữ liệu này: DB_NAME=pickleball_booking_demo npm run dev --prefix backend
set -e
DB_NAME="pickleball_booking_demo" bash scripts/init-db.sh
DB_NAME="pickleball_booking_demo" node backend/scripts/demo-data.js "$@"
