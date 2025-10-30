const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, '..', 'data.db');
let db;

function columnExists(table, col) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  return rows.some((r) => r.name === col);
}

function initDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
  }

  // Core tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('buyer','vendor','admin')),
      email_verified_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      user_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL,
      stock INTEGER,
      image_url TEXT,
      category TEXT,
      tags TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      buyer_name TEXT,
      buyer_email TEXT,
      total_amount REAL NOT NULL,
      payment_status TEXT DEFAULT 'unpaid',
      stripe_session_id TEXT,
      paid_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS vendor_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      total_amount REAL NOT NULL,
      status TEXT DEFAULT 'new',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      vendor_order_id INTEGER,
      product_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      qty INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (vendor_order_id) REFERENCES vendor_orders(id),
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS payouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      fee_rate REAL DEFAULT 0.1,
      net_amount REAL,
      status TEXT DEFAULT 'pending',
      scheduled_for DATETIME,
      paid_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS email_verification_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT NOT NULL,
      expires_at DATETIME NOT NULL,
      used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT NOT NULL,
      expires_at DATETIME NOT NULL,
      used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS checkout_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stripe_session_id TEXT,
      user_id INTEGER,
      cart_json TEXT NOT NULL,
      buyer_name TEXT,
      buyer_email TEXT,
      status TEXT DEFAULT 'created',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
  `);

  // Migrations
  if (!columnExists('vendors', 'user_id')) db.exec(`ALTER TABLE vendors ADD COLUMN user_id INTEGER`);
  if (!columnExists('orders', 'payment_status')) db.exec(`ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT 'unpaid'`);
  if (!columnExists('orders', 'stripe_session_id')) db.exec(`ALTER TABLE orders ADD COLUMN stripe_session_id TEXT`);
  if (!columnExists('orders', 'paid_at')) db.exec(`ALTER TABLE orders ADD COLUMN paid_at DATETIME`);
  if (!columnExists('products', 'category')) db.exec(`ALTER TABLE products ADD COLUMN category TEXT`);
  if (!columnExists('products', 'tags')) db.exec(`ALTER TABLE products ADD COLUMN tags TEXT`);
  if (!columnExists('users', 'email_verified_at')) db.exec(`ALTER TABLE users ADD COLUMN email_verified_at DATETIME`);
  if (!columnExists('payouts', 'fee_rate')) db.exec(`ALTER TABLE payouts ADD COLUMN fee_rate REAL DEFAULT 0.1`);
  if (!columnExists('payouts', 'net_amount')) db.exec(`ALTER TABLE payouts ADD COLUMN net_amount REAL`);
  if (!columnExists('payouts', 'scheduled_for')) db.exec(`ALTER TABLE payouts ADD COLUMN scheduled_for DATETIME`);
  if (!columnExists('payouts', 'paid_at')) db.exec(`ALTER TABLE payouts ADD COLUMN paid_at DATETIME`);

  // Seed an admin if none exists
  const userCount = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
  if (userCount === 0) {
    // default admin: admin@example.com / admin
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync('admin', 10);
    db.prepare(
      'INSERT INTO users (email, name, password_hash, role, email_verified_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)'
    ).run('admin@example.com', 'Admin', hash, 'admin');
  }

  // Seed demo vendors/products if empty
  const vendorCount = db.prepare('SELECT COUNT(*) as c FROM vendors').get().c;
  if (vendorCount === 0) {
    const insVendor = db.prepare('INSERT INTO vendors (name, description) VALUES (?, ?)');
    const v1 = insVendor.run('Acme Crafts', 'Handmade goods and crafts').lastInsertRowid;
    const v2 = insVendor.run('TechHive', 'Gadgets and accessories').lastInsertRowid;

    const insProduct = db.prepare(`
      INSERT INTO products (vendor_id, name, description, price, stock, image_url, category, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insProduct.run(v1, 'Ceramic Mug', 'Handmade ceramic mug, 12oz', 18.99, 25, 'https://images.unsplash.com/photo-1519162808019-7de1683fa2ad?q=80&w=800&auto=format&fit=crop', 'Home & Kitchen', 'mug,ceramic,handmade');
    insProduct.run(v1, 'Woven Basket', 'Small decorative basket', 24.0, 12, 'https://images.unsplash.com/photo-1612152593581-1b1b675f82e0?q=80&w=800&auto=format&fit=crop', 'Home Decor', 'basket,woven,handcrafted');
    insProduct.run(v2, 'Wireless Mouse', 'Silent click ergonomic mouse', 29.99, 100, 'https://images.unsplash.com/photo-1587825140400-2832d05d1e32?q=80&w=800&auto=format&fit=crop', 'Electronics', 'mouse,wireless,ergonomic');
    insProduct.run(v2, 'USB-C Hub', '6-in-1 USB-C hub with HDMI', 39.5, 60, 'https://images.unsplash.com/photo-1587204244590-5d02c47326e8?q=80&w=800&auto=format&fit=crop', 'Electronics', 'usb-c,hub,hdmi');
  }
}

module.exports = { initDb, db: new Proxy({}, {
  get(_, prop) {
    if (!db) throw new Error('Database not initialized. Call initDb() first.');
    return db[prop];
  }
}) };