-- Add employee_code to contacts (Người phụ trách / nhân viên).

ALTER TABLE contacts
    ADD COLUMN IF NOT EXISTS employee_code text NOT NULL DEFAULT '';
