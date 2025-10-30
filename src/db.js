const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = path.join(__dirname, '..', 'data.db');
let db;

function initDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL,
      stock INTEGER,
      image_url TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      buyer_name TEXT,
      buyer_email TEXT,
      total_amount REAL NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      qty INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );
  `);

  // Seed data if empty
  const vendorCount = db.prepare('SELECT COUNT(*) as c FROM vendors').get().c;
  if (vendorCount === 0) {
    const insVendor = db.prepare('INSERT INTO vendors (name, description) VALUES (?, ?)');
    const v1 = insVendor.run('Acme Crafts', 'Handmade goods and crafts').lastInsertRowid;
    const v2 = insVendor.run('TechHive', 'Gadgets and accessories').lastInsertRowid;

    const insProduct = db.prepare(`
      INSERT INTO products (vendor_id, name, description, price, stock, image_url)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    insProduct.run(v1, 'Ceramic Mug', 'Handmade ceramic mug, 12oz', 18.99, 25, 'https://images.unsplash.com/photo-1519162808019-7de1683fa2ad?q=80&w=800&auto=format&fit=crop');
    insProduct.run(v1, 'Woven Basket', 'Small decorative basket', 24.0, 12, 'https://images.unsplash.com/photo-1612152593581-1b1b675f82e0?q=80&w=800&auto=format&fit=crop');
    insProduct.run(v2, 'Wireless Mouse', 'Silent click ergonomic mouse', 29.99, 100, 'https://images.unsplash.com/photo-1587825140400-2832d05d1e32?q=80&w=800&auto=format&fit=crop');
    insProduct.run(v2, 'USB-C Hub', '6-in-1 USB-C hub with HDMI', 39.5, 60, 'https://images.unsplash.com/photo-1587204244590-5d02c47326e8?q=80&w=800&auto=format&fit=crop');
  }
}

module.exports = { initDb, db: new Proxy({}, {
  get(_, prop) {
    if (!db) throw new Error('Database not initialized. Call initDb() first.');
    return db[prop];
  }
}) };