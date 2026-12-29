use super::*;
use crate::auth::{ClientIp, PendingUser, Throttle};
use crate::security::random_bytes;

fn pending(s: &PendingUser) -> ApiResult<()> {
    if s.verified || !s.user.two_factor {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

pub(super) async fn available(
    session: PendingUser,
    State(state): State<AppState>,
) -> ApiResult<Json<bool>> {
    pending(&session)?;
    Ok(Json(sender(&state, None).await?.is_some() && smtp::address(&session.user.email).is_ok()))
}

fn hash(state: &AppState, s: &PendingUser, code: &str) -> [u8; 32] {
    state
        .cipher
        .blind_index(&format!("email-otp:{}:{}", s.user.id, hex::encode(&s.token_hash)), code)
}

pub(super) async fn request(
    session: PendingUser,
    ClientIp(ip): ClientIp,
    State(state): State<AppState>,
) -> ApiResult<StatusCode> {
    pending(&session)?;
    let row = sender(&state, None)
        .await?
        .ok_or_else(|| ApiError::invalid("smtp", "Chưa có hộp thư mặc định."))?;
    let user = &session.user;
    let n = loop {
        let n = u32::from_be_bytes(random_bytes());
        if n < 4_294_000_000 {
            break n % 1_000_000;
        }
    };
    let code = format!("{n:06}");
    let digest = hash(&state, &session, &code);
    // Count sends across sessions, even if the user signs out between requests.
    Throttle::start(&state.cipher, &state.db, &format!("email-send:{}", user.id), "any").await?;
    let inserted = sqlx::query("INSERT INTO email_challenges(user_id,token_hash,code_hash)
        SELECT user_id,token_hash,$2 FROM sessions WHERE token_hash=$1 AND NOT verified AND expires_at>now()
        ON CONFLICT(user_id) DO UPDATE SET token_hash=$1,code_hash=$2,sent_at=now(),attempts=0
        WHERE email_challenges.sent_at<=now()-interval '60 seconds'")
        .bind(&session.token_hash).bind(digest.as_slice()).execute(&state.db).await?;
    if inserted.rows_affected() != 1 {
        return Err(ApiError::TooManyRequests);
    }

    let requested_at = Utc::now().format("%d/%m/%Y, %H:%M UTC").to_string();
    let content = EmailContent {
        preheader: format!("Mã xác thực đăng nhập của bạn là {code} (hiệu lực 5 phút)."),
        title: "Mã xác thực đăng nhập".into(),
        paragraphs: vec![format!(
            "Xin chào {}, sử dụng mã xác thực dùng một lần bên dưới để hoàn tất đăng nhập vào InfraPlot.",
            user.username
        )],
        rows: vec![
            Row::new("Tài khoản", &user.username),
            Row::new("Thời điểm", requested_at),
            Row::new("Địa chỉ IP", ip),
        ],
        credentials: vec![
            Row::new("Mã xác thực", &code),
            Row::new("Hiệu lực", "5 phút"),
        ],
        notice: Some(
            "Nhập mã này trên màn hình đăng nhập. Mã chỉ dùng được một lần. Nếu bạn không yêu cầu đăng nhập, có thể mật khẩu của bạn đã bị lộ — hãy đổi mật khẩu ngay trong phần Hồ sơ."
                .into(),
        ),
        signature: Some(Signature {
            name: "InfraPlot Security".into(),
            title: "Xác thực đăng nhập tự động".into(),
            email: None,
            url: None,
        }),
        footer: "Mã xác thực này được gửi vì tài khoản InfraPlot của bạn đang bật xác thực hai lớp."
            .into(),
        ..Default::default()
    };
    let subject = format!("Mã xác thực đăng nhập · @{}", user.username);
    if let Err(e) = send(
        &state,
        &row,
        &user.email,
        SendMeta {
            kind: "otp",
            subject: &subject,
            button_path: None,
            sig_title: "",
            actor_name: Some(&user.username),
            batch_id: None,
        },
        content,
    )
    .await
    {
        sqlx::query("DELETE FROM email_challenges WHERE user_id=$1 AND code_hash=$2")
            .bind(user.id)
            .bind(digest.as_slice())
            .execute(&state.db)
            .await?;
        tracing::warn!("email OTP delivery failed: {e}");
        return Err(ApiError::invalid(
            "smtp",
            "Không gửi được mã. Hãy dùng ứng dụng xác thực hoặc mã khôi phục.",
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Called in the same transaction that verifies the pending session.
pub(crate) async fn consume(
    state: &AppState,
    db: &mut sqlx::PgConnection,
    s: &PendingUser,
    code: &str,
) -> ApiResult<bool> {
    pending(s)?;
    let matches: Option<bool> = sqlx::query_scalar(
        "UPDATE email_challenges SET attempts=attempts+1
        WHERE user_id=$1 AND token_hash=$2 AND attempts<5 AND sent_at>now()-interval '5 minutes'
        RETURNING code_hash=$3",
    )
    .bind(s.user.id)
    .bind(&s.token_hash)
    .bind(hash(state, s, code).as_slice())
    .fetch_optional(db)
    .await?;
    Ok(matches == Some(true))
}
