# Shopping List

A clean, mobile-friendly **Shopping List** web app built with plain HTML, CSS, and JavaScript, backed by a cloud PostgreSQL database (**Supabase**) so your list stays synced across phones, tablets, and computers.

## Features

- **Shared Cloud Database:** Items are stored in PostgreSQL (not in browser storage), so changes made on one device appear across all your other devices.
- **Passcode Protected:** Protected server-side with a bcrypt-hashed shared passcode (`pgcrypto` + `SECURITY DEFINER` RPC functions in [`supabase/schema.sql`](./supabase/schema.sql)). Enter the passcode once per device to unlock; strangers visiting the public GitHub Pages URL cannot read or modify your list.
- **Ready on initial database setup:** Seeded with `Detersivo piatti` and `Sale lavastoviglie` unchecked. If you delete every item, the database stays empty across reloads and devices.
- **Preserves item names:** Keeps the exact language, casing, accents, and spelling you enter, while trimming leading/trailing whitespace and ignoring blank input.
- **Easy status updates:** Check items off to mark them as purchased (kept readable and visually distinct), or uncheck them to move them back to the **To buy** list.
- **Mobile-friendly controls:** Responsive layout with comfortable touch targets and readable text on narrow phone screens, plus one-tap **Sync**, **Change code**, and **Lock** controls.

## Run Locally

Because the app uses relative asset paths and zero build tools, you can run it with any static file server:

```bash
python3 -m http.server 8080
```

Then open <http://localhost:8080> in your browser and enter your shared passcode.

## Database Schema

The PostgreSQL schema and passcode-verified RPC functions live in [`supabase/schema.sql`](./supabase/schema.sql). All tables reside in a private `shopping_list` schema that is locked down from direct REST table queries; public clients can only invoke the passcode-checked RPC functions.
