-- Administrators so far had full access: they are now called super administrators.
-- "admin" becomes a role below them that manages users and projects, but not the system.
ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = 'superadmin' WHERE role = 'admin';
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('superadmin', 'admin', 'user'));
