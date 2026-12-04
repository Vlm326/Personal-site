use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{Query, Request, State, rejection::QueryRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{get, get_service, post},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, Url, redirect::Policy};
use ring::{
    digest, hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use tower_http::services::ServeFile;

use crate::config::MagicConfig;

const MAGIC_PATH: &str = "/magic";
const CALLBACK_PATH: &str = "/auth/yandex/callback";
const STATE_COOKIE: &str = "magic_oauth_state";
const SESSION_COOKIE: &str = "magic_session";
const STATE_TTL: Duration = Duration::from_secs(600);
const SESSION_TTL: Duration = Duration::from_secs(8 * 60 * 60);
const MAX_ENTRIES: usize = 4096;

pub fn router(page: PathBuf, config: Option<MagicConfig>) -> Result<Router, &'static str> {
    let oauth = config.map(Yandex::new).transpose()?;
    Ok(routes(page, oauth))
}

fn routes(page: PathBuf, oauth: Option<Yandex>) -> Router {
    Router::new()
        .route(MAGIC_PATH, get_service(ServeFile::new(page)))
        .route("/auth/yandex", get(login))
        .route(CALLBACK_PATH, get(callback))
        .route("/auth/logout", post(logout))
        .route("/api/magic/session", get(session))
        .route_layer(middleware::from_fn(private_response))
        .with_state(Arc::new(Magic {
            oauth,
            records: Mutex::new(Records::default()),
        }))
}

struct Yandex {
    client: Client,
    client_id: String,
    client_secret: String,
    redirect_uri: Url,
    token_url: Url,
    profile_url: Url,
    seed_key: hmac::Key,
}

impl Yandex {
    fn new(config: MagicConfig) -> Result<Self, &'static str> {
        let redirect_uri = Url::parse(&config.redirect_uri).map_err(|_| "invalid redirect_uri")?;
        let loopback = matches!(
            redirect_uri.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]")
        );
        let valid_scheme =
            redirect_uri.scheme() == "https" || (redirect_uri.scheme() == "http" && loopback);
        if !valid_scheme
            || redirect_uri.host_str().is_none()
            || !redirect_uri.username().is_empty()
            || redirect_uri.password().is_some()
            || redirect_uri.path() != CALLBACK_PATH
            || redirect_uri.query().is_some()
            || redirect_uri.fragment().is_some()
        {
            return Err(
                "redirect_uri must use the /auth/yandex/callback path and HTTPS outside loopback",
            );
        }
        if config.client_id.trim().is_empty() || config.client_secret.trim().is_empty() {
            return Err("client_id and client_secret are required");
        }
        if config.seed_key.len() != 64
            || !config.seed_key.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("seed_key must contain 64 hex digits");
        }
        let seed_key = (0..64)
            .step_by(2)
            .map(|index| u8::from_str_radix(&config.seed_key[index..index + 2], 16))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "invalid seed_key")?;
        Ok(Self {
            client: Client::builder()
                .timeout(Duration::from_secs(8))
                .redirect(Policy::none())
                .build()
                .map_err(|_| "could not initialize Yandex HTTP client")?,
            client_id: config.client_id,
            client_secret: config.client_secret,
            redirect_uri,
            token_url: Url::parse("https://oauth.yandex.ru/token").expect("static token URL"),
            profile_url: Url::parse("https://login.yandex.ru/info").expect("static profile URL"),
            seed_key: hmac::Key::new(hmac::HMAC_SHA256, &seed_key),
        })
    }

    fn authorize_url(&self, state: &str, verifier: &str) -> Url {
        let challenge =
            URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()));
        let mut url =
            Url::parse("https://oauth.yandex.ru/authorize").expect("static authorize URL");
        url.query_pairs_mut().extend_pairs([
            ("response_type", "code"),
            ("client_id", self.client_id.as_str()),
            ("redirect_uri", self.redirect_uri.as_str()),
            ("scope", "login:info"),
            ("state", state),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ]);
        url
    }

    async fn viewer(&self, code: &str, verifier: &str) -> Result<Viewer, ()> {
        let response = self
            .client
            .post(self.token_url.clone())
            .basic_auth(&self.client_id, Some(&self.client_secret))
            .form(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("code_verifier", verifier),
            ])
            .send()
            .await
            .map_err(|_| ())?;
        if !response.status().is_success() {
            return Err(());
        }
        let token = response.json::<Token>().await.map_err(|_| ())?;
        let response = self
            .client
            .get(self.profile_url.clone())
            .query(&[("format", "json")])
            .header(
                header::AUTHORIZATION,
                format!("OAuth {}", token.access_token),
            )
            .send()
            .await
            .map_err(|_| ())?;
        if !response.status().is_success() {
            return Err(());
        }
        let profile = response.json::<Profile>().await.map_err(|_| ())?;
        if profile.id.is_empty() || profile.client_id != self.client_id {
            return Err(());
        }

        let name = [profile.first_name, profile.display_name]
            .into_iter()
            .flatten()
            .map(|name| {
                name.trim()
                    .chars()
                    .filter(|ch| !ch.is_control())
                    .take(32)
                    .collect::<String>()
            })
            .find(|name| !name.trim().is_empty());
        let signature = hmac::sign(&self.seed_key, profile.id.as_bytes());
        let seed = signature.as_ref()[..16]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Ok(Viewer { name, seed })
    }
}

