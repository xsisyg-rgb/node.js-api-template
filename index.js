const path = require('path');
const express = require('express');
const session = require('express-session');
const { initDb, db } = require('./src/db');

const app = express();
const PORT = process.env.PORT || 3000;

// Init DB and ensure tables exist
initDb();

// View engine and static assets
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src', 'views'));
app.use('/public', express.static(path.join(__dirname, 'src', 'public')));

// Parsers and session (for cart)
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'dev_secret_change_me',
    resave: false,
    saveUninitialized: true,
  })
);

// Helpers
function getCart(req) {
  if (!req.session.cart) req.session.cart = [];
  return req.session.cart;
}
function cartTotals(cart) {
  let total = 0;
  for (const item of cart) {
    total += item.price * item.qty;
  }
  return { total };
}

// Routes

// Home - product listing
app.get('/', (req, res) => {
  const vendorId = req.query.vendor_id ? Number(req.query.vendor_id) : null;
  const vendors = db.prepare('SELECT * FROM vendors ORDER BY name').all();
  let products = [];
  if (vendorId) {
    products = db
      .prepare('SELECT p.*, v.name as vendor_name FROM products p JOIN vendors v ON v.id = p.vendor_id WHERE vendor_id = ? ORDER BY created_at DESC')
      .all(vendorId);
  } else {
    products = db
      .prepare('SELECT p.*, v.name as vendor_name FROM products p JOIN vendors v ON v.id = p.vendor_id ORDER BY created_at DESC')
      .all();
  }
  const cart = getCart(req);
  res.render('home', { vendors, products, cart, totals: cartTotals(cart), vendorId });
});

// Vendors list
app.get('/vendors', (req, res) => {
  const vendors = db.prepare('SELECT * FROM vendors ORDER BY created_at DESC').all();
  res.render('vendors', { vendors });
});

// New vendor form
app.get('/vendors/new', (req, res) => {
  res.render('vendor_new');
});

// Create vendor
app.post('/vendors', (req, res) => {
  const { name, description } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).send('Vendor name is required');
  }
  const info = db
    .prepare('INSERT INTO vendors (name, description) VALUES (?, ?)')
    .run(name.trim(), description || null);
  return res.redirect(`/dashboard/vendor/${info.lastInsertRowid}`);
});

// Vendor dashboard (very basic, not authenticated - demo only)
app.get('/dashboard/vendor/:vendorId', (req, res) => {
  const vendorId = Number(req.params.vendorId);
  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(vendorId);
  if (!vendor) return res.status(404).send('Vendor not found');
  const products = db
    .prepare('SELECT * FROM products WHERE vendor_id = ? ORDER BY created_at DESC')
    .all(vendorId);
  res.render('vendor_dashboard', { vendor, products });
});

// Create product (from vendor dashboard)
app.post('/products', (req, res) => {
  const { vendor_id, name, price, stock, description, image_url } = req.body;
  if (!vendor_id || !name || !price) {
    return res.status(400).send('vendor_id, name and price are required');
  }
  const p = Number(price);
  const s = stock !== undefined && stock !== '' ? Number(stock) : null;
  db.prepare(
    `INSERT INTO products (vendor_id, name, price, stock, description, image_url)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(Number(vendor_id), name, p, s, description || null, image_url || null);
  res.redirect(`/dashboard/vendor/${vendor_id}`);
});

// Cart
app.post('/cart/add', (req, res) => {
  const { product_id, qty } = req.body;
  const product = db.prepare('SELECT p.*, v.name as vendor_name FROM products p JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ?').get(Number(product_id));
  if (!product) return res.status(404).send('Product not found');
  const quantity = Math.max(1, Number(qty || 1));
  const cart = getCart(req);

  const existing = cart.find((i) => i.product_id === product.id);
  if (existing) {
    existing.qty += quantity;
  } else {
    cart.push({
      product_id: product.id,
      name: product.name,
      vendor_id: product.vendor_id,
      vendor_name: product.vendor_name,
      price: product.price,
      qty: quantity,
    });
  }
  res.redirect('/cart');
});

app.get('/cart', (req, res) => {
  const cart = getCart(req);
  res.render('cart', { cart, totals: cartTotals(cart) });
});

app.post('/cart/remove', (req, res) => {
  const { product_id } = req.body;
  const cart = getCart(req);
  const idx = cart.findIndex((i) => i.product_id === Number(product_id));
  if (idx >= 0) cart.splice(idx, 1);
  res.redirect('/cart');
});

// Checkout (single order across vendors – can be extended to split per vendor)
app.post('/checkout', (req, res) => {
  const cart = getCart(req);
  if (!cart.length) return res.redirect('/cart');

  const { total } = cartTotals(cart);
  const info = db.prepare('INSERT INTO orders (buyer_name, buyer_email, total_amount) VALUES (?, ?, ?)').run(
    req.body.buyer_name || 'Guest',
    req.body.buyer_email || null,
    total
  );

  const orderId = info.lastInsertRowid;
  const stmt = db.prepare(
    `INSERT INTO order_items (order_id, product_id, vendor_id, name, price, qty)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const txn = db.transaction((items) => {
    for (const i of items) {
      stmt.run(orderId, i.product_id, i.vendor_id, i.name, i.price, i.qty);
    }
  });
  txn(cart);

  // Clear cart
  req.session.cart = [];

  res.render('checkout_success', { orderId, total });
});

app.listen(PORT, () => {
  console.log(`Multivendor ecommerce server running: http://localhost:${PORT}`);
});
