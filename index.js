const path = require('path');
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const csrf = require('csurf');
const multer = require('multer');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const Stripe = require('stripe');
const { initDb, db } = require('./src/db');
const { requireLogin, requireRole, injectUser } = require('./src/middleware/auth');

const app = express();
const PORT = process.env.PORT || 3000;
const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';

// Init DB and ensure tables exist
initDb();

// Ensure uploads dir
const uploadsDir = path.join(__dirname, 'src', 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

// View engine and static assets
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src', 'views'));
app.use('/public', express.static(path.join(__dirname, 'src', 'public')));
app.use('/uploads', express.static(uploadsDir));

// Parsers and session (for cart and auth)
app.use((req, res, next) => {
  if (req.path.startsWith('/webhooks/stripe')) return next();
  return express.urlencoded({ extended: true })(req, res, next);
});
app.use((req, res, next) => {
  if (req.path.startsWith('/webhooks/stripe')) return next();
  return express.json()(req, res, next);
});
app.use(
  session({
    store: new SQLiteStore({ db: 'sessions.sqlite', dir: path.join(__dirname) }),
    secret: process.env.SESSION_SECRET || 'dev_secret_change_me',
    resave: false,
    saveUninitialized: false,
    cookie: { sameSite: 'lax' }
  })
);
app.use(injectUser);

// CSRF (exclude Stripe webhooks)
const csrfProtection = csrf();
app.use((req, res, next) => {
  if (req.path.startsWith('/webhooks/stripe')) return next();
  return csrfProtection(req, res, next);
});
app.use((req, res, next) => {
  res.locals.csrfToken = typeof req.csrfToken === 'function' ? req.csrfToken() : null;
  next();
});

// Multer for image uploads
const upload = multer({ dest: uploadsDir });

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

// Auth + account management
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

  // Email verification token (demo: show link)
  const token = uuidv4();
  const expires = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(); // 24h
  db.prepare('INSERT INTO email_verification_tokens (user_id, token, expires_at) VALUES (?, ?, ?)').run(info.lastInsertRowid, token, expires);

  req.session.user = { id: info.lastInsertRowid, email, name, role };
  res.redirect(`/verify-email?token=${token}&demo=1`);
});

app.get('/verify-email', (req, res) => {
  const { token } = req.query;
  const rec = db.prepare('SELECT * FROM email_verification_tokens WHERE token = ? AND used_at IS NULL').get(token);
  if (!rec) return res.status(400).send('Invalid or used token');
  if (new Date(rec.expires_at) < new Date()) return res.status(400).send('Token expired');

  db.transaction(() => {
    db.prepare('UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id = ?').run(rec.user_id);
    db.prepare('UPDATE email_verification_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?').run(rec.id);
  })();

  res.send('Email verified. <a href="/">Continue</a>');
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

app.get('/forgot', (req, res) => res.render('forgot', { sent: false }));
app.post('/forgot', (req, res) => {
  const { email } = req.body;
  const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (user) {
    const token = uuidv4();
    const expires = new Date(Date.now() + 1000 * 60 * 60 * 1).toISOString(); // 1h
    db.prepare('INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES (?, ?, ?)').run(user.id, token, expires);
    // Demo: show reset link
    return res.render('forgot', { sent: `${req.protocol}://${req.get('host')}/reset?token=${token}` });
  }
  res.render('forgot', { sent: true });
});
app.get('/reset', (req, res) => res.render('reset', { token: req.query.token, error: null, done: false }));
app.post('/reset', (req, res) => {
  const { token, password } = req.body;
  const rec = db.prepare('SELECT * FROM password_reset_tokens WHERE token = ? AND used_at IS NULL').get(token);
  if (!rec) return res.render('reset', { token, error: 'Invalid token', done: false });
  if (new Date(rec.expires_at) < new Date()) return res.render('reset', { token, error: 'Token expired', done: false });

  const hash = bcrypt.hashSync(password, 10);
  db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, rec.user_id);
    db.prepare('UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?').run(rec.id);
  })();
  res.render('reset', { token: null, error: null, done: true });
});

