//! One HTTP exchange. Keep URL-bearing transport errors out of diagnostics.
use super::{allowed_address, webhook_target};
use bytes::Bytes;
use http_body_util::Full;
use hyper::{Request, StatusCode, header};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use std::time::Duration;
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::{TcpStream, lookup_host},
};
use tokio_rustls::{TlsConnector, rustls};
use url::Position;

#[cfg(test)]
tokio::task_local! { pub(crate) static RECEIVER: std::net::SocketAddr; }

pub(crate) async fn send(target: &str, payload: Value) -> Result<StatusCode, String> {
    let status = tokio::time::timeout(Duration::from_secs(10), exchange(target, payload))
        .await
        .map_err(|_| "timeout (10s)")??;
    if status.is_success() { Ok(status) } else { Err(format!("HTTP {status}")) }
}

async fn exchange(target: &str, payload: Value) -> Result<StatusCode, &'static str> {
    let (host, port) = webhook_target(target).map_err(|_| "invalid URL")?;
    let url = crate::security::http_url(target).ok_or("invalid URL")?;
    let addresses: Vec<_> =
        lookup_host((host.as_str(), port)).await.map_err(|_| "DNS lookup failed")?.collect();
    if addresses.is_empty() {
        return Err("DNS returned no addresses");
    }
    for addr in &addresses {
        #[cfg(test)]
        if RECEIVER.try_with(|allowed| allowed == addr).unwrap_or(false) {
            continue;
        }
        if !allowed_address(addr.ip()) {
            return Err("blocked address");
        }
    }
    let stream =
        TcpStream::connect(addresses.as_slice()).await.map_err(|_| "TCP connection failed")?;
    let request = Request::post(&url[Position::BeforePath..Position::AfterQuery])
        .header(header::HOST, &url[Position::BeforeHost..Position::AfterPort])
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CONNECTION, "close")
        .body(Full::new(Bytes::from(payload.to_string())))
        .map_err(|_| "invalid request")?;
    if url.scheme() == "https" {
        let name = rustls::pki_types::ServerName::try_from(host).map_err(|_| "invalid TLS host")?;
        let tls = TlsConnector::from(crate::wikihub::tls_client_config())
            .connect(name, stream)
            .await
            .map_err(|_| "TLS handshake failed")?;
        post(tls, request).await
    } else {
        post(stream, request).await
    }
}

async fn post(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    request: Request<Full<Bytes>>,
) -> Result<StatusCode, &'static str> {
    let (mut sender, connection) = hyper::client::conn::http1::Builder::new()
        .max_buf_size(16384)
        .handshake(TokioIo::new(stream))
        .await
        .map_err(|_| "HTTP handshake failed")?;
    // Drop the connection at headers or timeout. Never collect a body or follow Location.
    let response = sender.send_request(request);
    tokio::pin!(response);
    let result = tokio::select! {
        result = &mut response => result,
        _ = connection => response.await,
    };
    result.map(|r| r.status()).map_err(|_| "HTTP request failed")
}
