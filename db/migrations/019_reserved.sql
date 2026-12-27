ALTER TABLE users DROP CONSTRAINT users_username_check,
 ADD CONSTRAINT users_username_check CHECK(username IN ('dev','nik') OR username ~ '^[a-z][a-z0-9]{4,31}$');
