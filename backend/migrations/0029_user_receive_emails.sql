-- Allow users/admins to opt out of automated notification emails while keeping direct security/account emails (OTP, password reset).
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS receive_emails boolean NOT NULL DEFAULT true;
