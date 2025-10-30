const path = require('path');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const Stripe = require('stripe');
const { initDb, db } = require('./src/db');
const { requireLogin, requireRole, injectUser } = require('./src/middleware/auth');

const app = express();
const PORT = process.env.PORT || 3000;
const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;

// Init DB and ensure tables exist
initDb();

// View engine and static assets
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src', 'views'));
app.use('/public', express.static(path.join(__dirname, 'src', 'public')));

// Parsers and session (for cart and auth)
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'dev_secret_change_me',
    resave: false,
    saveUninitialized: true,
  })
);
app.use(injectUser);

// Helpers
function getCart(req) {
  if (!req.session.cart) req.session.cart = [];
  return req.session.cart;
}
function cartTotals(cart) {
  let total = 0;
  for (const item of cart) total += item.price * item.qty;
  return { total };
}
function groupByVendor(items) {
  const map = new Map();
  for (const i of items) {
    if (!map.has(i.vendor_id)) map.set(i.vendor_id, []);
    map.get(i.vendor_id).push(i);
  }
  return map;
}

// Auth routes
app.get('/register', (req, res) => {
  res.render('register', { error: null });
});
app.post('/register', (req, res) => {
  const { email, name, password, role } = req.body;
  if (!email || !password || !role || !['buyer', 'vendor'].includes(role)) {
    return res.status(400).send('Invalid registration data');
  }
  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (exists) return res.render('register', { error: 'Email already exists' });

  const hash = bcrypt.hashSync(password, 10);
  const info = db.prepare('INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)').run(
    email, name || null, hash, role
  );
  req.session.user = { id: info.lastInsertRowid, email, name, role };
  res.redirect('/');
});

app.get('/login', (req, res) => {
  res.render('login', { error: null });
});
app.post('/login', (req, res) => {
  const { email, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.render('login', { error: 'Invalid credentials' });
  }
  req.session.user = { id: user.id, email: user.email, name: user.name, role: user.role };
  res.redirect(req.query.next || '/');
});
app.post('/logout', (req, res) => {
  req.session.user = null;
  res.redirect('/');
});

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

// New vendor form (secured: vendor or admin)
app.get('/vendors/new', requireLogin, requireRole('vendor'), (req, res) => {
  res.render('vendor_new');
});

// Create vendor (secured and linked to user)
app.post('/vendors', requireLogin, requireRole('vendor'), (req, res) => {
  const { name, description } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).send('Vendor name is required');
  }
  // A vendor user can own at most one vendor profile in this demo
  const existing = db.prepare('SELECT id FROM vendors WHERE user_id = ?').get(req.session.user.id);
  if (existing) return res.status(400).send('You already have a vendor profile.');

  const info = db
    .prepare('INSERT INTO vendors (name, description, user_id) VALUES (?, ?, ?)')
    .run(name.trim(), description || null, req.session.user.id);
  return res.redirect(`/dashboard/vendor/${info.lastInsertRowid}`);
});

// Vendor dashboard (secured: owner or admin)
app.get('/dashboard/vendor/:vendorId', requireLogin, requireRole('vendor'), (req, res) => {
  const vendorId = Number(req.params.vendorId);
  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(vendorId);
  if (!vendor) return res.status(404).send('Vendor not found');

  const isOwner = vendor.user_id === req.session.user.id || req.session.user.role === 'admin';
  if (!isOwner) return res.status(403).send('Forbidden');

  const products = db
    .prepare('SELECT * FROM products WHERE vendor_id = ? ORDER BY created_at DESC')
    .all(vendorId);

  res.render('vendor_dashboard', { vendor, products });
});

