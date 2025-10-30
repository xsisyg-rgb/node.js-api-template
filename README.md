# Multivendor E-commerce (Express + SQLite + EJS)

A minimal multivendor marketplace demonstrating vendors, products, cart, and checkout — all server-rendered with EJS and persisted in SQLite.

## Features

- Vendors can be created (demo, no auth)
- Vendors manage products from a basic dashboard
- Shoppers browse, filter by vendor, add to cart, and checkout
- Orders and order items are stored in SQLite
- Simple styling and server-rendered pages

## Getting started

1) Install dependencies

npm install

2) Run the server

npm start

3) Visit the app

- Home/products: http://localhost:3000/
- Vendors: http://localhost:3000/vendors
- Create vendor: http://localhost:3000/vendors/new
- Cart: http://localhost:3000/cart

On first run the database is auto-seeded with a couple vendors and products. The SQLite database file is stored at data.db in the project root.

## Project structure

- index.js — Express app and routes
- src/db.js — SQLite setup, schema, and seed
- src/views — EJS templates
- src/public — CSS and static assets

## Notes

- This is a demo (no authentication, no real payments). For production:
  - Add proper authentication/authorization (buyers, vendors, admins)
  - Integrate a payment processor (e.g., Stripe)
  - Add validations, inventory adjustments, and vendor payout logic
  - Split orders by vendor for multi-fulfillment
  - Implement secure vendor dashboards
