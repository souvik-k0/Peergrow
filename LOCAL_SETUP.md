# Local JSON database

Peergrow stores local development records in `backend/data/database.json`. The file is created automatically the first time the server starts. It contains accounts, profiles, wallets, transactions, requests, income settings, and invites. Keep this file backed up; deleting it resets local application data.

## Start the app

```sh
npm install
npm run db:check
npm run seed
npm start
```

Set `SEED_ADMIN_PASSWORD` and `SEED_MEMBER_PASSWORD` in `.env` before running the seed command. Both must be at least eight characters. You can also create the first superadmin with `POST /api/auth/setup-admin` and `ADMIN_SETUP_KEY`; setup closes once a superadmin exists.

The API and frontend are available at `http://localhost:5000`. `JSON_DB_PATH` can override the default JSON file path. Local password authentication uses scrypt hashes and signed seven-day access tokens; registration and login do not send email codes.

## Hosted MySQL server

The app uses MySQL whenever `NODE_ENV=production`; `DATABASE_MODE=mysql` also enables it for a non-production server. Set the hosted environment values `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`. For the phpMyAdmin database shown in this project, import `backend/database/schema.mysql.sql` while `trustwor_peergrow` is selected. The application account needs permission to read and write that database.

The phpMyAdmin `localhost` host works when the Node app runs on that same hosting server. If the app and database are hosted separately, set `DB_HOST` to the MySQL provider's remote hostname and enable remote database access.

Keep `DATABASE_MODE=json` for local development. The JSON file is intended for one local Node process. On shared hosting, run the app as a persistent Node process with `NODE_ENV=production`, which selects MySQL. Existing Supabase records are not imported automatically.
