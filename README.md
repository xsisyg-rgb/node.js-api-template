# Multivendor E-commerce (Express + SQLite + EJS)

A minimal multivendor marketplace demonstrating vendors, products, cart, authentication, and checkout — all server-rendered with EJS and persisted in SQLite.

## Features

- Authentication and roles: buyer, vendor, admin
- Secure vendor dashboards (owner or admin)
- Vendors manage products from a dashboard
- Shoppers browse, filter by vendor, add to cart, and checkout
- Stripe Checkout integration (optional; simulated if no key)
- Validations and inventory adjustments on checkout
- Orders are split per vendor; creates vendor_orders and payout records
- Simple styling and server-rendered pages

## Getting started

1) Install dependencies

npm install

2) (Optional) Configure environment

- SESSION_SECRET=<your-secret>
- STRIPE_SECRET_KEY=sk_test_xxx  # Optional. If omitted, checkout is simulated

3) Run the server

npm start

4) Visit the app

- Home/products: http://localhost:3000/
- Vendors: http://localhost:3000/vendors
- Create vendor: http://localhost:3000/vendors/new (requires vendor account)
- Cart: http://localhost:3000/cart
- Login: http://localhost:3000/login
- Register: http://localhost:3000/register

On first run the database is auto-seeded with:
- Admin: admin@example.com / admin
- A couple vendors and products

The SQLite database file is stored at data.db in the project root.

## Project structure

- index.js — Express app and routes
- src/db.js — SQLite setup, schema, seed, and basic migrations
- src/middleware/auth.js — Role-based guards and user injection
- src/views — EJS templates
- src/public — CSS and static assets

## Notes

This is still a demo. For production:
- Use a persistent session store and CSRF protection
- Add email verification, password reset, and full vendor onboarding
- Implement Stripe webhooks and vendor payout calculations (fees, schedules)
- Build admin dashboards for moderation, payouts, and inventory audits
- Add product editing, images upload, and richer catalog