// Onboarding (simple)
app.get('/onboarding/vendor', requireLogin, requireRole('vendor'), (req, res) => {
  const existing = db.prepare('SELECT id FROM vendors WHERE user_id = ?').get(req.session.user.id);
  res.render('onboarding_vendor', { hasVendor: !!existing });
});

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
app.post('/products', requireLogin, requireRole('vendor'), upload.single('image'), (req, res) => {
  const { vendor_id, name, price, stock, description, image_url, category, tags } = req.body;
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

  let finalImage = image_url || null;
  if (req.file) {
    finalImage = `/uploads/${req.file.filename}`;
  }

  db.prepare(
    `INSERT INTO products (vendor_id, name, price, stock, description, image_url, category, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(Number(vendor_id), name.trim(), p, s, description || null, finalImage, category || null, tags || null);
  res.redirect(`/dashboard/vendor/${vendor_id}`);
});

// Edit/update/delete product (secured)
app.get('/products/:id/edit', requireLogin, requireRole('vendor'), (req, res) => {
  const id = Number(req.params.id);
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!product) return res.status(404).send('Not found');
  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(product.vendor_id);
  const isOwner = vendor && (vendor.user_id === req.session.user.id || req.session.user.role === 'admin');
  if (!isOwner) return res.status(403).send('Forbidden');
  res.render('product_edit', { product, vendor });
});
app.post('/products/:id/update', requireLogin, requireRole('vendor'), upload.single('image'), (req, res) => {
  const id = Number(req.params.id);
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!product) return res.status(404).send('Not found');
  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(product.vendor_id);
  const isOwner = vendor && (vendor.user_id === req.session.user.id || req.session.user.role === 'admin');
  if (!isOwner) return res.status(403).send('Forbidden');

  const { name, price, stock, description, image_url, category, tags } = req.body;
  const p = Number(price);
  if (Number.isNaN(p) || p < 0) return res.status(400).send('Invalid price');
  const s = stock !== undefined && stock !== '' ? Number(stock) : null;
  if (s !== null && (Number.isNaN(s) || s < 0)) return res.status(400).send('Invalid stock');

  let finalImage = image_url || product.image_url;
  if (req.file) {
    finalImage = `/uploads/${req.file.filename}`;
  }

  db.prepare(
    `UPDATE products SET name=?, price=?, stock=?, description=?, image_url=?, category=?, tags=? WHERE id=?`
  ).run(name.trim(), p, s, description || null, finalImage, category || null, tags || null, id);

  res.redirect(`/dashboard/vendor/${product.vendor_id}`);
});
app.post('/products/:id/delete', requireLogin, requireRole('vendor'), (req, res) => {
  const id = Number(req.params.id);
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!product) return res.status(404).send('Not found');
  const vendor = db.prepare('SELECT * FROM vendors WHERE id = ?').get(product.vendor_id);
  const isOwner = vendor && (vendor.user_id === req.session.user.id || req.session.user.role === 'admin');
  if (!isOwner) return res.status(403).send('Forbidden');

  db.prepare('DELETE FROM products WHERE id = ?').run(id);
  res.redirect(`/dashboard/vendor/${product.vendor_id}`);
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
    // Simulated payment: create order immediately
    const user = req.session.user || null;
    const { total } = cartTotals(cart);
    const byVendor = groupByVendor(cart);

    const createOrder = db.transaction(() => {
      const orderInfo = db.prepare(
        'INSERT INTO orders (user_id, buyer_name, buyer_email, total_amount, payment_status, paid_at) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)'
      ).run(
        user ? user.id : null,
        req.body.buyer_name || (user && user.name) || 'Guest',
        req.body.buyer_email || (user && user.email) || null,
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
      const insPayout = db.prepare('INSERT INTO payouts (vendor_id, amount, fee_rate, net_amount, status, scheduled_for) VALUES (?, ?, ?, ?, ?, datetime("now", "+7 days"))');

      for (const [vendorId, items] of byVendor.entries()) {
        const vendorTotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
        const voInfo = insVendorOrder.run(orderId, vendorId, vendorTotal, 'new');
        const vendorOrderId = voInfo.lastInsertRowid;

        for (const i of items) {
          insItem.run(orderId, vendorOrderId, i.product_id, vendorId, i.name, i.price, i.qty);
          decStock.run(i.qty, i.product_id);
        }

        const feeRate = 0.1;
        const net = vendorTotal * (1 - feeRate);
        insPayout.run(vendorId, vendorTotal, feeRate, net, 'scheduled');
      }

      return orderId;
    });

    try { createOrder(); } catch (e) { /* log in real app */ }

    // Clear cart and show success
    req.session.cart = [];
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

  // Save checkout session payload for webhook processing
  const csInfo = db.prepare(
    'INSERT INTO checkout_sessions (user_id, cart_json, buyer_name, buyer_email) VALUES (?, ?, ?, ?)'
  ).run(
    req.session.user ? req.session.user.id : null,
    JSON.stringify(cart),
    req.body.buyer_name || (req.session.user && req.session.user.name) || 'Guest',
    req.body.buyer_email || (req.session.user && req.session.user.email) || null
  );
  const clientRef = String(csInfo.lastInsertRowid);

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    client_reference_id: clientRef,
    line_items,
    success_url: `${req.protocol}://${req.get('host')}/checkout/success`,
    cancel_url: `${req.protocol}://${req.get('host')}/cart`,
  });

  db.prepare('UPDATE checkout_sessions SET stripe_session_id = ? WHERE id = ?').run(session.id, clientRef);

  res.redirect(session.url);
});

