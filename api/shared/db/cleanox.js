import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

export const cleanoxPool = mysql.createPool({
  host: process.env.DB_HOST_CLEANOX,
  port: Number(process.env.DB_PORT_CLEANOX) || 3306,
  user: process.env.DB_USER_CLEANOX,
  password: process.env.DB_PASS_CLEANOX,
  database: process.env.DB_NAME_CLEANOX,
  waitForConnections: true,
  connectionLimit: 10,
  timezone: '+07:00',
  ssl: { rejectUnauthorized: false },
});

cleanoxPool.on('connection', (connection) => {
  connection.query("SET time_zone = '+07:00'");
});

export const aloraPool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  timezone: '+07:00',
  ssl: { rejectUnauthorized: false },
});

export const smartlinkPool = mysql.createPool({
  host: process.env.DB_HOST_SMARTLINK,
  port: Number(process.env.DB_PORT_SMARTLINK) || 3306,
  user: process.env.DB_USER_SMARTLINK,
  password: process.env.DB_PASS_SMARTLINK,
  database: process.env.DB_NAME_SMARTLINK,
  waitForConnections: true,
  connectionLimit: 10,
  timezone: '+07:00',
  ssl: { rejectUnauthorized: false },
});

export const cleanoxSmartlinkPool = mysql.createPool({
  host: process.env.DB_HOST_CLEANOX_SMARTLINK,
  port: Number(process.env.DB_PORT_CLEANOX_SMARTLINK) || 3306,
  user: process.env.DB_USER_CLEANOX_SMARTLINK,
  password: process.env.DB_PASS_CLEANOX_SMARTLINK,
  database: process.env.DB_NAME_CLEANOX_SMARTLINK,
  waitForConnections: true,
  connectionLimit: 10,
  timezone: '+07:00',
  ssl: { rejectUnauthorized: false },
});

// Baca-saja ke database myWaschen (data komplain). Variabel khusus bila ada, kalau tidak memakai kredensial utama
// seperti di backend-superapp.
export const myWaschenPool = mysql.createPool({
  host: process.env.DB_HOST_MY_WASCHEN || process.env.DB_HOST,
  port: Number(process.env.DB_PORT_MY_WASCHEN || process.env.DB_PORT) || 3306,
  user: process.env.DB_USER_MY_WASCHEN || process.env.DB_USER,
  password: process.env.DB_PASS_MY_WASCHEN || process.env.DB_PASS,
  database: process.env.DB_NAME_MY_WASCHEN || 'myWaschen',
  waitForConnections: true,
  connectionLimit: 5,
  timezone: '+07:00',
  ssl: { rejectUnauthorized: false },
});

// Alora Academy (training dan OJT), opsi sama dengan academyPool di waschen-mobile/api/db/pool.js.
export const academyPool = mysql.createPool({
  host: process.env.DB_ALORA_ACADEMY_HOST || process.env.DB_HOST,
  port: Number(process.env.DB_ALORA_ACADEMY_PORT || process.env.DB_PORT) || 3306,
  user: process.env.DB_ALORA_ACADEMY_USER || process.env.DB_USER,
  password: process.env.DB_ALORA_ACADEMY_PASS || process.env.DB_PASS,
  database: process.env.DB_ALORA_ACADEMY_NAME,
  timezone: '+07:00', // WIB — tanpa ini DATETIME dianggap UTC lalu tampil +7 jam di UI
  // Tanggal dikembalikan sebagai teks "YYYY-MM-DD HH:MM:SS" (WIB) apa adanya; objek Date menjadi UTC saat di-JSON dan jam di UI bergeser -7.
  dateStrings: true,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  connectTimeout: 10000,
});

export default cleanoxPool;


