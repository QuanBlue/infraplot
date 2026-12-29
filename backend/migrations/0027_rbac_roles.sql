ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'project_admin' WHERE role = 'admin';
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('superadmin', 'project_admin', 'office_admin', 'user'));

ALTER TABLE project_members DROP CONSTRAINT project_members_role_check;
UPDATE project_members SET role = 'owner' WHERE role = 'admin';
ALTER TABLE project_members ADD CONSTRAINT project_members_role_check
    CHECK (role IN ('owner', 'infra_bo', 'app_bo', 'member'));
