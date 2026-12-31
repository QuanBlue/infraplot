-- A superadmin can look at the app as another account, to check what it may see.
ALTER TABLE sessions ADD COLUMN view_as uuid REFERENCES users ON DELETE SET NULL;
