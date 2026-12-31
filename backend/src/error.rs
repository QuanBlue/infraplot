use axum::{
    Json,
    extract::{FromRequest, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Serialize;
use ts_rs::TS;

pub type ApiResult<T> = Result<T, ApiError>;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("Bạn cần đăng nhập.")]
    Unauthenticated,
    #[error("Tên đăng nhập hoặc mật khẩu không đúng.")]
    BadCredentials,
    #[error("Bạn cần nhập mã xác thực hai lớp.")]
    TwoFactorRequired,
    #[error("Bạn cần bật xác thực hai lớp trước khi tiếp tục.")]
    TwoFactorSetupRequired,
    #[error("Bạn cần đổi mật khẩu trước khi tiếp tục.")]
    PasswordChangeRequired,
    #[error("Bạn không có quyền thực hiện thao tác này.")]
    Forbidden,
    #[error("Đang xem bằng tài khoản khác nên không thể thay đổi hay mở dữ liệu bảo mật.")]
    ViewOnly,
    #[error("Không tìm thấy dữ liệu.")]
    NotFound,
    #[error("Thao tác không được hỗ trợ.")]
    MethodNotAllowed,
    #[error("Dữ liệu vừa được người khác thay đổi. Hãy tải lại rồi thử lại.")]
    Stale,
    #[error("Dữ liệu liên quan không tồn tại hoặc đang được sử dụng.")]
    InUse,
    #[error("Nhập sai quá nhiều lần. Hãy thử lại sau 15 phút.")]
    TooManyAttempts,
    #[error("Gửi quá nhiều yêu cầu. Hãy thử lại sau một phút.")]
    TooManyRequests,
    /// A rejected value, tied to the form field that caused it.
    #[error("{message}")]
    Invalid { field: &'static str, message: String },
    #[error("Nhập tên miền hợp lệ (vd: api.company.vn) hoặc URL HTTP/HTTPS.")]
    InvalidDomain,
    #[error("Dữ liệu gửi lên không hợp lệ.")]
    BadRequest(StatusCode),
    #[error("Hệ thống gặp lỗi. Hãy thử lại sau.")]
    Internal(#[source] Box<dyn std::error::Error + Send + Sync>),
}

impl ApiError {
    pub fn invalid(field: &'static str, message: impl Into<String>) -> Self {
        Self::Invalid { field, message: message.into() }
    }

    pub fn internal(error: impl Into<Box<dyn std::error::Error + Send + Sync>>) -> Self {
        Self::Internal(error.into())
    }
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
    pub field: Option<String>,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code, field) = match &self {
            Self::Unauthenticated => (StatusCode::UNAUTHORIZED, "unauthenticated", None),
            Self::BadCredentials => (StatusCode::UNAUTHORIZED, "bad_credentials", None),
            Self::TwoFactorRequired => (StatusCode::UNAUTHORIZED, "two_factor_required", None),
            Self::TwoFactorSetupRequired => {
                (StatusCode::FORBIDDEN, "two_factor_setup_required", None)
            }
            Self::PasswordChangeRequired => {
                (StatusCode::FORBIDDEN, "password_change_required", None)
            }
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden", None),
            Self::ViewOnly => (StatusCode::FORBIDDEN, "view_only", None),
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found", None),
            Self::MethodNotAllowed => (StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", None),
            Self::Stale => (StatusCode::CONFLICT, "stale", None),
            Self::InUse => (StatusCode::CONFLICT, "in_use", None),
            Self::TooManyAttempts => (StatusCode::TOO_MANY_REQUESTS, "too_many_attempts", None),
            Self::TooManyRequests => (StatusCode::TOO_MANY_REQUESTS, "too_many_requests", None),
            Self::Invalid { field, .. } => {
                (StatusCode::UNPROCESSABLE_ENTITY, "invalid", Some(field.to_string()))
            }
            Self::InvalidDomain => {
                (StatusCode::UNPROCESSABLE_ENTITY, "invalid_domain", Some("name".into()))
            }
            Self::BadRequest(status) => (*status, "bad_request", None),
            Self::Internal(error) => {
                tracing::error!(%error, "request failed");
                (StatusCode::INTERNAL_SERVER_ERROR, "internal", None)
            }
        };
        let body = ErrorBody { code: code.into(), message: self.to_string(), field };
        (status, Json(body)).into_response()
    }
}

impl From<rust_xlsxwriter::XlsxError> for ApiError {
    fn from(error: rust_xlsxwriter::XlsxError) -> Self {
        Self::internal(error)
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        match error {
            sqlx::Error::RowNotFound => Self::NotFound,
            // A chosen record does not exist, or a record is still used elsewhere.
            sqlx::Error::Database(db) if db.is_foreign_key_violation() => Self::InUse,
            other => Self::internal(other),
        }
    }
}

/// Turns a unique-constraint violation into an error on the given field.
pub fn on_duplicate(
    field: &'static str,
    message: &'static str,
) -> impl FnOnce(sqlx::Error) -> ApiError {
    move |error| match error.as_database_error() {
        Some(db) if db.is_unique_violation() => ApiError::invalid(field, message),
        _ => error.into(),
    }
}

/// JSON request body whose errors use the same format as every other API error.
#[derive(FromRequest)]
#[from_request(via(Json), rejection(ApiError))]
pub struct Body<T>(pub T);

impl From<JsonRejection> for ApiError {
    fn from(rejection: JsonRejection) -> Self {
        Self::BadRequest(rejection.status())
    }
}

/// Trims a text field and checks its length.
pub fn text(field: &'static str, value: &str, min: usize, max: usize) -> Result<String, ApiError> {
    let value = value.trim();
    let length = value.chars().count();
    if length < min {
        return Err(ApiError::invalid(field, "Không được để trống."));
    }
    if length > max {
        return Err(ApiError::invalid(field, format!("Tối đa {max} ký tự.")));
    }
    // PostgreSQL cannot store NUL, and control characters have no place in a name.
    if value.chars().any(|c| c.is_control() && c != '\n' && c != '\t' && c != '\r') {
        return Err(ApiError::invalid(field, "Có ký tự không hợp lệ."));
    }
    Ok(value.to_owned())
}
