//! Serves the frontend that is embedded in the binary.

use axum::{
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../frontend/dist"]
struct Assets;

pub async fn serve(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    // Vite puts a content hash in every file name under static/, so those never change.
    let (path, cache) = match path {
        path if path.starts_with("static/") => (path, "public, max-age=31536000, immutable"),
        path if !path.is_empty() && Assets::get(path).is_some() => (path, "no-cache"),
        // Any other address is a page handled by the frontend router.
        _ => ("index.html", "no-cache"),
    };
    match Assets::get(path) {
        Some(file) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            let headers = [(header::CONTENT_TYPE, mime.as_ref()), (header::CACHE_CONTROL, cache)];
            (headers, file.data).into_response()
        }
        None => (StatusCode::NOT_FOUND, "Not found").into_response(),
    }
}