#[derive(Deserialize)]
struct Token {
    access_token: String,
}

#[derive(Deserialize)]
struct Profile {
    id: String,
    client_id: String,
    first_name: Option<String>,
    display_name: Option<String>,
}

#[derive(Clone, Serialize)]
struct Viewer {
    name: Option<String>,
    seed: String,
}

struct Magic {
    oauth: Option<Yandex>,
    records: Mutex<Records>,
}

#[derive(Default)]
struct Records {
    pending: HashMap<String, Expiring<String>>,
    sessions: HashMap<String, Expiring<Viewer>>,
}

struct Expiring<T> {
    expires: Instant,
    value: T,
}

impl<T> Expiring<T> {
    fn new(value: T, ttl: Duration) -> Self {
        Self {
            expires: Instant::now() + ttl,
            value,
        }
    }

    fn valid(&self, now: Instant) -> bool {
        self.expires > now
    }
}

#[derive(Deserialize)]
struct Callback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

#[derive(Serialize)]
struct Session {
    configured: bool,
    viewer: Option<Viewer>,
}

async fn login(State(magic): State<Arc<Magic>>, headers: HeaderMap) -> Response {
    let Some(oauth) = &magic.oauth else {
        return Redirect::to(MAGIC_PATH).into_response();
    };
    let (Ok(state), Ok(verifier)) = (random_token(), random_token()) else {
        return login_error("unavailable");
    };
    let url = oauth.authorize_url(&state, &verifier);
    let mut records = magic.records.lock().await;
    let now = Instant::now();
    records.pending.retain(|_, entry| entry.valid(now));
    if let Some(previous) = cookie(&headers, STATE_COOKIE) {
        records.pending.remove(previous);
    }
    if records.pending.len() >= MAX_ENTRIES {
        return login_error("unavailable");
    }
    let mut response = Redirect::to(url.as_str()).into_response();
    set_cookie(
        &mut response,
        oauth,
        STATE_COOKIE,
        &state,
        "/auth/yandex",
        STATE_TTL,
    );
    records
        .pending
        .insert(state, Expiring::new(verifier, STATE_TTL));
    response
}

async fn callback(
    State(magic): State<Arc<Magic>>,
    headers: HeaderMap,
    query: Result<Query<Callback>, QueryRejection>,
) -> Response {
    let Some(oauth) = &magic.oauth else {
        return Redirect::to(MAGIC_PATH).into_response();
    };
    let Ok(Query(query)) = query else {
        return login_error("failed");
    };
    let Some(state) = query
        .state
        .filter(|state| cookie(&headers, STATE_COOKIE) == Some(state))
    else {
        return login_error("failed");
    };
    let verifier = magic
        .records
        .lock()
        .await
        .pending
        .remove(&state)
        .filter(|entry| entry.valid(Instant::now()));
    let mut response =
        finish_login(&magic, oauth, &headers, query.code, query.error, verifier).await;
    set_cookie(
        &mut response,
        oauth,
        STATE_COOKIE,
        "",
        "/auth/yandex",
        Duration::ZERO,
    );
    response
}

async fn finish_login(
    magic: &Magic,
    oauth: &Yandex,
    headers: &HeaderMap,
    code: Option<String>,
    error: Option<String>,
    verifier: Option<Expiring<String>>,
) -> Response {
    let Some(verifier) = verifier else {
        return login_error("failed");
    };
    if let Some(error) = error {
        return login_error(if error == "access_denied" {
            "cancelled"
        } else {
            "failed"
        });
    }
    let Some(code) = code.filter(|code| !code.is_empty()) else {
        return login_error("failed");
    };
    let Ok(viewer) = oauth.viewer(&code, &verifier.value).await else {
        return login_error("failed");
    };
    let Ok(id) = random_token() else {
        return login_error("unavailable");
    };

    let mut records = magic.records.lock().await;
    let now = Instant::now();
    records.sessions.retain(|_, entry| entry.valid(now));
    if let Some(previous) = cookie(headers, SESSION_COOKIE) {
        records.sessions.remove(previous);
    }
    if records.sessions.len() >= MAX_ENTRIES {
        return login_error("unavailable");
    }
    let mut response = Redirect::to(MAGIC_PATH).into_response();
    set_cookie(&mut response, oauth, SESSION_COOKIE, &id, "/", SESSION_TTL);
    records
        .sessions
        .insert(id, Expiring::new(viewer, SESSION_TTL));
    response
}

