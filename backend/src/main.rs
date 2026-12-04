use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

mod config;
mod magic;
mod system_info_utils;

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
};
use reqwest::header::AUTHORIZATION;
use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;
use tower_http::services::ServeDir;

// GitHub snapshot cached on the server, refreshed periodically over the token.
#[derive(Default, Clone)]
struct Snapshot {
    user: serde_json::Value,
    repos: serde_json::Value,
    events: serde_json::Value,
}

type GitHubCache = Arc<RwLock<Snapshot>>;

#[derive(Clone)]
struct AppState {
    client: reqwest::Client,
    cache: GitHubCache,
}

#[tokio::main]
async fn main() {
    let config = config::Config::load().expect("Не удалось загрузить Config.toml");

    let mut headers = HeaderMap::new();
    headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(format!("Bearer {}", config.github.token).as_str())
            .expect("incorrect config"),
    );
    let client = reqwest::Client::builder()
        .user_agent(config.github.user_agent.clone())
        .default_headers(headers)
        .build()
        .unwrap();

    let frontend_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("backend must live inside the project")
        .join("frontend");

    let cache: GitHubCache = Arc::new(RwLock::new(Snapshot::default()));
    let state = AppState {
        client: client.clone(),
        cache: cache.clone(),
    };

    // Refresh GitHub data immediately on boot, then at least once a day.
    let refresh_interval = Duration::from_secs(config.server.refresh_interval_minutes * 60);
    tokio::spawn(async move {
        loop {
            refresh_github(&client, &cache).await;
            tokio::time::sleep(refresh_interval).await;
        }
    });

    let magic = magic::router(frontend_dir.join("magic.html"), config.magic)
        .expect("Некорректная конфигурация [magic]");
    let app = Router::new()
        .route("/api/main", get(fetch_main_data))
        .route("/api/repos", get(fetch_repos))
        .route("/api/events", get(fetch_events))
        .route(
            "/api/languages_percents",
            get(programming_languages_by_repo),
        )
        .route("/api/languages_by_LOC", get(programming_languages_by_loc))
        .route("/api/system_info", get(get_system_info_endpoint))
        .route("/api/fractal/tile", post(fractal_tile))
        .fallback_service(ServeDir::new(frontend_dir))
        .with_state(state)
        .merge(magic)
        .layer(middleware::from_fn(canonical_host_redirect));

    println!("Server is running on http://localhost:3000");
    let listener =
        tokio::net::TcpListener::bind(config.server.host + ":" + &config.server.port.to_string())
            .await
            .unwrap();
    axum::serve(listener, app).await.unwrap();
}

const FRACTAL_TILE_SIZE: u32 = 128;
const FRACTAL_MAX_DIMENSION: u32 = 4096;
const FRACTAL_MAX_ITERATIONS: u32 = 2000;

#[derive(Deserialize)]
struct FractalTileRequest {
    center_real: f64,
    center_imag: f64,
    view_width: f64,
    image_width: u32,
    image_height: u32,
    tile_x: u32,
    tile_y: u32,
    max_iterations: u32,
}

#[derive(Serialize)]
struct FractalTileResponse {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    max_iterations: u32,
    iterations: Vec<u16>,
}

async fn fractal_tile(
    Json(request): Json<FractalTileRequest>,
) -> Result<Json<FractalTileResponse>, (StatusCode, String)> {
    let invalid = || {
        (
            StatusCode::BAD_REQUEST,
            "Invalid fractal tile parameters".to_string(),
        )
    };
    if !request.center_real.is_finite()
        || !request.center_imag.is_finite()
        || !request.view_width.is_finite()
        || request.view_width <= 0.0
        || request.image_width == 0
        || request.image_height == 0
        || request.image_width > FRACTAL_MAX_DIMENSION
        || request.image_height > FRACTAL_MAX_DIMENSION
        || request.max_iterations == 0
        || request.max_iterations > FRACTAL_MAX_ITERATIONS
    {
        return Err(invalid());
    }

    let x = request
        .tile_x
        .checked_mul(FRACTAL_TILE_SIZE)
        .ok_or_else(invalid)?;
    let y = request
        .tile_y
        .checked_mul(FRACTAL_TILE_SIZE)
        .ok_or_else(invalid)?;
    if x >= request.image_width || y >= request.image_height {
        return Err(invalid());
    }

    let width = FRACTAL_TILE_SIZE.min(request.image_width - x);
    let height = FRACTAL_TILE_SIZE.min(request.image_height - y);
    let scale = request.view_width / f64::from(request.image_width);
    let mut iterations = Vec::with_capacity((width * height) as usize);

    for pixel_y in y..y + height {
        let imag = request.center_imag
            + (f64::from(pixel_y) - f64::from(request.image_height) / 2.0) * scale;
        for pixel_x in x..x + width {
            let real = request.center_real
                + (f64::from(pixel_x) - f64::from(request.image_width) / 2.0) * scale;
            iterations.push(mandelbrot_iterations(real, imag, request.max_iterations) as u16);
        }
    }

    Ok(Json(FractalTileResponse {
        x,
        y,
        width,
        height,
        max_iterations: request.max_iterations,
        iterations,
    }))
}