// Create product (secured)
app.post('/products', requireLogin, requireRole('vendor'), (req, res) => {
  const { vendor_id, name, price, stock, description, image_url } = req.body;
  if (!vendor_id || !name || !price) {
    return res.status(400).send('vendor_id, name and price are required');
  }
  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(Number(vendor_id));
  if (!vendor) return res.status(404).send('Vendor not found');
  const isOwner = vendor.user_id === req.session.user.id || req.session.user.role === 'admin';
  if (!isOwner) return res.status(403).send('Forbidden');

  const p = Number(price);
  if (Number.isNaN(p) || p < 0) return res.status(400).send('Invalid price');
  const s = stock !== undefined && stock !== '' ? Number(stock) : null;
  if (s !== null && (Number.isNaN(s) || s < 0)) return res.status(400).send('Invalid stock');

  db.prepare(
    `INSERT INTO products (vendor_id, name, price, stock, description, image_url)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(Number(vendor_id), name.trim(), p, s, description || null, image_url || null);
  res.redirect(`/dashboard/vendor/${vendor_id}`);
});

// Cart
app.post('/cart/add', (req, res) => {
  const { product_id, qty } = req.body;
  const product = db.prepare('SELECT p.*, v.name as vendor_name FROM products p JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ?').get(Number(product_id));
  if (!product) return res.status(404).send('Product not found');
  const quantity = Math.max(1, Number(qty || 1));

  // Validate stock if tracked
  if (product.stock !== null && product.stock !== undefined) {
    if (quantity > product.stock) {
      return res.status(400).send('Insufficient stock');
    }
  }

  const cart = getCart(req);
  const existing = cart.find((i) => i.product_id === product.id);
  if (existing) {
    const newQty = existing.qty + quantity;
    if (product.stock !== null && product.stock !== undefined && newQty > product.stock) {
      return res.status(400).send('Insufficient stock');
    }
    existing.qty = newQty;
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

// Stripe Checkout start (or simulate if STRIPE_SECRET_KEY not provided)
app.post('/checkout/start', async (req, res) => {
  const cart = getCart(req);
  if (!cart.length) return res.redirect('/cart');

  // Validate stock again at checkout
  for (const i of cart) {
    const product = db.prepare('SELECT stock FROM products WHERE id = ?').get(i.product_id);
    if (!product) return res.status(400).send('Product missing');
    if (product.stock !== null && product.stock !== undefined && i.qty > product.stock) {
      return res.status(400).send(`Insufficient stock for ${i.name}`);
    }
  }

  if (!stripe) {
    // Simulate payment and proceed to success
    return res.redirect('/checkout/success');
  }

  const line_items = cart.map((i) => ({
    price_data: {
      currency: 'usd',
      unit_amount: Math.round(i.price * 100),
      product_data: { name: `${i.name} — ${i.vendor_name}` },
    },
    quantity: i.qty,
  }));

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items,
    success_url: `${req.protocol}://${req.get('host')}/checkout/success`,
    cancel_url: `${req.protocol}://${req.get('host')}/cart`,
  });

  res.redirect(session.url);
});

// Checkout success: create order, split per vendor, adjust inventory, create payouts entries
app.get('/checkout/success', (req, res) => {
  const cart = getCart(req);
  if (!cart.length) {
    // Already processed or empty
    return res.redirect('/');
  }
  const user = req.session.user || null;

  const { total } = cartTotals(cart);

  // Group by vendor
  const byVendor = groupByVendor(cart);

  const createOrder = db.transaction(() => {
    const orderInfo = db.prepare(
      'INSERT INTO orders (user_id, buyer_name, buyer_email, total_amount, payment_status) VALUES (?, ?, ?, ?, ?)'
    ).run(
      user ? user.id : null,
      (req.body && req.body.buyer_name) || (user && user.name) || 'Guest',
      (req.body && req.body.buyer_email) || (user && user.email) || null,
      total,
      'paid'
    );
    const orderId = orderInfo.lastInsertRowid;

    const insVendorOrder = db.prepare(
      'INSERT INTO vendor_orders (order_id, vendor_id, total_amount, status) VALUES (?, ?, ?, ?)'
    );
    const insItem = db.prepare(
      `INSERT INTO order_items (order_id, vendor_order_id, product_id, vendor_id, name, price, qty)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const decStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL');

    for (const [vendorId, items] of byVendor.entries()) {
      const vendorTotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
      const voInfo = insVendorOrder.run(orderId, vendorId, vendorTotal, 'new');
      const vendorOrderId = voInfo.lastInsertRowid;

      for (const i of items) {
        insItem.run(orderId, vendorOrderId, i.product_id, vendorId, i.name, i.price, i.qty);
        decStock.run(i.qty, i.product_id);
      }

      // Create payout record (simulated, full amount; fees not considered in demo)
      db.prepare('INSERT INTO payouts (vendor_id, amount, status) VALUES (?, ?, ?)').run(vendorId, vendorTotal, 'pending');
    }

    return orderId;
  });

  const orderId = createOrder();

  // Clear cart
  req.session.cart = [];

  res.render('checkout_success', { orderId, total });
});

app.listen(PORT, () => {
  console.log(`Multivendor ecommerce server running: http://localhost:${PORT}`);
});
