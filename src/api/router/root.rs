use axum::response::{IntoResponse, Response};
use axum::body::Body;
use tokio::fs;
use axum::{routing::get, Router};
use crate::api::init_axum::AppState;

pub fn root() -> Router<AppState> {
    Router::new()
        .route("/", get(serve_html))
        .route("/static/admin.css", get(serve_css))
        .route("/static/admin-chart.js", get(serve_chart_js))
        .route("/static/admin-websocket.js", get(serve_websocket_js))
        .route("/static/admin.js", get(serve_js))
        .route("/static/schemas.js", get(serve_schemas))
}


async fn serve_html() -> impl IntoResponse {
    let content = tokio::fs::read_to_string("static/admin.html").await.unwrap_or_default();
    Response::builder()
        .header("Content-Type", "text/html; charset=utf-8")
        .body(Body::from(content))
        .unwrap()
}

async fn serve_css() -> impl IntoResponse {
    let content = fs::read_to_string("static/admin.css").await.unwrap_or_default();
    Response::builder()
        .header("Content-Type", "text/css")
        .body(Body::from(content))
        .unwrap()
}

async fn serve_js() -> impl IntoResponse {
    serve_script("static/admin.js").await
}

async fn serve_chart_js() -> impl IntoResponse {
    serve_script("static/admin-chart.js").await
}

async fn serve_websocket_js() -> impl IntoResponse {
    serve_script("static/admin-websocket.js").await
}

async fn serve_schemas() -> impl IntoResponse {
    serve_script("static/schemas.js").await
}

async fn serve_script(path: &'static str) -> impl IntoResponse {
    match fs::read_to_string(path).await {
        Ok(content) => ([("Content-Type", "application/javascript; charset=utf-8")], content).into_response(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            axum::http::StatusCode::NOT_FOUND.into_response()
        }
        Err(_) => axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
