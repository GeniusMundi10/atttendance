-- PURPOSE: Each person's own connection to Zoho Cliq, so a kiosk punch can set their Cliq status. A row stays after disconnecting:
-- it means "asked and connected once", so the connect screen never comes back.
CREATE TABLE cliq_links (
  employee_id uuid PRIMARY KEY REFERENCES access_employees(id),
  refresh_token text, -- AES-256-GCM, bound to the employee; null once disconnected
  connected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_punch_id uuid, -- the last punch Cliq was told about
  next_attempt_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- A connection being made: one use, a few minutes.
CREATE TABLE cliq_connects (
  state_hash text PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES access_employees(id),
  email text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '15 minutes'
);

CREATE FUNCTION cliq_person_left() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE cliq_links SET refresh_token = NULL WHERE employee_id = NEW.id;
  DELETE FROM cliq_connects WHERE employee_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER cliq_person_left AFTER UPDATE OF active ON access_employees FOR EACH ROW WHEN (OLD.active AND NOT NEW.active)
  EXECUTE FUNCTION cliq_person_left();
