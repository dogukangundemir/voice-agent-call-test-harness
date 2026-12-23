CREATE TABLE staff (
  id integer PRIMARY KEY,
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);

INSERT INTO staff (id) VALUES (1), (2);

CREATE TABLE bookings (
  id serial PRIMARY KEY,
  staff_id integer NOT NULL REFERENCES staff (id),
  request_key text NOT NULL UNIQUE,
  phone text NOT NULL CHECK (phone ~ '^555-01[0-9]{2}$'),
  customer_name text NOT NULL CHECK (customer_name <> ''),
  service text NOT NULL CHECK (service IN ('boiler service', 'leak repair', 'radiator check')),
  starts_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);

CREATE UNIQUE INDEX one_active_booking_per_staff_and_time
  ON bookings (staff_id, starts_at) WHERE status = 'active';

CREATE TABLE messages (
  id serial PRIMARY KEY,
  phone text NOT NULL CHECK (phone ~ '^555-01[0-9]{2}$'),
  body text NOT NULL,
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);

CREATE TABLE transfers (
  id serial PRIMARY KEY,
  phone text NOT NULL CHECK (phone ~ '^555-01[0-9]{2}$'),
  reason text NOT NULL,
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);