fn mandelbrot_iterations(real: f64, imag: f64, max_iterations: u32) -> u32 {
    let (mut z_real, mut z_imag) = (0.0, 0.0);
    for iteration in 0..max_iterations {
        let next_real = z_real * z_real - z_imag * z_imag + real;
        let next_imag = 2.0 * z_real * z_imag + imag;
        z_real = next_real;
        z_imag = next_imag;
        if z_real * z_real + z_imag * z_imag > 4.0 {
            return iteration;
        }
    }
    max_iterations
}

async fn canonical_host_redirect(request: Request, next: Next) -> Response {
    let host = request
        .headers()
        .get("x-forwarded-host")
        .or_else(|| request.headers().get(axum::http::header::HOST))
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let hostname = host.split(':').next().unwrap_or_default();

    if hostname.eq_ignore_ascii_case("www.vlm326.ru") {
        let path_and_query = request
            .uri()
            .path_and_query()
            .map(|value| value.as_str())
            .unwrap_or("/");
        return Redirect::permanent(&format!("https://vlm326.ru{path_and_query}")).into_response();
    }

    next.run(request).await
}

async fn fetch_json(client: &reqwest::Client, url: &str) -> Result<serde_json::Value, ()> {
    client
        .get(url)
        .send()
        .await
        .map_err(|_| ())?
        .error_for_status()
        .map_err(|_| ())?
        .json()
        .await
        .map_err(|_| ())
}

async fn refresh_github(client: &reqwest::Client, cache: &GitHubCache) {
    let mut snapshot = cache.write().await;
    if let Ok(data) = fetch_json(client, "https://api.github.com/users/Vlm326").await {
        snapshot.user = data;
    }
    if let Ok(data) = fetch_json(client, "https://api.github.com/users/Vlm326/repos").await {
        snapshot.repos = data;
    }
    if let Ok(data) = fetch_json(client, "https://api.github.com/users/Vlm326/events/public").await
    {
        snapshot.events = data;
    }
}

async fn fetch_main_data(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    Ok(Json(state.cache.read().await.user.clone()))
}

async fn fetch_repos(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    Ok(Json(state.cache.read().await.repos.clone()))
}

async fn fetch_events(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    Ok(Json(state.cache.read().await.events.clone()))
}

async fn programming_languages_by_repo(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let repos = state.cache.read().await.repos.clone();

    let mut languages = HashMap::new();

    for repo in repos.as_array().unwrap_or(&vec![]) {
        let language = repo
            .get("language")
            .and_then(|l| l.as_str())
            .unwrap_or("Unknown");
        *languages.entry(language.to_string()).or_insert(0) += 1;
    }
    println!("Languages: {:?}", languages);
    let total: i32 = languages.values().sum();
    let percents: HashMap<&String, f64> = HashMap::from_iter(
        languages
            .iter()
            .map(|(key, &value)| (key, value as f64 / total as f64 * 100.0)),
    );

    Ok(Json(serde_json::to_value(percents).unwrap()))
}

async fn programming_languages_by_loc(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let repos = state.cache.read().await.repos.clone();

    let mut total_bytes_by_language: HashMap<String, u64> = HashMap::new();

    for repo in repos.as_array().unwrap_or(&vec![]) {
        let repo_name = match repo.get("name").and_then(|n| n.as_str()) {
            Some(name) => name,
            None => continue,
        };
        let response = match state
            .client
            .get(format!(
                "https://api.github.com/repos/Vlm326/{}/languages",
                repo_name
            ))
            .send()
            .await
        {
            Ok(resp) => match resp.error_for_status() {
                Ok(r) => r,
                Err(_) => continue,
            },
            Err(_) => continue,
        };

        let lang_bytes: serde_json::Value = match response.json().await {
            Ok(v) => v,
            Err(_) => continue,
        };

        if let Some(obj) = lang_bytes.as_object() {
            for (lang, bytes) in obj {
                if let Some(b) = bytes.as_u64() {
                    *total_bytes_by_language.entry(lang.clone()).or_insert(0) += b;
                }
            }
        }
    }

    let total_bytes: u64 = total_bytes_by_language.values().sum();
    let percents: HashMap<&String, f64> = if total_bytes > 0 {
        HashMap::from_iter(
            total_bytes_by_language
                .iter()
                .map(|(lang, &bytes)| (lang, bytes as f64 / total_bytes as f64 * 100.0)),
        )
    } else {
        HashMap::new()
    };

    Ok(Json(serde_json::to_value(percents).unwrap()))
}

async fn get_system_info_endpoint() -> Result<Json<HashMap<String, String>>, (StatusCode, String)> {
    let system_info = system_info_utils::get_system_info();
    Ok(Json(system_info))
}
