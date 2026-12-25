CREATE TABLE account_number_aliases (
  number bigint PRIMARY KEY CHECK(number>0),
  user_id uuid NOT NULL REFERENCES users(id)
);