// Stripe webhook
app.post('/webhooks/stripe', express.raw({ type: 'application/json' }), (req, res) => {
  let event = req.body;
  if (stripeWebhookSecret && stripe) {
    try {
      event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], stripeWebhookSecret);
    } catch (err) {
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }
  } else {
    // In dev, accept unverified event
    event = JSON.parse(req.body.toString());
  }

  if (event.type === 'checkout.session.completed') {
    const sessionObj = event.data.object;
    const stripeSessionId = sessionObj.id;
    const cs = db.prepare('SELECT * FROM checkout_sessions WHERE stripe_session_id = ?').get(stripeSessionId);
    if (cs && cs.status === 'created') {
      const cart = JSON.parse(cs.cart_json);
      const { total } = cartTotals(cart);
      const byVendor = groupByVendor(cart);

      const createOrder = db.transaction(() => {
        const orderInfo = db.prepare(
          'INSERT INTO orders (user_id, buyer_name, buyer_email, total_amount, payment_status, stripe_session_id, paid_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)'
        ).run(cs.user_id || null, cs.buyer_name, cs.buyer_email, total, 'paid', stripeSessionId);
        const orderId = orderInfo.lastInsertRowid;

        const insVendorOrder = db.prepare(
          'INSERT INTO vendor_orders (order_id, vendor_id, total_amount, status) VALUES (?, ?, ?, ?)'
        );
        const insItem = db.prepare(
          `INSERT INTO order_items (order_id, vendor_order_id, product_id, vendor_id, name, price, qty)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        );
        const decStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL');
        const insPayout = db.prepare('INSERT INTO payouts (vendor_id, amount, fee_rate, net_amount, status, scheduled_for) VALUES (?, ?, ?, ?, ?, datetime("now", "+7 days"))');

        for (const [vendorId, items] of byVendor.entries()) {
          const vendorTotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
          const voInfo = insVendorOrder.run(orderId, vendorId, vendorTotal, 'new');
          const vendorOrderId = voInfo.lastInsertRowid;

          for (const i of items) {
            insItem.run(orderId, vendorOrderId, i.product_id, vendorId, i.name, i.price, i.qty);
            decStock.run(i.qty, i.product_id);
          }

          const feeRate = 0.1;
          const net = vendorTotal * (1 - feeRate);
          insPayout.run(vendorId, vendorTotal, feeRate, net, 'scheduled');
        }

        db.prepare('UPDATE checkout_sessions SET status = ? WHERE id = ?').run('completed', cs.id);
        return orderId;
      });

      try { createOrder(); } catch (e) { /* log in real app */ }
    }
  }

  res.json({ received: true });
});

// Checkout success page (cart is cleared client-side)
app.get('/checkout/success', (req, res) => {
  // Clear cart
  req.session.cart = [];
  res.render('checkout_success', { orderId: '—', total: 0 });
});

// Admin dashboards (basic)
app.get('/admin', requireLogin, requireRole('admin'), (req, res) => {
  const users = db.prepare('SELECT id, email, role, created_at FROM users ORDER BY created_at DESC').all();
  res.render('admin_home', { users });
});
app.get('/admin/payouts', requireLogin, requireRole('admin'), (req, res) => {
  const payouts = db.prepare('SELECT p.*, v.name as vendor_name FROM payouts p JOIN vendors v ON v.id = p.vendor_id ORDER BY p.created_at DESC').all();
  res.render('admin_payouts', { payouts });
});
app.post('/admin/payouts/:id/mark-paid', requireLogin, requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE payouts SET status = ?, paid_at = CURRENT_TIMESTAMP WHERE id = ?').run('paid', id);
  res.redirect('/admin/payouts');
});
app.get('/admin/inventory', requireLogin, requireRole('admin'), (req, res) => {
  const products = db.prepare('SELECT p.*, v.name as vendor_name FROM products p JOIN vendors v ON v.id = p.vendor_id ORDER BY p.created_at DESC').all();
  res.render('admin_inventory', { products });
});

app.listen(PORT, () => {
  console.log(`Multivendor ecommerce server running: http://localhost:${PORT}`);
});