async fn session(State(magic): State<Arc<Magic>>, headers: HeaderMap) -> Json<Session> {
    let viewer = if let Some(id) = cookie(&headers, SESSION_COOKIE) {
        magic
            .records
            .lock()
            .await
            .sessions
            .get(id)
            .filter(|entry| entry.valid(Instant::now()))
            .map(|entry| entry.value.clone())
    } else {
        None
    };
    Json(Session {
        configured: magic.oauth.is_some(),
        viewer,
    })
}

async fn logout(State(magic): State<Arc<Magic>>, headers: HeaderMap) -> Response {
    let Some(oauth) = &magic.oauth else {
        return StatusCode::NO_CONTENT.into_response();
    };
    let origin = oauth.redirect_uri.origin().ascii_serialization();
    if headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        != Some(origin.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(id) = cookie(&headers, SESSION_COOKIE) {
        magic.records.lock().await.sessions.remove(id);
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    set_cookie(
        &mut response,
        oauth,
        SESSION_COOKIE,
        "",
        "/",
        Duration::ZERO,
    );
    response
}

async fn private_response(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

fn random_token() -> Result<String, ring::error::Unspecified> {
    let mut bytes = [0; 32];
    SystemRandom::new().fill(&mut bytes)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find_map(|(key, value)| (key == name).then_some(value))
}

fn set_cookie(
    response: &mut Response,
    oauth: &Yandex,
    name: &str,
    value: &str,
    path: &str,
    ttl: Duration,
) {
    let secure = if oauth.redirect_uri.scheme() == "https" {
        "; Secure"
    } else {
        ""
    };
    let header = format!(
        "{name}={value}; Path={path}; Max-Age={}; HttpOnly; SameSite=Lax{secure}",
        ttl.as_secs()
    );
    response.headers_mut().append(
        header::SET_COOKIE,
        HeaderValue::from_str(&header).expect("cookie uses ASCII constants and URL-safe tokens"),
    );
}

fn login_error(reason: &str) -> Response {
    Redirect::to(&format!("{MAGIC_PATH}?login={reason}")).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Form,
        body::{Body, to_bytes},
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    fn config(redirect_uri: &str) -> MagicConfig {
        MagicConfig {
            client_id: "example-client".into(),
            client_secret: "test-secret".into(),
            redirect_uri: redirect_uri.into(),
            seed_key: "42".repeat(32),
        }
    }

    async fn request(app: &Router, path: &str, cookies: &str) -> Response {
        app.clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header(header::COOKIE, cookies)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    async fn session_json(app: &Router, cookies: &str) -> Value {
        let response = request(app, "/api/magic/session", cookies).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    fn cookie_pair(response: &Response, name: &str) -> String {
        response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|value| value.to_str().unwrap())
            .find(|value| value.starts_with(&format!("{name}=")))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned()
    }

    async fn start(app: &Router) -> (String, String) {
        let response = request(app, "/auth/yandex", "").await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let cookie = cookie_pair(&response, STATE_COOKIE);
        let url = Url::parse(response.headers()[header::LOCATION].to_str().unwrap()).unwrap();
        assert_eq!(
            url.as_str().split('?').next().unwrap(),
            "https://oauth.yandex.ru/authorize"
        );
        let params: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(params["scope"], "login:info");
        assert_eq!(params["code_challenge_method"], "S256");
        assert_eq!(params["code_challenge"].len(), 43);
        assert_eq!(
            params["redirect_uri"],
            "https://vlm326.ru/auth/yandex/callback"
        );
        assert_eq!(params["state"], cookie.split_once('=').unwrap().1);
        (cookie, params["state"].to_string())
    }

    #[tokio::test]
    async fn site_works_without_yandex_configuration() {
        let page = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../frontend/magic.html");
        let app = router(page, None).unwrap();
        assert_eq!(request(&app, MAGIC_PATH, "").await.status(), StatusCode::OK);
        assert_eq!(
            session_json(&app, "").await,
            json!({ "configured": false, "viewer": null })
        );
        assert_eq!(
            request(&app, "/auth/yandex", "").await.headers()[header::LOCATION],
            MAGIC_PATH
        );
    }

    #[tokio::test]
    async fn login_callback_session_and_logout_with_mock_yandex() {
        let provider = Router::new()
            .route(
                "/token",
                post(
                    |headers: HeaderMap, Form(form): Form<HashMap<String, String>>| async move {
                        assert_eq!(
                            headers[header::AUTHORIZATION],
                            format!(
                                "Basic {}",
                                base64::engine::general_purpose::STANDARD
                                    .encode("example-client:test-secret")
                            )
                        );
                        assert_eq!(form["grant_type"], "authorization_code");
                        assert_eq!(form["code_verifier"].len(), 43);
                        Json(json!({ "access_token": form["code"] }))
                    },
                ),
            )
            .route(
                "/info",
                get(|headers: HeaderMap| async move {
                    let (id, name) = match headers[header::AUTHORIZATION].to_str().unwrap() {
                        "OAuth first" => ("1001", "Анна"),
                        "OAuth second" => ("2002", "Иван"),
                        _ => return StatusCode::UNAUTHORIZED.into_response(),
                    };
                    Json(json!({ "id": id, "client_id": "example-client", "first_name": name }))
                        .into_response()
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });

        let mut yandex = Yandex::new(config("https://vlm326.ru/auth/yandex/callback")).unwrap();
        yandex.token_url = Url::parse(&format!("http://{address}/token")).unwrap();
        yandex.profile_url = Url::parse(&format!("http://{address}/info")).unwrap();
        let app = routes(PathBuf::from("unused.html"), Some(yandex));
        assert_eq!(
            session_json(&app, "").await,
            json!({ "configured": true, "viewer": null })
        );
        let (cookie, state) = start(&app).await;
        let path = format!("{CALLBACK_PATH}?code=first&state={state}");
        let wrong_browser = request(&app, &path, "").await;
        assert_eq!(
            wrong_browser.headers()[header::LOCATION],
            "/magic?login=failed"
        );
        let success = request(&app, &path, &cookie).await;
        assert_eq!(success.headers()[header::LOCATION], MAGIC_PATH);
        assert!(
            success
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .any(|header| {
                    let value = header.to_str().unwrap();
                    value.starts_with(SESSION_COOKIE)
                        && value.contains("Max-Age=28800; HttpOnly; SameSite=Lax; Secure")
                })
        );
        let first = cookie_pair(&success, SESSION_COOKIE);
        let profile = session_json(&app, &first).await;
        assert_eq!(profile["viewer"]["name"], "Анна");
        assert_eq!(profile["viewer"]["seed"].as_str().unwrap().len(), 32);
        assert_eq!(
            request(&app, &path, &cookie).await.headers()[header::LOCATION],
            "/magic?login=failed"
        );

        for (code, same_seed) in [("first", true), ("second", false)] {
            let (cookie, state) = start(&app).await;
            let response = request(
                &app,
                &format!("{CALLBACK_PATH}?code={code}&state={state}"),
                &cookie,
            )
            .await;
            let next = session_json(&app, &cookie_pair(&response, SESSION_COOKIE)).await;
            assert_eq!(
                next["viewer"]["seed"] == profile["viewer"]["seed"],
                same_seed
            );
        }
        let (cookie, state) = start(&app).await;
        let cancelled = request(
            &app,
            &format!("{CALLBACK_PATH}?error=access_denied&state={state}"),
            &cookie,
        )
        .await;
        assert_eq!(
            cancelled.headers()[header::LOCATION],
            "/magic?login=cancelled"
        );
        assert_eq!(
            cookie_pair(&cancelled, STATE_COOKIE),
            format!("{STATE_COOKIE}=")
        );

        for (origin, expected) in [
            ("https://other.example", StatusCode::FORBIDDEN),
            ("https://vlm326.ru", StatusCode::NO_CONTENT),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/auth/logout")
                        .header(header::ORIGIN, origin)
                        .header(header::COOKIE, &first)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected);
        }
        assert!(session_json(&app, &first).await["viewer"].is_null());
        task.abort();
    }

    #[tokio::test]
    async fn expired_state_is_rejected_and_removed() {
        let magic = Arc::new(Magic {
            oauth: Some(Yandex::new(config("http://localhost:3000/auth/yandex/callback")).unwrap()),
            records: Mutex::new(Records::default()),
        });
        magic.records.lock().await.pending.insert(
            "expired".into(),
            Expiring::new("unused".into(), Duration::ZERO),
        );
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            HeaderValue::from_static("magic_oauth_state=expired"),
        );
        let query = Callback {
            code: Some("unused".into()),
            state: Some("expired".into()),
            error: None,
        };
        let response = callback(State(magic.clone()), headers, Ok(Query(query))).await;
        assert_eq!(response.headers()[header::LOCATION], "/magic?login=failed");
        assert!(magic.records.lock().await.pending.is_empty());
        assert!(
            !response.headers()[header::SET_COOKIE]
                .to_str()
                .unwrap()
                .contains("Secure")
        );
    }
}
