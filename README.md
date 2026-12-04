# Personal Site

CRT terminal-style portfolio site. Rust backend (axum) serves the frontend and proxies GitHub API data.

## Structure

- `backend/` — Rust/axum API (GitHub data, system info)
- `frontend/` — terminal-style site (HTML/CSS/JS)
- `frontend/legacy/` — old Bootstrap version

## Run

```sh
cd backend
cp Config.example.toml Config.toml   # add your GitHub token
cargo run
```

Then open http://localhost:3000

## Personal constellation at `/magic`

1. [Register a Yandex ID authorization app](https://yandex.ru/dev/id/doc/ru/register-auth) with the **Web services** platform and the **Login, first and last name** permission (`login:info`).
2. Register `https://vlm326.ru/auth/yandex/callback` for production. For local testing, also register `http://localhost:3000/auth/yandex/callback` and open the site on that same origin.
3. Copy the commented `[magic]` section from `backend/Config.example.toml` into your ignored `backend/Config.toml`. Fill in the client ID, secret and the callback URL for this environment. Generate `seed_key` with `openssl rand -hex 32`. Keep it stable to preserve the same constellations across server restarts.
4. Restart Axum and open `/magic`. To compare two accounts, sign in from two browser profiles.

The portfolio starts without this section and shows the setup status on `/magic`. Sign-in sessions are kept in process memory for eight hours and are cleared on restart.
